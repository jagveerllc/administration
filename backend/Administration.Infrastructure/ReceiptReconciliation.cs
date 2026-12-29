using System.Security.Cryptography;
using System.Text;
using Administration.Application;
using Administration.Domain;
using Microsoft.EntityFrameworkCore;

namespace Administration.Infrastructure;

// Poll only when explicitly enabled, and only for work already authorized at verification.
// Never send public case text or create a human approval. The source controls fulfillment.
public sealed class ReceiptReconciliation(IDbContextFactory<OperationsDb> factory, SupportSettings settings,
    ProcessorReceipts source, TimeProvider clock)
{
    public async Task Run(CancellationToken ct)
    {
        var queues = settings.Queues.Where(q => q.PollReceipts).Select(q => q.Id).ToArray();
        if (queues.Length == 0) return;
        await using var index = await factory.CreateDbContextAsync(ct);
        Guid? after = null;
        while (true)
        {
            var ids = await index.Cases.AsNoTracking().Where(c => queues.Contains(c.Instance) &&
                    c.Status != "closed" && !c.Held && c.Verified && c.RedactedAt == null && !c.Appealed &&
                    (after == null || c.Id.CompareTo(after.Value) > 0))
                .OrderBy(c => c.Id).Select(c => c.Id).Take(25).ToArrayAsync(ct);
            foreach (var id in ids) await Check(id, ct);
            if (ids.Length < 25) return;
            after = ids[^1];
        }
    }

    private async Task Check(Guid id, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        var ticket = await db.Cases.Include(c => c.History).Include(c => c.Clocks).AsSplitQuery()
            .SingleOrDefaultAsync(c => c.Id == id && c.Status != "closed" && !c.Held && c.Verified &&
                c.RedactedAt == null && !c.Appealed, ct);
        if (ticket == null || !settings.Queue(ticket.Instance).PollReceipts) return;
        var queue = settings.Queue(ticket.Instance);
        var snapshot = ticket.Revision;
        var changed = false;
        foreach (var step in ticket.Outstanding().Where(token => token.Contains(':')).ToArray())
        {
            // Do not make another inquiry after a hold or any other concurrent change.
            if (!await db.Cases.AsNoTracking().AnyAsync(c => c.Id == id && c.Revision == snapshot &&
                !c.Held && c.RedactedAt == null && c.Status != "closed", ct)) return;
            var processor = step.Split(':')[0];
            var action = "failed/" + processor;
            ProcessorReceipts.Result? result = null;
            try { result = await source.Read(queue, ticket, processor, ct); }
            catch (Rejection) { /* Missing or invalid evidence stays open and alerts a human once. */ }
            if (result?.Status == "pending") continue;
            var now = clock.GetUtcNow().UtcDateTime;
            var fulfilled = result?.Status == "fulfilled";
            if (fulfilled) action = "confirm/" + processor;
            if (!fulfilled && ticket.History.Any(e => e.Staff && e.Action == action)) continue;
            ticket.Revision++;
            if (!fulfilled)
            {
                ticket.Escalate(now);
                db.Notices.Add(new WorkNotice { CaseId = id, Instance = queue.Id, Revision = ticket.Revision,
                    CreatedAt = now, Topic = "urgent" });
            }
            var request = Guid.NewGuid();
            ticket.History.Add(new CaseEntry
            {
                RequestId = request, CaseId = id, Revision = ticket.Revision, Staff = true, Audience = "internal",
                Fingerprint = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"{id:D}/{action}/{request:D}"))),
                Action = action, At = now, Message = fulfilled
                    ? $"Automated check for {processor}. Receipt {result!.Receipt} at verification {result.VerificationRevision}."
                    : $"Automated check for {processor} failed. Reconcile with the service and check the receipt again."
            });
            changed = true;
        }
        if (!changed) return;
        // A simultaneous hold, staff update or poll wins. Re-evaluate from scratch on the next pass.
        try { await db.SaveChangesAsync(ct); }
        catch (DbUpdateConcurrencyException) { }
        catch (DbUpdateException e) when (e.InnerException is Npgsql.PostgresException { SqlState: "23505" }) { }
    }
}
