using Administration.Domain;
using System.Net.Mail;

namespace Administration.Application;

public sealed class SupportSettings
{
    public bool Enabled { get; init; }
    public bool Public { get; init; }
    public string? FallbackEmail { get; init; }
    // Linked at the foot of the public site, which asks people for what they write and how to reach them.
    public string? TermsUrl { get; init; }
    public string? PrivacyUrl { get; init; }
    public ReviewerOptions? Review { get; init; }
    public OwnershipOptions? Ownership { get; init; }
    public string? DispatchUrl { get; init; }
    public string? DispatchKey { get; init; }
    // Name the recipient of each response, for a receiver that knows people by their subject, such as Accounts.
    public bool DispatchRecipients { get; init; }
    // An installation with one reviewer has nobody else to decide an appeal, or about that person's own content.
    public bool SoleReviewer { get; init; }
    public int? RetentionDays { get; init; }
    public int? IntimateImageFollowUpHours { get; init; }
    public string? MemberClientId { get; init; }
    public string MemberAudience { get; init; } = "support-api";
    public string[] HistoryOnly { get; init; } = [];
    public CaseQueue[] Queues { get; init; } = [];
    public bool Staff(string subject) => Enabled && !Public && Queues.Any(q => q.Reviewers.Contains(subject));
    public CaseQueue Queue(string instance) => Queues.FirstOrDefault(q => q.Id == instance) ?? throw Rejection.Unavailable();

    // One file can describe both surfaces. The public one keeps no reviewers, keys or addresses of products, and doesn't offer a
    // queue that is in HistoryOnly.
    public SupportSettings ForMembers() => new()
    {
        Enabled = Enabled, Public = true, FallbackEmail = FallbackEmail, TermsUrl = TermsUrl, PrivacyUrl = PrivacyUrl,
        IntimateImageFollowUpHours = IntimateImageFollowUpHours,
        Ownership = Ownership, MemberClientId = MemberClientId, MemberAudience = MemberAudience, HistoryOnly = HistoryOnly,
        Queues = [.. Queues.Where(q => !HistoryOnly.Contains(q.Id)).Select(q => new CaseQueue { Id = q.Id, Name = q.Name })]
    };

    // Ownership and HistoryOnly are the public surface's. The operators' ignores them.
    public void Validate(Registration registration)
    {
        if (!Enabled && !Public) return;
        static void Require(bool value)
        {
            if (!value) throw new InvalidOperationException("Invalid Support configuration. Check surface, issuer clients, queue IDs, grants and separate intake keys.");
        }
        Require(Enabled && Queues.Length > 0 && (!Public || registration.Providers.Length == 0));
        Require(FallbackEmail != null && MailAddress.TryCreate(FallbackEmail, out var address) && address.Address == FallbackEmail);
        Require(new[] { TermsUrl, PrivacyUrl }.All(link => link == null ||
            Uri.TryCreate(link, UriKind.Absolute, out var page) && page.Scheme == "https" && page.UserInfo.Length == 0));
        Require(MemberClientId == null || Protocol.Id(MemberClientId) && MemberClientId != registration.ClientId);
        Require(Protocol.Id(MemberAudience) && MemberAudience != registration.Audience);
        var keys = registration.Providers.Select(p => Convert.ToHexString(Convert.FromBase64String(p.SigningKey))).ToHashSet();
        bool RegisterHeaderKey(string? value)
        {
            // Base64 decoding tolerates wrapping, but the original text travels in an HTTP header.
            Span<byte> bytes = stackalloc byte[64];
            return !string.IsNullOrEmpty(value) && !value.Any(char.IsWhiteSpace) &&
                Convert.TryFromBase64String(value, bytes, out var length) && length >= 32 &&
                keys.Add(Convert.ToHexString(bytes[..length]));
        }
        Require(RetentionDays is null or >= 90 and <= 3650);
        Require(IntimateImageFollowUpHours is null or >= 1 and <= CaseDuties.MaxFollowUpHours);
        Require(!Public || DispatchUrl == null && DispatchKey == null && RetentionDays == null && !SoleReviewer);
        Require(!DispatchRecipients || DispatchUrl != null);
        Require(!SoleReviewer || Queues.SelectMany(q => q.Reviewers).Distinct().Count() == 1);
        if (Review is { } reviewer)
        {
            Require(!Public && Protocol.Id(reviewer.InstanceId) && registration.Private(reviewer.Origin) &&
                RegisterHeaderKey(reviewer.ReviewerKey));
        }
        if (Public && Ownership is { } owner)
        {
            Require(MemberClientId != null && Protocol.Id(owner.InstanceId) && registration.Private(owner.Origin) &&
                RegisterHeaderKey(owner.OwnerKey));
        }
        // Retention waits for successful delivery of every pending notice.
        if (RetentionDays != null || DispatchUrl != null || DispatchKey != null)
        {
            Require(Uri.TryCreate(DispatchUrl, UriKind.Absolute, out var uri) && registration.Private(uri.GetLeftPart(UriPartial.Authority)) &&
                uri.UserInfo.Length == 0 && uri.Query.Length == 0 && uri.Fragment.Length == 0 &&
                RegisterHeaderKey(DispatchKey));
        }
        var ids = new HashSet<string>();
        Require(!Public || HistoryOnly.Length == 0 || MemberClientId != null && HistoryOnly.All(id => Protocol.Id(id) && ids.Add(id)));
        foreach (var q in Queues)
        {
            Require(Protocol.Id(q.Id) && ids.Add(q.Id) && Protocol.Text(q.Name, 100));
            Require(!Public || q.Reviewers.Length == 0 && q.Custodians.Length == 0 && q.Specialists.Length == 0 && q.ServiceKey == null);
            Require(q.Processors.Length <= 12 && q.Processors.All(Protocol.Id) &&
                q.Processors.Distinct().Count() == q.Processors.Length && (!Public || q.Processors.Length == 0));
            Require(Public || q.Reviewers.Length > 0 && q.Reviewers.All(v => Protocol.Text(v, 255)) &&
                q.Custodians.Concat(q.Specialists).All(q.Reviewers.Contains));
            Require(!q.PollReceipts || q.Receipts.Length > 0);
            Require(q.Receipts.Length <= 13 && q.Receipts.Select(r => r.Processor).Distinct().Count() == q.Receipts.Length);
            foreach (var endpoint in q.Receipts)
                Require(!Public && q.Specialists.Length > 0 && RegisterHeaderKey(endpoint.Key) &&
                    (endpoint.Processor == "account-deletion" ? !q.Processors.Contains(endpoint.Processor) &&
                        Review?.InstanceId == q.Id && Review.Origin == endpoint.Origin :
                        q.Processors.Contains(endpoint.Processor)) && registration.Private(endpoint.Origin));
            if (q.ItemOrigin != null)
                Require(!Public && q.ServiceKey != null && q.ItemKinds.Length > 0 &&
                    q.ItemKinds.All(k => k is not ("profile" or "agent")) && registration.Private(q.ItemOrigin));
            if (q.ServiceKey != null)
            {
                Require(RegisterHeaderKey(q.ServiceKey) && q.ItemKinds.All(Protocol.Id));
                // An identity feed and a product feed use different identifiers and consumers.
                Require(q.ItemKinds.All(k => k is "profile" or "agent") ||
                    q.ItemKinds.All(k => k is not ("profile" or "agent")));
            }
        }
    }
}

public sealed record ReviewerOptions(string Origin, string InstanceId, string ReviewerKey = "");

public sealed record OwnershipOptions(string Origin, string InstanceId, string OwnerKey = "");

public sealed record ProcessorEndpoint(string Processor, string Origin, string Key = "");

public sealed class CaseQueue
{
    public string Id { get; init; } = "";
    public string Name { get; init; } = "";
    public string[] Reviewers { get; init; } = [];
    public bool PollReceipts { get; init; }
    public ProcessorEndpoint[] Receipts { get; init; } = [];
    public string[] Processors { get; init; } = [];
    public string[] Custodians { get; init; } = [];
    public string[] Specialists { get; init; } = [];
    public string? ItemOrigin { get; init; }
    public string? ServiceKey { get; init; }
    public string[] ItemKinds { get; init; } = [];
}
