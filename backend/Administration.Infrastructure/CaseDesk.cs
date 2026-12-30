using System.Net.Mail;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Administration.Application;
using Administration.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace Administration.Infrastructure;

// Queues are the reviewer's own, for the filter above the list. An applicant gets none.
public sealed record CasePage(CaseView[] Items, string? NextCursor, bool CanReadCaseHealth,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] InstanceSummary[]? Queues = null);
public sealed record Viewer(string? Subject, string? Key, bool Staff = false);

public sealed class CaseDesk(OperationsDb db, SupportSettings settings, TimeProvider clock, IJournal audit, TeamOwnership ownership,
    ILogger<CaseDesk> log, ItemVerification? verifier = null, ProcessorReceipts? receipts = null)
{
    private DateTime Now => clock.GetUtcNow().UtcDateTime;
    private IQueryable<SupportCase> Loaded => db.Cases.Include(c => c.History).Include(c => c.Clocks).AsSplitQuery();
    private static string Hash(object data) => Convert.ToHexStringLower(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(data)));
    private static bool KeyMatches(string? value, string? digest) =>
        value is { Length: 64 } && digest != null && CryptographicOperations.FixedTimeEquals(
            Encoding.ASCII.GetBytes(Hash(value)), Encoding.ASCII.GetBytes(digest));
    private bool Custody(SupportCase c, Viewer v) => v.Staff && settings.Queue(c.Instance).Custodians.Contains(v.Subject);
    private static bool Owner(SupportCase c, Viewer v) => !v.Staff && c.Owner != null && c.Applicant != v.Subject &&
        (c.Owner == v.Subject || c.Owner.StartsWith("workspace/", StringComparison.Ordinal));
    private CaseView View(SupportCase c, Viewer v)
    {
        var view = c.View(v.Subject, v.Staff, Custody(c, v), Now, Owner(c, v), settings.SoleReviewer);
        if (!v.Staff) return view;
        var queue = settings.Queue(c.Instance);
        var link = CanLink(c, v, queue);
        return view with
        {
            VerifiableKinds = link ? queue.ItemKinds : null,
            Duties = c.Pending().Select(k => new DutyView(k.Category[5..], k.DueAt)).ToArray(),
            Actions = (link ? view.Actions.Append("link-item") : view.Actions)
                .Concat(view.Actions.Contains("verify") && ProcessorReceipts.CanVerifyErasure(c, queue)
                    ? new[] { "verify-erasure" } : [])
                .Concat(queue.Specialists.Contains(v.Subject) ? CaseDuties.Steps(c, v.Subject!, Now, settings.SoleReviewer) : []).ToArray()
        };
    }

    private static bool CanLink(SupportCase ticket, Viewer viewer, CaseQueue queue) =>
        viewer.Staff && queue.ItemOrigin != null && queue.Specialists.Contains(viewer.Subject) &&
        ticket.Status != "closed" && !ticket.Appealed && ticket.ItemId == null &&
        ticket.Kind is "report" or "copyright" or "threat" or "child-safety" or "intimate-imagery" &&
        !ticket.Clocks.Any(c => c.Category is "privacy" or "counter-notice");

    private async Task CheckItem(SupportCase ticket, Viewer viewer, string? kind, string? id, bool bind, CancellationToken ct)
    {
        var queue = settings.Queue(ticket.Instance);
        if (verifier == null || kind == null || id == null || !viewer.Staff ||
            (bind && !CanLink(ticket, viewer, queue))) throw Rejection.Unavailable();
        var fact = await verifier.Verify(queue, kind, id, viewer.Subject!, settings.SoleReviewer, ct);
        if (fact.Author == ticket.Applicant || fact.Author.StartsWith("workspace/", StringComparison.Ordinal) &&
            (!await Independent(viewer, fact.Author, ct) ||
             ticket.Applicant != null && !await ownership.Independent(ticket.Applicant, fact.Author["workspace/".Length..], ct)))
            throw Rejection.Unavailable();
        if (!bind && (ticket.Owner != fact.Author || ticket.ItemVersion != fact.Version)) throw SupportCase.Stale();
        ticket.ItemKind = fact.Kind;
        ticket.ItemId = fact.ItemId;
        ticket.ItemVersion = fact.Version;
        ticket.Owner = fact.Author;
    }

    /// <summary>Open reports of items, which one decision about the item answers. A linked notice is a matter of its own.</summary>
    private static IQueryable<SupportCase> Reports(IQueryable<SupportCase> cases) => cases.Where(c =>
        c.Kind == "report" && c.ItemId != null && c.Status == "open" && !c.History.Any(e => e.Action == "link-item"));

    /// <summary>
    /// Reports of what somebody reported before, in the same version. For reviewers they are part of the first one's case: one item, one
    /// decision. Each reporter follows a case of their own in Support.
    /// </summary>
    public static IQueryable<SupportCase> Further(OperationsDb db)
    {
        var open = Reports(db.Cases);
        return db.Cases.Where(c => c.History.Any(e => e.Action == "linked-decision") ||
            open.Any(o => o.Id == c.Id) && open.Any(o => o.Instance == c.Instance && o.ItemKind == c.ItemKind && o.ItemId == c.ItemId &&
                o.ItemVersion == c.ItemVersion && o.Owner == c.Owner &&
                (o.ReceivedAt < c.ReceivedAt || o.ReceivedAt == c.ReceivedAt && o.Id.CompareTo(c.Id) < 0)));
    }

    /// <summary>The other reports that this case's decision answers, or answered.</summary>
    private async Task<List<SupportCase>> Others(SupportCase c, CancellationToken ct) =>
        c.Kind != "report" || c.ItemId == null || c.Appealed || c.History.Any(e => e.Action == "link-item") ? [] :
        await (c.Status == "closed" ? Loaded.Where(o => o.ClosedAt == c.ClosedAt && o.History.Any(e => e.Action == "linked-decision")) : Reports(Loaded))
            .Where(o => o.Id != c.Id && o.Instance == c.Instance && o.ItemKind == c.ItemKind && o.ItemId == c.ItemId && o.ItemVersion == c.ItemVersion)
            .OrderBy(o => o.ReceivedAt).ThenBy(o => o.Id).ToListAsync(ct);

    private async Task<bool> Independent(Viewer viewer, string team, CancellationToken ct) =>
        settings.SoleReviewer || await ownership.Independent(viewer.Subject!, team["workspace/".Length..], ct);

    private IQueryable<SupportCase> Scoped(Viewer viewer, bool receipt, string[]? verifiedTeams = null)
    {
        if (viewer.Staff)
        {
            var ordinary = settings.Queues.Where(q => q.Reviewers.Contains(viewer.Subject)).Select(q => q.Id).ToArray();
            var specialist = settings.Queues.Where(q => q.Specialists.Contains(viewer.Subject)).Select(q => q.Id).ToArray();
            if (ordinary.Length == 0) throw new Rejection(403, "no-queue", "No support queues are assigned.");
            var sole = settings.SoleReviewer;
            return Loaded.Where(c => ordinary.Contains(c.Instance) &&
                (sole || c.Owner != viewer.Subject && c.Applicant != viewer.Subject) &&
                (specialist.Contains(c.Instance) || !c.Clocks.Any(k => !SupportCase.Ordinary.Contains(k.Category))));
        }
        var queues = settings.Queues.Select(q => q.Id)
            .Concat(viewer.Subject == null || viewer.Key != null ? [] : settings.HistoryOnly).ToArray();
        verifiedTeams ??= [];
        var active = Loaded.Where(c => c.RedactedAt == null && queues.Contains(c.Instance));
        if (receipt && viewer.Key != null) return active.Where(c => c.AccessHash != null);
        if (viewer.Subject == null) throw Rejection.Unavailable();
        return active.Where(c => c.Applicant == viewer.Subject ||
            (c.Owner == viewer.Subject && !c.Owner.StartsWith("workspace/") ||
                verifiedTeams.Contains(c.Owner!)) && (c.Restriction == true || c.Appealed || c.History.Any(e => e.Audience == "owner")));
    }

    private async Task<SupportCase> Find(Guid id, Viewer v, CancellationToken ct)
    {
        var ticket = await Scoped(v, true).SingleOrDefaultAsync(c => c.Id == id, ct);
        if (ticket == null && !v.Staff && v.Subject != null && v.Key == null && settings.Ownership != null)
        {
            var queues = settings.Queues.Select(q => q.Id).Concat(settings.HistoryOnly).ToArray();
            var team = await db.Cases.Where(c => c.Id == id && queues.Contains(c.Instance) &&
                c.RedactedAt == null && (c.Restriction == true || c.Appealed || c.History.Any(e => e.Audience == "owner")) &&
                c.Owner != null && c.Owner.StartsWith("workspace/")).Select(c => c.Owner).SingleOrDefaultAsync(ct);
            if (team != null && await ownership.Owns(v.Subject, team["workspace/".Length..], ct))
                ticket = await Scoped(v, true, [team]).SingleOrDefaultAsync(c => c.Id == id, ct);
        }
        if (ticket != null && v.Staff && ticket.Owner is { } owner && owner.StartsWith("workspace/", StringComparison.Ordinal) &&
            !await Independent(v, owner, ct)) throw Rejection.Unavailable();
        if (ticket == null || !v.Staff && v.Key != null && !KeyMatches(v.Key, ticket.AccessHash)) throw Rejection.Unavailable();
        return ticket;
    }

    public async Task<CaseView> Read(Guid id, Viewer viewer, CancellationToken ct)
    {
        var ticket = await Find(id, viewer, ct);
        if (viewer.Staff) await audit.Read(viewer.Subject!, ticket.Instance, $"case/{id:D}", ct);
        return await Opened(ticket, viewer, ct);
    }

    private async Task<CaseView> Opened(SupportCase ticket, Viewer viewer, CancellationToken ct)
    {
        var view = View(ticket, viewer);
        if (!viewer.Staff) return view;
        var others = await Others(ticket, ct);
        var ids = others.Select(c => c.Id).Append(ticket.Id).ToArray();
        return view with
        {
            Reports = others.Count > 0 ? ids.Length : null,
            // What each of them wrote. The answers to them say the same as the first one's.
            Messages = [.. view.Messages.Concat(others.SelectMany(c => c.History).Where(e => !e.Staff)
                .Select(e => new MessageView("applicant", e.Message, e.At) { Audience = e.Audience })).OrderBy(m => m.At)],
            HasCopies = await db.Copies.AnyAsync(c => ids.Contains(c.CaseId), ct),
            ItemDecision = Custody(ticket, viewer) && ticket.ItemKind != null && ticket.ItemId != null
                ? await LatestDecision(ticket, ct) : null
        };
    }

    // Only for reviewers, and on the record: what a person reported can be private or hard to look at.
    public async Task<CopyView[]> Copies(Guid id, Viewer viewer, CancellationToken ct)
    {
        if (!viewer.Staff) throw Rejection.Unavailable();
        var ticket = await Find(id, viewer, ct);
        await audit.Read(viewer.Subject!, ticket.Instance, $"case/{id:D}/copies", ct);
        var ids = (await Others(ticket, ct)).Select(c => c.Id).Append(id).ToArray();
        var copies = await db.Copies.AsNoTracking().Where(c => ids.Contains(c.CaseId)).OrderBy(c => c.At).ThenBy(c => c.RequestId).ToArrayAsync(ct);
        return copies.Select(c => new CopyView(c.At, JsonSerializer.Deserialize<ReportedCopy>(c.Content)!)).ToArray();
    }

    // A copy never decides whether a report counts: one that breaks the limits is left out.
    private void Keep(SupportCase ticket, Guid request, ReportedCopy? copy)
    {
        if (copy == null) return;
        if (!copy.Valid())
        {
            log.LogWarning("Left out the copy of report {Request} from {Instance}: it breaks the limits", request, ticket.Instance);
            return;
        }
        db.Copies.Add(new CaseCopy { RequestId = request, CaseId = ticket.Id, At = Now, Content = JsonSerializer.Serialize(copy) });
    }

    public async Task<CasePage> List(Viewer viewer, string? instance, string? status, string? cursor, CancellationToken ct)
    {
        var owned = !viewer.Staff && viewer.Subject != null ? await ownership.Owned(viewer.Subject, ct) : [];
        var query = Scoped(viewer, false, owned).AsNoTracking();
        if (!string.IsNullOrEmpty(instance)) query = query.Where(c => c.Instance == instance);
        if (viewer.Staff)
        {
            var further = Further(db);
            query = query.Where(c => !further.Any(f => f.Id == c.Id));
        }
        // A closed case with a task left is still to do, and in the history once that is done.
        var done = viewer.Staff && status == "closed";
        if (viewer.Staff && status == "attention") query = query.Where(c => c.Status != "closed" || c.DueAt != null);
        else if (done) query = query.Where(c => c.Status == "closed" && c.DueAt == null);
        else if (!string.IsNullOrEmpty(status)) query = query.Where(c => c.Status == status);
        var offset = 0;
        if (cursor != null && (!int.TryParse(cursor, out offset) || offset is < 0 or > 1000000)) throw Rejection.Invalid();
        var page = await (done ? query.OrderByDescending(c => c.ClosedAt) : query.OrderBy(c => c.DueAt == null).ThenBy(c => c.DueAt))
            .ThenByDescending(c => c.ReceivedAt).ThenBy(c => c.Id).Skip(offset).Take(101).ToListAsync(ct);
        var visible = page.Take(100).ToList();
        if (viewer.Staff)
        {
            var teams = visible.Select(c => c.Owner).OfType<string>()
                .Where(o => o.StartsWith("workspace/", StringComparison.Ordinal)).Distinct().ToArray();
            var eligible = new System.Collections.Concurrent.ConcurrentDictionary<string, bool>();
            await Parallel.ForEachAsync(teams, new ParallelOptions { MaxDegreeOfParallelism = 5, CancellationToken = ct },
                async (team, token) => eligible[team] = await Independent(viewer, team, token));
            visible.RemoveAll(c => c.Owner is { } owner && owner.StartsWith("workspace/", StringComparison.Ordinal) &&
                !eligible.GetValueOrDefault(owner));
            foreach (var group in visible.GroupBy(c => c.Instance))
                await audit.Read(viewer.Subject!, group.Key, "case-list", ct);
        }
        return new(visible.Select(c => View(c, viewer)).ToArray(), page.Count > 100 ? (offset + 100).ToString() : null,
            viewer.Staff && settings.Queues.Any(q => q.Custodians.Contains(viewer.Subject)),
            viewer.Staff ? [.. settings.Queues.Where(q => q.Reviewers.Contains(viewer.Subject)).Select(q => new InstanceSummary(q.Id, q.Name))] : null);
    }

    private static void Record(SupportCase c, Guid request, string fingerprint, string? subject, bool staff,
        string action, string audience, string message, DateTime now) => c.History.Add(new CaseEntry
    {
        RequestId = request, CaseId = c.Id, Revision = c.Revision, Fingerprint = fingerprint, Subject = subject,
        Staff = staff, Action = action, Audience = audience, Message = message, At = now
    });

    // For whoever published the item, in the desk's own words: a reviewer's reason for a restoration is for the person who reported it.
    private void TellOwner(SupportCase c, string action, string message, DateTime now)
    {
        // A notice names its entry by the revision, so each has its own.
        c.Revision++;
        Record(c, Guid.NewGuid(), Hash(new { c.Id, action, c.Revision }), null, true, action, "owner", message, now);
        Notify(c, "response");
    }

    private static SupportCase First(SupportCase c, List<SupportCase> others) =>
        others.Append(c).OrderBy(o => o.ReceivedAt).ThenBy(o => o.Id).First();

    // The case that the reviewers see is as urgent as any report in it.
    private static SupportCase Hurry(SupportCase c, List<SupportCase> others, DateTime now)
    {
        var first = First(c, others);
        if (first == c) return first;
        first.Revision++;
        first.UrgentReport(now);
        return first;
    }

    private void Notify(SupportCase c, string topic) => db.Notices.Add(new WorkNotice
    {
        CaseId = c.Id, Instance = c.Instance, Revision = c.Revision, CreatedAt = Now, Topic = topic
    });

    // Multiprocess serialization for simultaneous duplicates, the per-person quota and per-instance cursor.
    private async Task Lock(string key, CancellationToken ct)
    {
        if (db.Database.IsNpgsql())
            await db.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock(hashtextextended({key}, 0))", ct);
    }

    private async Task<Guid?> Replay(Guid request, string fingerprint, CancellationToken ct)
    {
        await Lock("request/" + request, ct);
        var entry = await db.Entries.SingleOrDefaultAsync(e => e.RequestId == request, ct);
        if (entry != null && entry.Fingerprint != fingerprint) throw SupportCase.Stale();
        if (entry != null) return entry.CaseId;
        var duplicate = await db.Duplicates.SingleOrDefaultAsync(e => e.RequestId == request, ct);
        if (duplicate != null && duplicate.Fingerprint != fingerprint) throw SupportCase.Stale();
        return duplicate?.CaseId;
    }

    private async Task Save(CancellationToken ct)
    {
        try { await db.SaveChangesAsync(ct); }
        catch (DbUpdateConcurrencyException) { throw SupportCase.Stale(); }
        catch (DbUpdateException error) when (error.InnerException is Npgsql.PostgresException { SqlState: "23505" })
        { throw SupportCase.Stale(); }
    }

    public async Task<CaseView> Open(Intake input, string? subject, CancellationToken ct, bool productBug = false, ReportedCopy? copy = null)
    {
        _ = settings.Queue(input.Instance);
        if (input.RequestId == Guid.Empty || input.AccessKey is not { Length: 64 } ||
            !input.AccessKey.All(char.IsAsciiHexDigit) || !Protocol.Text(input.Details, productBug ? 4000 : 2000) ||
            !Protocol.Text(input.Reference ?? "", 500, true) || input.Categories is { Length: > 9 } ||
            !string.IsNullOrEmpty(input.Contact) && (!Protocol.Text(input.Contact, 254) ||
                !MailAddress.TryCreate(input.Contact, out var email) || email.Address != input.Contact))
            throw Rejection.Invalid();
        var hash = Hash(new { input, subject });
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (await Replay(input.RequestId, hash, ct) is { } prior)
            return await Read(prior, new Viewer(subject, subject == null ? input.AccessKey : null), ct);
        var now = Now;
        var ticket = new SupportCase
        {
            Instance = input.Instance, Kind = input.Kind, Reference = input.Reference ?? "", Contact = input.Contact,
            Applicant = subject, AccessHash = subject == null ? Hash(input.AccessKey) : null,
            ReceivedAt = now, Representative = input.Representative
        };
        ticket.Route((input.Categories ?? []).Prepend(input.Kind), now);
        if (settings.IntimateImageFollowUpHours is { } hours) ticket.ScheduleFollowUp(hours);
        Record(ticket, input.RequestId, hash, subject, false, "submit", "applicant", input.Details, now);
        db.Cases.Add(ticket);
        Keep(ticket, input.RequestId, copy);
        Notify(ticket, ticket.Priority);
        await Save(ct);
        await transaction.CommitAsync(ct);
        return View(ticket, new Viewer(subject, null));
    }

    private IQueryable<ItemDecision> ItemHistory(SupportCase c) => db.Decisions.Where(d =>
        d.Instance == c.Instance && d.Kind == c.ItemKind && d.ItemId == c.ItemId).OrderByDescending(d => d.Position);

    private async Task<ItemDecisionView?> LatestDecision(SupportCase ticket, CancellationToken ct)
    {
        // Read the effective request and cursor in one snapshot. The cursor only proves feed progress.
        var feed = db.Decisions.Where(d => d.Instance == ticket.Instance);
        var latest = await ItemHistory(ticket).AsNoTracking().Take(1)
            .LeftJoin(db.Heads, d => d.Instance, h => h.Instance, (d, h) => new
            {
                d.Hidden, d.Position, d.At, Head = h, LastPosition = feed.Max(entry => entry.Position)
            }).SingleOrDefaultAsync(ct);
        if (latest == null) return null;
        var head = latest.Head;
        var status = head == null || head.Epoch == Guid.Empty || latest.Position <= 0 ||
            head.Position != latest.LastPosition || head.Acknowledged < 0 || head.Acknowledged > head.Position
            ? "unknown" : head.Acknowledged >= latest.Position ? "acknowledged" : "waiting";
        return new(latest.Hidden, latest.Position, latest.At, status);
    }

    /// <returns>Whether the product is asked to hide the item.</returns>
    private async Task<bool> Decide(SupportCase c, bool hidden, bool temporary, CancellationToken ct)
    {
        // A reversal clears only its own ground. The consumer receives the effective state,
        // including other legally separate notices, never an instruction to undo those.
        var separate = c.History.Any(e => e.Action == "link-item") || c.Clocks.Any(k => k.IsDuty());
        if (!hidden)
            hidden = await db.Cases.AnyAsync(other => other.Id != c.Id && other.Instance == c.Instance &&
                other.ItemKind == c.ItemKind && other.ItemId == c.ItemId &&
                (other.Restriction == true || other.Status != "closed" &&
                    (separate || c.Kind != "report" || c.Appealed || other.ItemVersion != c.ItemVersion ||
                        other.Clocks.Any(k => k.Category.StartsWith("duty-"))) &&
                    db.Decisions.Where(d => d.CaseId == other.Id).OrderByDescending(d => d.Position)
                        .Select(d => d.Temporary).FirstOrDefault()), ct);
        var head = await db.Heads.SingleOrDefaultAsync(h => h.Instance == c.Instance, ct);
        if (head == null)
        {
            head = new DecisionHead { Instance = c.Instance };
            db.Heads.Add(head);
        }
        db.Decisions.Add(new ItemDecision
        {
            Instance = c.Instance, Position = ++head.Position, CaseId = c.Id, Kind = c.ItemKind!, ItemId = c.ItemId!,
            Version = c.ItemVersion!, Hidden = hidden, Temporary = temporary, At = Now
        });
        return hidden;
    }

    public async Task<CaseView> Act(Guid id, Viewer viewer, CaseAction request, CancellationToken ct)
    {
        if (request.RemovalOutcome != null && request.Action != "complete/removal") throw Rejection.Invalid();
        if (request.RequestId == Guid.Empty || !Protocol.Text(request.Action, 80) || !Protocol.Text(request.Message, 2000)) throw Rejection.Invalid();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var hash = Hash(new { id, request, viewer.Subject, viewer.Staff });
        var prior = await Replay(request.RequestId, hash, ct);
        var ticket = await Find(id, viewer, ct);
        if (prior != null) return await Opened(ticket, viewer, ct);
        var owner = Owner(ticket, viewer);
        var now = Now;
        var linked = ticket.History.Any(e => e.Action == "link-item");
        var others = await Others(ticket, ct);
        var duty = CaseDuties.Handles(request.Action);
        ProcessorReceipts.Result? proof = null;
        if (request.Action.StartsWith("check/", StringComparison.Ordinal))
        {
            if (!viewer.Staff || receipts == null || !settings.Queue(ticket.Instance).Specialists.Contains(viewer.Subject) ||
                !ticket.Allowed(viewer.Subject, true, false, now, sole: settings.SoleReviewer).Contains(request.Action)) throw Rejection.Unavailable();
            if (ticket.Revision != request.Revision) throw SupportCase.Stale();
            proof = await receipts.Read(settings.Queue(ticket.Instance), ticket, request.Action[6..], ct);
            ticket.Act(proof.Status == "failed" ? request with { Action = "failed/" + request.Action[6..] } : request,
                viewer.Subject, true, false, now, false, settings.SoleReviewer);
        }
        else if (request.Action == "verify-erasure")
        {
            if (!viewer.Staff || !ProcessorReceipts.CanVerifyErasure(ticket, settings.Queue(ticket.Instance)))
                throw Rejection.Unavailable();
            ticket.Act(request with { Action = "verify" }, viewer.Subject, true, false, now, false, settings.SoleReviewer);
        }
        else if (duty)
        {
            if (!viewer.Staff || !settings.Queue(ticket.Instance).Specialists.Contains(viewer.Subject))
                throw Rejection.Unavailable();
            CaseDuties.Apply(ticket, request, viewer.Subject!, now, settings.SoleReviewer);
        }
        else if (request.Action == "link-item")
        {
            if (ticket.Revision != request.Revision) throw SupportCase.Stale();
            await CheckItem(ticket, viewer, request.ItemKind, request.ItemId, true, ct);
            ticket.Revision++;
        }
        else
        {
            if (request.Action == "restrict" && linked)
                await CheckItem(ticket, viewer, ticket.ItemKind, ticket.ItemId, false, ct);
            ticket.Act(request, viewer.Subject, viewer.Staff, Custody(ticket, viewer), now, owner, settings.SoleReviewer);
        }
        // Read before anything is saved, while they are open.
        var related = viewer.Staff && request.Action is "restrict" or "restore" or "reply" ? others : [];
        // Notify owners about a requested restoration only after all restrictions have cleared.
        List<SupportCase> shown = [];
        var decision = request.Action is "restrict" or "restore" or "uphold" or "overturn" or "lift-restriction";
        if (decision && ticket.ItemId != null)
        {
            await Lock("decisions/" + ticket.Instance, ct);
            // Never restrict a stale version. A reviewer can still clear its own temporary
            // ground, with Decide preserving every newer restriction.
            // A linked notice was rechecked just now. Its original intake time does not date the version.
            if (!linked && request.Action == "restrict" && ticket.Kind == "report" && await db.Cases.AnyAsync(c => c.Instance == ticket.Instance && c.ItemKind == ticket.ItemKind &&
                    c.ItemId == ticket.ItemId && c.ItemVersion != ticket.ItemVersion &&
                    (c.ReceivedAt > ticket.ReceivedAt || c.History.Any(e => e.Action == "link-item" && e.At > ticket.ReceivedAt)), ct))
                throw SupportCase.Stale();
            var hidden = await Decide(ticket, ticket.Restriction!.Value, false, ct);
            if (related.Any(sibling => !settings.SoleReviewer && sibling.Applicant == viewer.Subject || sibling.Owner != ticket.Owner))
                throw new Rejection(403, "case-conflict", "An independent reviewer must resolve related reports.");
            foreach (var sibling in related)
            {
                sibling.Status = "closed";
                sibling.DueAt = null;
                sibling.ClosedAt = now;
                sibling.DecidedBy = viewer.Subject;
                sibling.Revision++;
                foreach (var deadline in sibling.Clocks) deadline.ClosedAt = now;
                // The words of a restriction are for the owner. That it stays visible is for everybody who reported it.
                Record(sibling, Guid.NewGuid(), hash, viewer.Subject, true, "linked-decision", "applicant",
                    request.Action == "restore" ? request.Message : "The reported item was reviewed.", now);
                Notify(sibling, "response");
            }
            if (!hidden && request.Action == "restore") shown = related.Append(ticket).Where(c => c.History.Any(e => e.Action == "hide")).ToList();
        }
        var audience = request.Action switch
        {
            _ when duty && !decision || proof != null || request.Action == "verify-erasure" => "internal",
            "link-item" or "note" or "hold" or "release" or "assign" or "verify" => "internal",
            _ when request.Action.StartsWith("confirm/", StringComparison.Ordinal) ||
                request.Action.StartsWith("failed/", StringComparison.Ordinal) => "internal",
            "restore" => "applicant",
            _ when owner || viewer.Staff && (decision || ticket.Appealed) && ticket.ItemId != null => "owner",
            _ => "applicant"
        };
        var action = request.Action;
        var message = request.Message;
        if (duty && !decision)
            message = action + (request.Deadline is { } deadline ? $" {deadline.UtcDateTime:O}" : "") +
                (request.RemovalOutcome is { } outcome ? $" [{outcome}]" : "") + " — " + message;
        if (action == "link-item")
            message = $"Verified {ticket.ItemKind}/{ticket.ItemId}, version {ticket.ItemVersion}. " + message;
        if (action == "correct-contact") message = "Contact address updated.";
        if (action is "verify" or "verify-erasure")
        {
            var queue = settings.Queue(ticket.Instance);
            var processors = action == "verify-erasure" ? queue.Processors.Append(ProcessorReceipts.Account).ToArray() : queue.Processors;
            if (processors.Length > 0)
            {
                action = "verify/" + string.Join("/", processors.Select(id => ProcessorReceipts.Token(queue, id)));
                message = "Processor review required (" + string.Join(", ", processors) + "). " + message;
                Notify(ticket, "processor-review");
            }
        }
        if (proof != null)
        {
            var verb = proof.Status == "fulfilled" ? "confirm" : proof.Status;
            action = verb + "/" + request.Action[6..];
            message = $"Source {proof.Status} for {request.Action[6..]} at verification {proof.VerificationRevision}. " +
                (proof.Receipt != null ? $"Receipt {proof.Receipt}. " : "") + message;
        }
        if (action.StartsWith("confirm/", StringComparison.Ordinal) || action.StartsWith("failed/", StringComparison.Ordinal))
            message = action + " — " + message;
        Record(ticket, request.RequestId, hash, viewer.Subject, viewer.Staff, action, audience, message, now);
        if (audience != "internal")
        {
            // A follow-up changes the reviewers' combined case too. Each alert needs a
            // distinct revision there, while the text stays in the sender's own history.
            var target = viewer.Staff ? ticket : First(ticket, others);
            if (target != ticket) target.Revision++;
            Notify(target, viewer.Staff ? "response" : request.Action);
        }
        if (action.StartsWith("failed/", StringComparison.Ordinal)) Notify(ticket, "urgent");
        if (request.Action == "reply")
            foreach (var other in related)
            {
                other.Revision++;
                Record(other, Guid.NewGuid(), hash, viewer.Subject, true, action, audience, message, now);
                Notify(other, "response");
            }
        foreach (var item in shown) TellOwner(item, "show", "After review, we asked the product to restore your item.", now);
        await Save(ct);
        await transaction.CommitAsync(ct);
        return await Opened(ticket, viewer, ct);
    }

    // The product authenticates the reporter and checks that they can see this version and do not own its workspace.
    public async Task<Guid> Report(CaseQueue queue, ProductNotice input, CancellationToken ct)
    {
        if (input.RequestId == Guid.Empty || !input.MembershipChecked || !queue.ItemKinds.Contains(input.Kind) ||
            !Protocol.Text(input.Reporter, 255) || !Protocol.Text(input.Author, 255) || input.Reporter == input.Author ||
            !Protocol.Text(input.ItemId, 64) || !Protocol.Text(input.Version, 128) ||
            !Protocol.Text(input.Reason ?? "", 1000, true) || !Protocol.Text(input.Summary ?? "", 500, true) ||
            input.Category is not ("spam" or "harassment" or "unsafe" or "illegal" or "copyright" or "impersonation" or "malware" or "other"))
            throw Rejection.Invalid();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var fingerprint = Hash(new { queue.Id, Input = input with { Copy = null } });
        if (await Replay(input.RequestId, fingerprint, ct) is { } prior) return prior;
        await Lock("reporter/" + input.Reporter, ct);
        await Lock("decisions/" + queue.Id, ct);
        var now = Now;
        var urgent = input.Category is "unsafe" or "illegal" or "malware";
        var details = input.Category + " " + input.Reason + "\n" + input.Summary;
        var same = db.Cases.Where(c => c.Instance == queue.Id && c.ItemKind == input.Kind &&
            !c.History.Any(e => e.Action == "link-item") &&
            c.ItemId == input.ItemId && c.ItemVersion == input.Version);
        // Conflicting owners on equivalent open reports would prevent every reviewer from
        // resolving the group. Require the product to reconcile the authoritative version.
        if (input.Category != "copyright" && await same.AnyAsync(c => c.Status != "closed" && !c.Appealed &&
                c.Kind == "report" && c.Owner != input.Author, ct)) throw SupportCase.Stale();
        if (input.Category != "copyright")
        {
            var duplicate = await same.Include(c => c.Clocks).Include(c => c.History).AsSplitQuery()
                .FirstOrDefaultAsync(c => c.Applicant == input.Reporter && c.Status != "closed" && !c.Appealed &&
                    c.Kind == "report" && c.Owner == input.Author, ct);
            if (duplicate != null)
            {
                // One vote per reporter, but each new urgent category deserves a fresh alert.
                // Bound escalation to one per category even when the client changes request IDs.
                if (urgent && !duplicate.History.Any(e => !e.Staff && e.Action is "report" or "urgent-report" &&
                    e.Message.StartsWith(input.Category + " ", StringComparison.Ordinal)))
                {
                    duplicate.Revision++;
                    duplicate.UrgentReport(now);
                    Record(duplicate, input.RequestId, fingerprint, input.Reporter, false, "urgent-report", "applicant", details, now);
                    Keep(duplicate, input.RequestId, input.Copy);
                    Notify(Hurry(duplicate, await Others(duplicate, ct), now), "urgent");
                }
                else
                    db.Duplicates.Add(new DuplicateReport { RequestId = input.RequestId, CaseId = duplicate.Id, Fingerprint = fingerprint });
                await Save(ct);
                await transaction.CommitAsync(ct);
                return duplicate.Id;
            }
            var since = now.AddDays(-1);
            if (await db.Cases.CountAsync(c => c.ItemId != null && c.Applicant == input.Reporter &&
                    c.ReceivedAt > since && c.Kind == "report", ct) >= 20)
                throw new Rejection(429, "report-limit", "Use Support for an urgent or legal matter.");
        }
        var ticket = new SupportCase
        {
            Instance = queue.Id, Kind = input.Category == "copyright" ? "copyright" : "report", ItemId = input.ItemId,
            ItemVersion = input.Version, ItemKind = input.Kind, Owner = input.Author, Applicant = input.Reporter,
            Reference = input.Kind + "/" + input.ItemId, ReceivedAt = now
        };
        ticket.Route([ticket.Kind], now);
        if (urgent) ticket.UrgentReport(now);
        Record(ticket, input.RequestId, fingerprint, input.Reporter, false, "report", "applicant", details, now);
        // Every new reporter changes who will receive a reply to the combined case.
        // Invalidate an open review even when no additional alert is needed.
        var others = await Others(ticket, ct);
        var first = First(ticket, others);
        var news = first == ticket || urgent && first.Priority != "urgent";
        if (news) Hurry(ticket, others, now);
        else first.Revision++;
        db.Cases.Add(ticket);
        Keep(ticket, input.RequestId, input.Copy);
        if (ticket.Kind == "report" && input.Kind is not ("profile" or "agent") &&
            await same.Where(c => c.Status != "closed" && c.Kind == "report" && !c.Appealed &&
                c.Applicant != null && c.Applicant != input.Reporter && c.Owner == input.Author)
                .Select(c => c.Applicant).Distinct().CountAsync(ct) >= 2 &&
            !await ItemHistory(ticket).AnyAsync(d => d.Version == input.Version, ct) &&
            !await ItemHistory(ticket).Select(d => d.Hidden).FirstOrDefaultAsync(ct))
        {
            first.UrgentReport(now);
            await Decide(first, true, true, ct);
            TellOwner(first, "hide", "Several people reported your item. We asked the product to hide it pending review.", now);
            news = true;
        }
        if (news) Notify(first, first.Priority);
        await Save(ct);
        await transaction.CommitAsync(ct);
        return ticket.Id;
    }
}
