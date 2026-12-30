using Administration.Application;
using Administration.Domain;
using Microsoft.EntityFrameworkCore;

namespace Administration.Infrastructure;

public sealed class OperationsDb(DbContextOptions<OperationsDb> options) : DbContext(options)
{
    public DbSet<OperationRecord> Commands => Set<OperationRecord>();
    public DbSet<ReadRecord> Reads => Set<ReadRecord>();

    public DbSet<SupportCase> Cases => Set<SupportCase>();
    public DbSet<DuplicateReport> Duplicates => Set<DuplicateReport>();
    public DbSet<CaseEntry> Entries => Set<CaseEntry>();
    public DbSet<CaseCopy> Copies => Set<CaseCopy>();
    public DbSet<CaseClock> Clocks => Set<CaseClock>();
    public DbSet<WorkNotice> Notices => Set<WorkNotice>();
    public DbSet<ItemDecision> Decisions => Set<ItemDecision>();
    public DbSet<DecisionHead> Heads => Set<DecisionHead>();

    protected override void OnModelCreating(ModelBuilder model)
    {
        var cases = model.Entity<SupportCase>();
        cases.Property(x => x.Revision).IsConcurrencyToken();
        cases.HasIndex(x => new { x.Instance, x.Status, x.ReceivedAt });
        cases.HasIndex(x => new { x.Instance, x.ItemKind, x.ItemId, x.ItemVersion });
        cases.HasIndex(x => new { x.Applicant, x.ReceivedAt });
        cases.HasMany(x => x.History).WithOne().HasForeignKey(x => x.CaseId);
        cases.HasMany(x => x.Clocks).WithOne().HasForeignKey("CaseId");
        model.Entity<DuplicateReport>().HasKey(x => x.RequestId);
        model.Entity<CaseEntry>().Property(x => x.RequestId).ValueGeneratedNever();
        model.Entity<CaseClock>().Property(x => x.Id).ValueGeneratedNever();
        model.Entity<CaseEntry>().HasKey(x => x.RequestId);
        model.Entity<CaseEntry>().HasIndex(x => new { x.CaseId, x.Revision }).IsUnique();
        model.Entity<CaseCopy>().HasKey(x => x.RequestId);
        model.Entity<CaseCopy>().Property(x => x.RequestId).ValueGeneratedNever();
        model.Entity<CaseCopy>().HasOne<SupportCase>().WithMany().HasForeignKey(x => x.CaseId);
        model.Entity<CaseClock>().HasIndex(x => x.DueAt);
        model.Entity<WorkNotice>().HasIndex(x => new { x.CaseId, x.Revision, x.Topic }).IsUnique();
        model.Entity<WorkNotice>().HasIndex(x => new { x.DeliveredAt, x.CreatedAt });
        model.Entity<DecisionHead>().HasKey(x => x.Instance);
        model.Entity<DecisionHead>().Property(x => x.Position).IsConcurrencyToken();
        model.Entity<DecisionHead>().Property(x => x.Acknowledged).IsConcurrencyToken();
        model.Entity<ItemDecision>().HasKey(x => new { x.Instance, x.Position });
        model.Entity<ItemDecision>().HasIndex(x => new { x.Instance, x.Kind, x.ItemId, x.Position });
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
    public string? ValuesDigest { get; init; }
    public required string Reason { get; init; }
    public required DateTimeOffset StartedAt { get; init; }
    public DateTimeOffset? CompletedAt { get; set; }
    public string? Rejected { get; set; }
    public string? AppliedRevision { get; set; }

    internal Intent Intent() => new(RequestId, Subject, Instance, Resource, Action, Target, Revision, ManifestDigest, Reason, ValuesDigest);
}

public sealed class Journal(IDbContextFactory<OperationsDb> contexts, TimeProvider clock) : IJournal
{
    // Who looked at what, once an hour: a page that is loaded again says nothing new.
    public async Task Read(string subject, string instance, string resource, CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);
        var now = clock.GetUtcNow();
        var since = now.AddHours(-1);
        if (await db.Reads.AnyAsync(r => r.ReadAt > since && r.Subject == subject && r.Instance == instance && r.Resource == resource, ct)) return;
        db.Reads.Add(new ReadRecord { ReadAt = now, Subject = subject, Instance = instance, Resource = resource });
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
                ValuesDigest = intent.ValuesDigest, Reason = intent.Reason, ManifestDigest = intent.ManifestDigest, StartedAt = clock.GetUtcNow()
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
