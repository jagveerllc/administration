using Administration.Application;
using Administration.Domain;
using Microsoft.EntityFrameworkCore;

namespace Administration.Infrastructure;

public sealed class OperationsDb(DbContextOptions<OperationsDb> options) : DbContext(options)
{
    public DbSet<OperationRecord> Commands => Set<OperationRecord>();
    public DbSet<ReadRecord> Reads => Set<ReadRecord>();

    protected override void OnModelCreating(ModelBuilder model)
    {
        var commands = model.Entity<OperationRecord>();
        commands.HasKey(x => x.RequestId);
        commands.Property(x => x.CompletedAt).IsConcurrencyToken();
        commands.HasIndex(x => new { x.Instance, x.StartedAt });
        var reads = model.Entity<ReadRecord>();
        reads.HasKey(x => x.Id);
        reads.HasIndex(x => x.ReadAt);
    }
}

public sealed class ReadRecord
{
    public Guid Id { get; init; } = Guid.NewGuid();
    public required DateTimeOffset ReadAt { get; init; }
    public required string Subject { get; init; }
    public required string Instance { get; init; }
    public required string Resource { get; init; }
}

public sealed class OperationRecord
{
    public required Guid RequestId { get; init; }
    public required string Subject { get; init; }
    public required string Instance { get; init; }
    public required string Resource { get; init; }
    public required string Action { get; init; }
    public required string Target { get; init; }
    public required string Revision { get; init; }
    public required string ManifestDigest { get; init; }
    public required string Reason { get; init; }
    public required DateTimeOffset StartedAt { get; init; }
    public DateTimeOffset? CompletedAt { get; set; }
    public string? Rejected { get; set; }
    public string? AppliedRevision { get; set; }

    internal Intent Intent() => new(RequestId, Subject, Instance, Resource, Action, Target, Revision, ManifestDigest, Reason);
}

public sealed class Journal(IDbContextFactory<OperationsDb> contexts, TimeProvider clock) : IJournal
{
    public async Task Read(string subject, string instance, string resource, CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);
        db.Reads.Add(new ReadRecord { ReadAt = clock.GetUtcNow(), Subject = subject, Instance = instance, Resource = resource });
        await db.SaveChangesAsync(ct);
    }

    private static Rejection Conflict() =>
        new(409, "request-conflict", "This request identifier cannot be used for that change.");

    public async Task<Receipt?> Begin(Intent intent, CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);
        var record = await db.Commands.FindAsync([intent.RequestId], ct);
        if (record == null)
        {
            db.Commands.Add(new OperationRecord
            {
                RequestId = intent.RequestId, Instance = intent.Instance, Subject = intent.Subject,
                Resource = intent.Resource, Action = intent.Action, Target = intent.Target, Revision = intent.Revision,
                Reason = intent.Reason, ManifestDigest = intent.ManifestDigest, StartedAt = clock.GetUtcNow()
            });
            try
            {
                await db.SaveChangesAsync(ct);
                return null;
            }
            catch (DbUpdateException)
            {
                // A concurrent duplicate may have won the primary key. Never assume the two intents match.
                db.ChangeTracker.Clear();
                record = await db.Commands.FindAsync([intent.RequestId], ct);
                if (record == null) throw;
            }
        }
        if (record.Intent() != intent || record.Rejected != null) throw Conflict();
        // Providers must atomically deduplicate the original ID. An unknown outcome is retried there.
        return record.AppliedRevision is { } revision
            ? new Receipt(intent.RequestId, "applied", "This change was already applied.", revision)
            : null;
    }

    public async Task Finish(Intent intent, Receipt? receipt, string? rejection, CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);
        var record = await db.Commands.SingleAsync(x => x.RequestId == intent.RequestId, ct);
        if (record.Intent() != intent) throw Conflict();
        if (record.CompletedAt == null)
        {
            record.CompletedAt = clock.GetUtcNow();
            record.AppliedRevision = receipt?.Revision;
            record.Rejected = rejection;
            try { await db.SaveChangesAsync(ct); }
            catch (DbUpdateConcurrencyException) { await db.Entry(record).ReloadAsync(ct); }
        }
        if (record.AppliedRevision != receipt?.Revision || record.Rejected != rejection) throw Conflict();
    }
}
