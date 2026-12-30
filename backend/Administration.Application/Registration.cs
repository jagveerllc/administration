using Administration.Domain;

namespace Administration.Application;

public sealed class Registration
{
    public string Authority { get; init; } = "";
    public string ClientId { get; init; } = "administrator";
    public string Audience { get; init; } = "administration-api";
    public string RequiredAcr { get; init; } = "2";
    public string SourceUrl { get; init; } = "";
    public string? SupportUrl { get; init; }
    // For services in one cluster, whose network policy admits only each other. Never for a browser's or the issuer's address.
    public bool AllowPrivateHttp { get; init; }
    // How long after signing in an operator may change something. Then the password and the code are asked for once more.
    public int RecentSignInMinutes { get; init; } = 15;
    public Provider[] Providers { get; init; } = [];

    public void RequireRecent(DateTimeOffset? signedIn, DateTimeOffset now)
    {
        if (signedIn is not { } at || at > now.AddSeconds(15) || now - at > TimeSpan.FromMinutes(RecentSignInMinutes))
            throw new Rejection(403, "recent-sign-in-required", "Sign in again before making this change.");
    }

    // A service that this one calls: its origin alone, over HTTPS unless the installation allows its own network.
    public bool Private(string? origin) => Uri.TryCreate(origin, UriKind.Absolute, out var uri) && uri.UserInfo.Length == 0 &&
        (uri.Scheme == "https" || AllowPrivateHttp && uri.Scheme == "http") && origin == uri.GetLeftPart(UriPartial.Authority);

    public Registration ForMembers() => new()
    {
        Authority = Authority, ClientId = ClientId, Audience = Audience, RequiredAcr = RequiredAcr, SourceUrl = SourceUrl,
        AllowPrivateHttp = AllowPrivateHttp
    };

    public void Validate(bool development)
    {
        static void Check(bool ok, string field)
        {
            if (!ok) throw new InvalidOperationException($"Invalid Administration setting: {field}.");
        }
        bool Trusted(string? value, bool isOrigin = false) => Uri.TryCreate(value, UriKind.Absolute, out var uri) &&
            uri.UserInfo.Length == 0 && uri.Query.Length == 0 && uri.Fragment.Length == 0 &&
            (uri.Scheme == "https" || (development && uri.IsLoopback && uri.Scheme == "http")) &&
            (!isOrigin || value == uri.GetLeftPart(UriPartial.Authority));

        Check(Trusted(Authority), "Authority");
        Check(Protocol.Id(ClientId) && Protocol.Id(Audience) && ClientId != Audience, "ClientId / Audience");
        Check(Protocol.Text(RequiredAcr, 64) && RequiredAcr is not ("0" or "1"), "RequiredAcr");
        Check(Trusted(SourceUrl), "SourceUrl");
        Check(RecentSignInMinutes is >= 5 and <= 1440, "RecentSignInMinutes (5 to 1440)");
        Check(SupportUrl == null || Trusted(SupportUrl), "SupportUrl");
        var ids = new HashSet<string>();
        var keys = new HashSet<string>();
        var origins = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in Providers)
        {
            Check(Protocol.Id(p.Id) && ids.Add(p.Id) && Protocol.Text(p.Name, 100), "provider Id / Name");
            Check((Trusted(p.Origin, true) || Private(p.Origin)) && origins.Add(p.Origin), $"{p.Id} Origin");
            var key = new byte[64];
            Check(Convert.TryFromBase64String(p.SigningKey, key, out var length) && length >= 32 &&
                keys.Add(Convert.ToBase64String(key, 0, length)), $"{p.Id} SigningKey (unique, 32 to 64 bytes in Base64)");
            Check(p.ManifestSha256.Length == 64 && p.ManifestSha256.All(char.IsAsciiHexDigit), $"{p.Id} ManifestSha256");
            var subjects = new HashSet<string>();
            foreach (var grant in p.Grants)
            {
                Check(Protocol.Text(grant.Subject, 255) && subjects.Add(grant.Subject), $"{p.Id} grant Subject");
                var rights = grant.Permissions.ToHashSet(StringComparer.Ordinal);
                Check(rights.Count > 0 && rights.Count == grant.Permissions.Length &&
                    rights.All(right => right.Split('.') is [var resource, var operation] &&
                        Protocol.Id(resource) && Protocol.Id(operation) && rights.Contains(resource + ".read")),
                    $"{p.Id} Permissions");
            }
        }
    }
}

public sealed class Provider
{
    public string Id { get; init; } = "";
    public string Name { get; init; } = "";
    public string Origin { get; init; } = "";
    public string SigningKey { get; init; } = "";
    public string ManifestSha256 { get; init; } = "";
    public Grant[] Grants { get; init; } = [];
    public Grant? Access(string subject) => Grants.SingleOrDefault(g => g.Subject == subject);
}

public sealed class Grant
{
    public string Subject { get; init; } = "";
    public string[] Permissions { get; init; } = [];
    public bool Allows(string resource, string operation) => Permissions.Contains(resource + "." + operation);
    public Resource Filter(Resource r) => r with { Actions = r.Actions.Where(a => Allows(r.Id, a.Id)).ToArray() };
}
