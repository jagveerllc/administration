using Administration.Domain;
using System.Net.Mail;

namespace Administration.Application;

public sealed class SupportSettings
{
    public bool Enabled { get; init; }
    public bool Public { get; init; }
    public string? FallbackEmail { get; init; }
    public ReviewerOptions? Review { get; init; }
    public OwnershipOptions? Ownership { get; init; }
    public string? DispatchUrl { get; init; }
    public string? DispatchKey { get; init; }
    public int? RetentionDays { get; init; }
    public string? MemberClientId { get; init; }
    public string MemberAudience { get; init; } = "support-api";
    public string[] HistoryOnly { get; init; } = [];
    public CaseQueue[] Queues { get; init; } = [];
    public bool Staff(string subject) => Enabled && !Public && Queues.Any(q => q.Reviewers.Contains(subject));
    public CaseQueue Queue(string instance) => Queues.FirstOrDefault(q => q.Id == instance) ?? throw Rejection.Unavailable();

    public void Validate(Registration registration)
    {
        if (!Enabled && !Public) return;
        static void Require(bool value)
        {
            if (!value) throw new InvalidOperationException("Invalid Support configuration. Check surface, issuer clients, queue IDs, grants and separate intake keys.");
        }
        Require(Enabled && Queues.Length > 0 && (!Public || registration.Providers.Length == 0));
        Require(FallbackEmail != null && MailAddress.TryCreate(FallbackEmail, out var address) && address.Address == FallbackEmail);
        Require(MemberClientId == null || Protocol.Id(MemberClientId) && MemberClientId != registration.ClientId);
        Require(Protocol.Id(MemberAudience) && MemberAudience != registration.Audience);
        var keys = registration.Providers.Select(p => Convert.ToHexString(Convert.FromBase64String(p.SigningKey))).ToHashSet();
        Require(RetentionDays is null or >= 90 and <= 3650);
        Require(!Public || DispatchUrl == null && DispatchKey == null && RetentionDays == null);
        if (Review is { } reviewer)
        {
            var bytes = new byte[64];
            Require(!Public && Protocol.Id(reviewer.InstanceId) &&
                Uri.TryCreate(reviewer.Origin, UriKind.Absolute, out var origin) && origin.Scheme == "https" &&
                origin.UserInfo.Length == 0 && reviewer.Origin == origin.GetLeftPart(UriPartial.Authority) &&
                Convert.TryFromBase64String(reviewer.ReviewerKey, bytes, out var count) &&
                count >= 32 && keys.Add(Convert.ToHexString(bytes, 0, count)));
        }
        if (Ownership is { } owner)
        {
            var bytes = new byte[64];
            Require(Public && MemberClientId != null && Protocol.Id(owner.InstanceId) &&
                Uri.TryCreate(owner.Origin, UriKind.Absolute, out var origin) && origin.Scheme == "https" &&
                origin.UserInfo.Length == 0 && owner.Origin == origin.GetLeftPart(UriPartial.Authority) &&
                Convert.TryFromBase64String(owner.OwnerKey, bytes, out var count) &&
                count >= 32 && keys.Add(Convert.ToHexString(bytes, 0, count)));
        }
        if (DispatchUrl != null || DispatchKey != null)
        {
            var key = new byte[64];
            Require(Uri.TryCreate(DispatchUrl, UriKind.Absolute, out var uri) && uri.Scheme == "https" &&
                uri.UserInfo.Length == 0 && uri.Query.Length == 0 && uri.Fragment.Length == 0 &&
                !string.IsNullOrEmpty(DispatchKey) && Convert.TryFromBase64String(DispatchKey, key, out var length) &&
                length >= 32 && keys.Add(Convert.ToHexString(key, 0, length)));
        }
        var ids = new HashSet<string>();
        Require(HistoryOnly.Length == 0 || Public && MemberClientId != null && HistoryOnly.All(id => Protocol.Id(id) && ids.Add(id)));
        foreach (var q in Queues)
        {
            Require(Protocol.Id(q.Id) && ids.Add(q.Id) && Protocol.Text(q.Name, 100));
            Require(!Public || q.Reviewers.Length == 0 && q.Custodians.Length == 0 && q.Specialists.Length == 0 && q.ServiceKey == null);
            Require(q.Processors.Length <= 12 && q.Processors.All(Protocol.Id) &&
                q.Processors.Distinct().Count() == q.Processors.Length && (!Public || q.Processors.Length == 0));
            Require(Public || q.Reviewers.Length > 0 && q.Reviewers.All(v => Protocol.Text(v, 255)) &&
                q.Custodians.Concat(q.Specialists).All(q.Reviewers.Contains));
            if (q.ServiceKey != null)
            {
                var bytes = new byte[64];
                Require(Convert.TryFromBase64String(q.ServiceKey, bytes, out var len) && len >= 32 &&
                    keys.Add(Convert.ToHexString(bytes, 0, len)) && q.ItemKinds.All(Protocol.Id));
            }
        }
    }
}

public sealed record ReviewerOptions(string Origin, string InstanceId, string ReviewerKey);

public sealed record OwnershipOptions(string Origin, string InstanceId, string OwnerKey);

public sealed class CaseQueue
{
    public string Id { get; init; } = "";
    public string Name { get; init; } = "";
    public string[] Reviewers { get; init; } = [];
    public string[] Processors { get; init; } = [];
    public string[] Custodians { get; init; } = [];
    public string[] Specialists { get; init; } = [];
    public string? ServiceKey { get; init; }
    public string[] ItemKinds { get; init; } = [];
}
