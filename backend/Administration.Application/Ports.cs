using Administration.Domain;

namespace Administration.Application;

public interface IProviderClient
{
    Task<Manifest> Discover(Provider provider, string subject, CancellationToken ct);
    Task<ItemPage> List(Provider provider, string subject, string resource, string? q, string? view, string? cursor, CancellationToken ct);
    Task<Receipt> Change(Provider provider, string subject, string resource, string action, Change change, CancellationToken ct);
}

public sealed record Intent(Guid RequestId, string Subject, string Instance, string Resource,
    string Action, string Target, string Revision, string ManifestDigest, string Reason, string? ValuesDigest = null);

public interface IJournal
{
    Task Read(string subject, string instance, string resource, CancellationToken ct);
    // Write intent BEFORE dispatch. Do not blindly retry with a fresh key after timeouts.
    Task<Receipt?> Begin(Intent intent, CancellationToken ct);
    Task Finish(Intent intent, Receipt? receipt, string? rejection, CancellationToken ct);
}

public sealed record Actor(string Subject, DateTimeOffset? AuthenticatedAt);
