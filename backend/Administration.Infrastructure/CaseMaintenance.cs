using System.Net.Http.Json;
using Administration.Application;
using Administration.Domain;
using Microsoft.EntityFrameworkCore;

namespace Administration.Infrastructure;

public sealed class CaseMaintenance(IDbContextFactory<OperationsDb> factory, TimeProvider clock, SupportSettings settings,
    IHttpClientFactory clients)
{
    // Transport success is not a human acknowledgement. A reviewer must take responsibility
    // after the alert. An appeal starts fresh triage, but an open duty survives the decision.
    public static IQueryable<WorkNotice> Unacknowledged(OperationsDb db, string[] queues) =>
        db.Notices.Where(n => queues.Contains(n.Instance) && (n.Topic == "urgent" || n.Topic.StartsWith("overdue-")) &&
            db.Cases.Any(c => c.Id == n.CaseId && (n.Topic.StartsWith("overdue-")
                ? c.Clocks.Any(k => k.ClosedAt == null && k.AlertedAt == n.CreatedAt && "overdue-" + k.Category == n.Topic)
                : c.Status != "closed" && !c.History.Any(e => e.Action == "appeal" && e.Revision > n.Revision))) &&
            !db.Entries.Any(e => e.CaseId == n.CaseId && e.Revision > n.Revision && e.Staff && e.Action == "assign"));

    public async Task Process(CancellationToken ct)
    {
        var queues = settings.Queues.Select(q => q.Id).ToArray();
        try
        {
            await Maintain(queues, ct);
        }
        finally
        {
            // A racing case edit can roll back maintenance. Existing alerts have their own commit.
            if (settings.DispatchUrl != null && !ct.IsCancellationRequested)
                await Dispatch(queues, ct);
        }
    }

    private async Task Maintain(string[] queues, CancellationToken ct)
    {
        var now = clock.GetUtcNow().UtcDateTime;
        await using var db = await factory.CreateDbContextAsync(ct);
        // Clock and outbox share a commit. A message or reassignment never postpones a deadline.
        var due = await db.Cases.Include(c => c.Clocks)
            .Where(c => queues.Contains(c.Instance) && c.Clocks.Any(k => k.DueAt <= now && k.ClosedAt == null && k.AlertedAt == null))
            .OrderBy(c => c.DueAt).Take(100).ToArrayAsync(ct);
        foreach (var ticket in due)
        {
            ticket.Revision++;
            ticket.Priority = "urgent";
            if (!ticket.Appealed && ticket.Status != "closed") ticket.Status = "escalated";
            foreach (var item in ticket.Clocks.Where(k => k.DueAt <= now && k.ClosedAt == null && k.AlertedAt == null))
            {
                item.AlertedAt = now;
                db.Notices.Add(new WorkNotice
                {
                    CaseId = ticket.Id, Instance = ticket.Instance, Revision = ticket.Revision,
                    Topic = "overdue-" + item.Category, CreatedAt = now
                });
            }
        }
        var alertCutoff = now.AddMinutes(-5);
        var unclaimed = await Unacknowledged(db, queues)
            .Where(n => n.CreatedAt <= alertCutoff && !db.Notices.Any(d =>
                d.CaseId == n.CaseId && d.Revision == n.Revision && d.Topic == "deputy"))
            .OrderBy(n => n.CreatedAt).Take(100).ToArrayAsync(ct);
        foreach (var alert in unclaimed.DistinctBy(n => (n.CaseId, n.Revision)))
            db.Notices.Add(new WorkNotice
            {
                Instance = alert.Instance, CaseId = alert.CaseId, Revision = alert.Revision,
                Topic = "deputy", CreatedAt = now
            });
        if (settings.RetentionDays is { } days)
        {
            var cutoff = now.AddDays(-days);
            var expired = await db.Cases.Include(c => c.History)
                .Where(c => queues.Contains(c.Instance) && c.Status == "closed" && c.ClosedAt < cutoff && c.RedactedAt == null && !c.Held &&
                    // Restoration requires a reviewable case and a known owner, even after the appeal window.
                    c.Restriction != true && !c.Clocks.Any(k => k.ClosedAt == null) &&
                    !db.Notices.Any(n => n.CaseId == c.Id && n.DeliveredAt == null))
                .OrderBy(c => c.ClosedAt).Take(50).ToArrayAsync(ct);
            foreach (var ticket in expired)
            {
                ticket.Applicant = ticket.Owner = ticket.Contact = ticket.AccessHash = null;
                ticket.Reference = "";
                ticket.Revision++;
                ticket.RedactedAt = now;
                foreach (var entry in ticket.History)
                {
                    entry.Message = "";
                    if (!entry.Staff) entry.Subject = null;
                }
            }
        }
        await db.SaveChangesAsync(ct);
    }

    private async Task Dispatch(string[] queues, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        using var client = clients.CreateClient("support-dispatch");
        // The client times out after five seconds. A short lease outlasts that attempt even with
        // two workers. A crashed worker releases its notices before the next normal tick.
        var eligible = clock.GetUtcNow().UtcDateTime.AddSeconds(-15);
        var pending = db.Notices.AsNoTracking().Where(n => queues.Contains(n.Instance) &&
            n.DeliveredAt == null && (n.LastAttemptAt == null || n.LastAttemptAt <= eligible));
        var fresh = await pending.Where(n => n.LastAttemptAt == null &&
                (n.Topic == "deputy" || n.Topic == "urgent" || n.Topic.StartsWith("overdue-")))
            .OrderBy(n => n.CreatedAt).ThenBy(n => n.Id).Take(100).ToArrayAsync(ct);
        var backlog = await pending.Where(n => n.LastAttemptAt != null ||
                (n.Topic != "deputy" && n.Topic != "urgent" && !n.Topic.StartsWith("overdue-")))
            .OrderBy(n => n.LastAttemptAt ?? n.CreatedAt).ThenBy(n => n.Id).Take(100).ToArrayAsync(ct);

        // Reserve capacity for new emergencies and older notices. Failed messages return to the
        // back of the rotation. Slow responses must not consume the entire 30-second clock cycle.
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(ct);
        budget.CancelAfter(TimeSpan.FromSeconds(12));
        foreach (var notice in Alternate(fresh, backlog).Take(100))
        {
            ct.ThrowIfCancellationRequested();
            if (budget.IsCancellationRequested) break;
            var attempted = clock.GetUtcNow().UtcDateTime;
            var row = db.Notices.Where(n => n.Id == notice.Id && n.DeliveredAt == null);
            var claimed = await row.Where(n => n.LastAttemptAt == notice.LastAttemptAt)
                .ExecuteUpdateAsync(update => update.SetProperty(n => n.LastAttemptAt, attempted), ct);
            if (claimed == 0) continue;
            // The receiver must deduplicate the durable notice ID. Never send addresses, reasons, URLs or message bodies.
            using var request = new HttpRequestMessage(HttpMethod.Post, settings.DispatchUrl);
            request.Headers.Add("X-Dispatch-Key", settings.DispatchKey);
            request.Headers.Add("Idempotency-Key", notice.Id.ToString("D"));
            request.Content = JsonContent.Create(new
            {
                notice.Id, notice.CaseId, notice.Revision, notice.Instance, notice.Topic, notice.CreatedAt
            });
            try
            {
                using var response = await client.SendAsync(request, budget.Token);
                if (!response.IsSuccessStatusCode) continue;
                var delivered = clock.GetUtcNow().UtcDateTime;
                await row.ExecuteUpdateAsync(update => update.SetProperty(n => n.DeliveredAt, delivered), ct);
            }
            catch (HttpRequestException) { continue; }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested) { continue; }
        }
    }

    private static IEnumerable<WorkNotice> Alternate(WorkNotice[] fresh, WorkNotice[] backlog)
    {
        for (var i = 0; i < Math.Max(fresh.Length, backlog.Length); i++)
        {
            if (i < fresh.Length) yield return fresh[i];
            if (i < backlog.Length) yield return backlog[i];
        }
    }
}
