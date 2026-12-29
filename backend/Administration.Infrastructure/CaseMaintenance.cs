using System.Net.Http.Json;
using Administration.Application;
using Administration.Domain;
using Microsoft.EntityFrameworkCore;

namespace Administration.Infrastructure;

public sealed class CaseMaintenance(IDbContextFactory<OperationsDb> factory, TimeProvider clock, SupportSettings settings,
    IHttpClientFactory clients)
{
    // Transport success is not a human acknowledgement. A reviewer must take responsibility
    // after the alert. Closing the case also ends escalation.
    public static IQueryable<WorkNotice> Unacknowledged(OperationsDb db, string[] queues) =>
        db.Notices.Where(n => queues.Contains(n.Instance) && (n.Topic == "urgent" || n.Topic.StartsWith("overdue-")) &&
            db.Cases.Any(c => c.Id == n.CaseId && c.Status != "closed") &&
            !db.Entries.Any(e => e.CaseId == n.CaseId && e.Revision > n.Revision && e.Staff && e.Action == "assign"));

    public async Task Process(CancellationToken ct)
    {
        var queues = settings.Queues.Select(q => q.Id).ToArray();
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
            if (!ticket.Appealed) ticket.Status = "escalated";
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
        if (settings.DispatchUrl == null) return;
        using var client = clients.CreateClient("support-dispatch");
        var pending = await db.Notices.Where(n => queues.Contains(n.Instance) && n.DeliveredAt == null)
            .OrderByDescending(n => n.Topic == "deputy")
            .ThenByDescending(n => n.Topic == "urgent" || n.Topic.StartsWith("overdue-"))
            .ThenBy(n => n.CreatedAt).Take(100).ToArrayAsync(ct);
        foreach (var notice in pending)
        {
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
                using var response = await client.SendAsync(request, ct);
                if (!response.IsSuccessStatusCode) continue;
                notice.DeliveredAt = clock.GetUtcNow().UtcDateTime;
                await db.SaveChangesAsync(ct);
            }
            catch (HttpRequestException) { break; }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested) { break; }
        }
    }
}
