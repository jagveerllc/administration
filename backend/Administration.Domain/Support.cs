namespace Administration.Domain;

// Public requests never choose an authoritative item ID or an enforcement state.
public sealed record Intake(string Instance, string Kind, string? Reference, string Details, string? Contact,
    bool Representative, Guid RequestId, string AccessKey, string[]? Categories = null);
public sealed record CaseAction(Guid RequestId, int Revision, string Action, string Message)
{
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? ItemKind { get; init; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? ItemId { get; init; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public DateTimeOffset? Deadline { get; init; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? RemovalOutcome { get; init; }
}
public sealed record DutyView(string Duty, DateTime DueAt);
public sealed record ItemDecisionView(bool Hidden, long Position, DateTime At, string Status);
public sealed record ProductNotice(Guid RequestId, string Reporter, string Category, string? Reason,
    string Kind, string ItemId, string Version, string Author, bool MembershipChecked, string? Summary, ReportedCopy? Copy = null);
public sealed record MessageView(string Author, string Message, DateTime At)
{
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? Audience { get; init; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public int? Revision { get; init; }
}
public sealed record CaseView(Guid Id, string Instance, string Kind, string Reference, string Status, int Revision,
    DateTime ReceivedAt, DateTime? DueAt, string[] Actions, MessageView[] Messages, string[] Categories,
    bool? Held, string? Assignee, string? Contact, bool? Representative, string? Priority, string? ReplyAudience)
{
    public string[]? VerifiableKinds { get; init; }
    public DutyView[]? Duties { get; init; }
    // For a reviewer.
    public DateTime? ClosedAt { get; init; }
    // For a reviewer who opens one case: the app sent a copy of what was reported.
    public bool? HasCopies { get; init; }
    // For a reviewer: how many people reported the same version of this item, when it is more than one.
    public int? Reports { get; init; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public ItemDecisionView? ItemDecision { get; init; }
}

public sealed class SupportCase
{
    // Every reviewer of a queue sees a case about these alone. Any other needs a specialist.
    public static readonly string[] Ordinary = ["report", "other", "bug", "appeal"];

    public Guid Id { get; init; } = Guid.NewGuid();
    public required string Instance { get; init; }
    public required string Kind { get; init; }
    public required string Reference { get; set; }
    public string? Contact { get; set; }
    public string? Applicant { get; set; }
    public string? AccessHash { get; set; }
    public bool Representative { get; init; }
    public string? ItemKind { get; set; }
    public string? ItemId { get; set; }
    public string? ItemVersion { get; set; }
    public string? Owner { get; set; }
    public int Revision { get; set; } = 1;
    public required DateTime ReceivedAt { get; init; }
    public DateTime? ClosedAt { get; set; }
    public DateTime? DueAt { get; set; }
    public string Status { get; set; } = "open";
    public string Priority { get; set; } = "routine";
    public bool Held { get; set; }
    public bool Verified { get; set; }
    public bool Appealed { get; set; }
    public string? Assignee { get; set; }
    public string? DecidedBy { get; set; }
    public bool? Restriction { get; set; }
    public DateTime? RedactedAt { get; set; }
    public List<CaseEntry> History { get; } = [];
    public List<CaseClock> Clocks { get; } = [];

    public static readonly string[] Kinds = ["report", "bug", "privacy", "copyright", "counter-notice",
        "intimate-imagery", "child-safety", "threat", "other"];

    // Handled by specialists: what the law may set a deadline for.
    public bool Special => Clocks.Any(c => !c.IsDuty() && !Ordinary.Contains(c.Category));

    // Internal triage targets, never a calculation of a statutory deadline.
    public void Route(IEnumerable<string> kinds, DateTime now)
    {
        foreach (var kind in kinds.Distinct(StringComparer.Ordinal))
        {
            if (!Kinds.Contains(kind)) throw Rejection.Invalid();
            var deadline = kind switch
            {
                "threat" or "child-safety" => now.AddMinutes(15),
                "intimate-imagery" => now.AddHours(1),
                "copyright" or "counter-notice" or "privacy" => now.AddHours(24),
                _ => now.AddDays(2)
            };
            Clocks.Add(new CaseClock { Category = kind, DueAt = deadline });
            if (deadline <= now.AddHours(1)) Priority = "urgent";
            else if (Priority == "routine" && deadline <= now.AddDays(1)) Priority = "specialist";
        }
        DueAt = Clocks.Min(c => c.DueAt);
    }

    public void UrgentReport(DateTime now)
    {
        Priority = "urgent";
        var target = now.AddMinutes(15);
        foreach (var clock in Clocks.Where(k => k.Category == "report" && k.ClosedAt == null && k.DueAt > target))
            clock.DueAt = target;
        if (DueAt == null || DueAt > target) DueAt = target;
    }

    // The reviewer records the full applicable processor set at verification. A subsequent
    // configuration change must never silently remove an outstanding obligation.
    public IEnumerable<string> Outstanding()
    {
        var verification = History.SingleOrDefault(e => e.Staff && e.Action.StartsWith("verify/", StringComparison.Ordinal));
        if (verification == null) return [];
        return verification.Action.Split('/').Skip(1).Where(processor =>
            !History.Any(e => e.Staff && e.Action == "confirm/" + processor.Split(':')[0] && e.Revision > verification.Revision));
    }

    public string[] Allowed(string? subject, bool staff, bool custody, DateTime now, bool owner = false, bool sole = false)
    {
        if (RedactedAt != null) return [];
        var actions = new List<string>();
        if (!staff)
        {
            if (Status != "closed" && (ItemId == null || (owner ? Appealed : !Appealed))) actions.Add("reply");
            if (!owner && !Appealed && Status != "closed" && ItemId == null && Kind == "privacy" && !Verified)
            {
                actions.Add("correct-contact");
                if (Clocks.Where(c => !c.IsDuty()).All(c => c.Category == "privacy")) actions.Add("withdraw");
            }
            if (Status == "closed" && !Appealed && !History.Any(e => e.Action == "withdraw") && ClosedAt > now.AddDays(-30) &&
                (owner ? Restriction == true : ItemId == null && Kind is "privacy" or "report"))
                actions.Add("appeal");
            return actions.ToArray();
        }
        if (!sole && (Applicant == subject || Owner == subject)) return [];
        // An independent decision ends the appeal. The original reviewer may then resume
        // authorized custody duties without acquiring any power to decide the appeal.
        var ownAppeal = !sole && Appealed && DecidedBy == subject;
        if (custody && (!ownAppeal || Status == "closed")) actions.Add(Held ? "release" : "hold");
        if (ownAppeal) return actions.ToArray();
        actions.Add("note");
        // The only reviewer has every case already.
        if (!sole && (Status != "closed" || this.Pending().Any())) actions.Add("assign");
        if (Status == "closed") return actions.ToArray();
        actions.Add("reply");
        if (Status == "appealed") actions.AddRange(["uphold", "overturn"]);
        else
        {
            var outstanding = Outstanding().ToArray();
            // Refusing somebody who can't show who they are is the one way to close it without that.
            if (Clocks.Any(c => c.Category == "privacy") && !Verified) actions.AddRange(["verify", "dismiss"]);
            else if (ItemId != null) actions.AddRange(["restrict", "restore"]);
            else if (outstanding.Length == 0) actions.Add("resolve");
            foreach (var processor in outstanding)
            {
                var id = processor.Split(':')[0];
                if (!processor.Contains(':')) actions.Add("confirm/" + id);
                else if (!Held) actions.Add("check/" + id);
                actions.Add("failed/" + id);
            }
        }
        return actions.ToArray();
    }

    // A step failed: somebody has to look now.
    public void Raise(DateTime now)
    {
        Priority = "urgent";
        // Preserve the urgent triage deadline if another task is added or completed.
        var triage = Clocks.Where(k => !k.IsDuty() && k.ClosedAt == null).MinBy(k => k.DueAt);
        if (triage != null && triage.DueAt > now) triage.DueAt = now;
        DueAt = DueAt < now ? DueAt : now;
    }

    public void Act(CaseAction request, string? subject, bool staff, bool custody, DateTime now, bool owner, bool sole = false)
    {
        if (request.Revision != Revision) throw Stale();
        if (!Allowed(subject, staff, custody, now, owner, sole).Contains(request.Action))
            throw new Rejection(403, "case-action-denied", "You cannot take this action on the case.");
        switch (request.Action)
        {
            case "correct-contact":
                if (!Protocol.Text(request.Message, 254) ||
                    !System.Net.Mail.MailAddress.TryCreate(request.Message, out var address) || address.Address != request.Message)
                    throw Rejection.Invalid();
                Contact = request.Message;
                break;
            case "withdraw":
                Status = "closed";
                ClosedAt = now;
                DueAt = null;
                foreach (var clock in Clocks.Where(c => c.ClosedAt == null && !c.IsDuty())) clock.ClosedAt = now;
                this.RecomputeDeadline();
                break;
            case "assign":
                Assignee = subject;
                break;
            case "hold": Held = true; break;
            case "release": Held = false; break;
            case "verify": Verified = true; break;
            case string action when action.StartsWith("failed/", StringComparison.Ordinal): Raise(now); break;
            case "appeal":
                Status = "appealed";
                Appealed = true;
                Assignee = null;
                DueAt = now.AddDays(1);
                ClosedAt = null;
                Clocks.Add(new CaseClock { Category = "appeal", DueAt = DueAt.Value });
                this.RecomputeDeadline();
                break;
            case "restrict": case "restore": case "resolve": case "dismiss": case "uphold": case "overturn":
                if (request.Action is "restrict" or "restore") Restriction = request.Action == "restrict";
                if (request.Action == "overturn" && ItemId != null) Restriction = false;
                if (!Appealed) DecidedBy = subject;
                Status = "closed";
                ClosedAt = now;
                DueAt = null;
                foreach (var clock in Clocks.Where(c => c.ClosedAt == null && !c.IsDuty())) clock.ClosedAt = now;
                this.RecomputeDeadline();
                break;
        }
        Revision++;
    }

    public static Rejection Stale() => new(409, "case-conflict", "Reload this case before acting again.");

    public CaseView View(string? subject, bool staff, bool custody, DateTime now, bool owner = false, bool sole = false)
    {
        var visible = History.Where(e => staff || (owner ? e.Audience == "owner" : e.Audience == "applicant"))
            .OrderBy(e => e.Revision).Select(e => new MessageView(
                e.Audience == "internal" ? "internal" : e.Staff ? "operator" : "applicant", e.Message, e.At)
            { Audience = staff ? e.Audience : null, Revision = staff ? e.Revision : null });
        // An owner's appeal is a separate conversation from the reporter's closed submission.
        var original = !staff && !owner && ItemId != null && Appealed;
        var revision = original ? History.Where(e => e.Action is "restrict" or "restore")
            .Select(e => e.Revision).DefaultIfEmpty(1).Min() : Revision;
        return new(Id, Instance, Kind, owner ? ItemKind + "/" + ItemId : Reference, original ? "closed" : Status, revision, ReceivedAt, original ? null : staff ? DueAt : Clocks.Where(c => !c.IsDuty() && c.ClosedAt == null).Min(c => (DateTime?)c.DueAt),
            Allowed(subject, staff, custody, now, owner, sole), visible.ToArray(),
            Clocks.Where(c => !c.IsDuty() && (!original || c.Category != "appeal")).Select(c => c.Category).Order().ToArray(), staff ? Held : null, staff ? Assignee : null,
            staff ? Contact : null, staff ? Representative : null, staff ? Priority : null, staff ? Appealed && ItemId != null ? "owner" : "applicant" : null)
        { ClosedAt = staff ? ClosedAt : null };
    }
}

public sealed class CaseClock
{
    public Guid Id { get; init; } = Guid.NewGuid();
    public required string Category { get; init; }
    public required DateTime DueAt { get; set; }
    public DateTime? ClosedAt { get; set; }
    public DateTime? AlertedAt { get; set; }
    public int PolicyVersion { get; init; } = 1;
}

public sealed class CaseEntry
{
    public required Guid RequestId { get; init; }
    public required Guid CaseId { get; init; }
    public required int Revision { get; init; }
    public required string Fingerprint { get; init; }
    public string? Subject { get; set; }
    public required bool Staff { get; init; }
    public required string Action { get; init; }
    public required string Audience { get; init; }
    public required string Message { get; set; }
    public required DateTime At { get; init; }
}

public sealed class WorkNotice
{
    public Guid Id { get; init; } = Guid.NewGuid();
    public required Guid CaseId { get; init; }
    public required int Revision { get; init; }
    public required string Instance { get; init; }
    public required string Topic { get; init; }
    public required DateTime CreatedAt { get; init; }
    public DateTime? LastAttemptAt { get; set; }
    public DateTime? DeliveredAt { get; set; }
}

public sealed class DecisionHead
{
    public required string Instance { get; init; }
    public Guid Epoch { get; init; } = Guid.NewGuid();
    public long Position { get; set; }
    public long Acknowledged { get; set; }
}

public sealed class ItemDecision
{
    public required string Instance { get; init; }
    public required long Position { get; init; }
    public required Guid CaseId { get; init; }
    public required string Kind { get; init; }
    public required string ItemId { get; init; }
    public required string Version { get; init; }
    public required bool Hidden { get; init; }
    public required bool Temporary { get; init; }
    public required DateTime At { get; init; }
}

public sealed class DuplicateReport
{
    public required Guid RequestId { get; init; }
    public required Guid CaseId { get; init; }
    public required string Fingerprint { get; init; }
}
