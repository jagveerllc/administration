using Microsoft.EntityFrameworkCore;

namespace Administration.Infrastructure;

/// <summary>
/// The <c>DatabaseAccess</c> section: a database login for each server, so that the public one can't read the operators' journal
/// or what was reported. The migration gives them their rights. A server without one uses the migration's own.
/// </summary>
public sealed class DatabaseAccess
{
    public const string SectionName = "DatabaseAccess";

    public string? Console { get; init; }
    public string? Support { get; init; }

    /// <summary>Safe to repeat. It has to run after each migration, because a new table is closed to both logins.</summary>
    public async Task ApplyAsync(OperationsDb db, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(Console) && string.IsNullOrEmpty(Support)) return;
        await using var file = typeof(DatabaseAccess).Assembly.GetManifestResourceStream("DatabaseAccess.sql")!;
        var script = await new StreamReader(file).ReadToEndAsync(ct);
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlAsync($"""
            SELECT set_config('administration.console', {Console ?? ""}, true), set_config('administration.support', {Support ?? ""}, true),
                set_config('search_path', 'pg_catalog, public', true)
            """, ct);
        await db.Database.ExecuteSqlRawAsync(script, ct);
        await transaction.CommitAsync(ct);
    }
}
