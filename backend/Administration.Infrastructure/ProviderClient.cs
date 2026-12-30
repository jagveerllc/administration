using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using static Administration.Infrastructure.ManifestReader;
using Administration.Application;
using Administration.Domain;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Administration.Infrastructure;

public sealed class ProviderClient(IHttpClientFactory factory, TimeProvider clock) : IProviderClient
{
    public const string ClientName = "registered-providers";
    private const string Root = "/internal/administration/v1/";
    public async Task<Manifest> Discover(Provider provider, string subject, CancellationToken ct)
    {
        var bytes = await Send(provider, subject, "manifest", "manifest", null, ct);
        if (!Digest(bytes).Equals(provider.ManifestSha256, StringComparison.OrdinalIgnoreCase))
            throw new Rejection(503, "manifest-changed", "This service was updated, and this console doesn’t know its new version yet. Nothing is wrong with the service. " +
                "Its pages open here again as soon as the installation has registered the new version.");
        return Read(bytes, provider.Id);
    }

    public async Task<ItemPage> List(Provider provider, string subject, string resource, string? q, string? view, string? cursor,
        CancellationToken ct)
    {
        var query = "?q=" + Uri.EscapeDataString(q ?? string.Empty) +
            (view == null ? "" : "&view=" + view) +
            (cursor == null ? "" : "&cursor=" + Uri.EscapeDataString(cursor));
        return Decode<ItemPage>(await Send(provider, subject, resource + ".read", "resources/" + resource + query, null, ct));
    }

    public async Task<Receipt> Change(Provider provider, string subject, string resource, string action, Change change, CancellationToken ct)
    {
        var receipt = Decode<Receipt>(await Send(provider, subject, resource + "." + action,
            "resources/" + resource + "/actions/" + action, change, ct));
        if (receipt.RequestId != change.RequestId || receipt.Status != "applied" ||
            !Protocol.Token(receipt.Revision) || !Protocol.Text(receipt.Message, 500))
            throw Rejection.BadResponse();
        return receipt;
    }

    private static T Decode<T>(byte[] bytes) where T : class
    {
        try { return JsonSerializer.Deserialize<T>(bytes, Wire) ?? throw Rejection.BadResponse(); }
        catch (JsonException) { throw Rejection.BadResponse(); }
    }

    private async Task<byte[]> Send(Provider provider, string subject, string capability, string suffix,
        Change? change, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(change == null ? HttpMethod.Get : HttpMethod.Post, provider.Origin + Root + suffix);
        var claims = new Dictionary<string, object>
        {
            ["azp"] = "administration", ["sub"] = subject, ["instance"] = provider.Id,
            ["capability"] = capability, ["jti"] = Guid.NewGuid().ToString("D")
        };
        if (capability != "manifest")
        {
            var pin = provider.ManifestSha256.ToLowerInvariant();
            claims["manifest_sha256"] = pin;
            // The routed capability alone cannot express prerequisites such as also holding
            // the proposed operation during an approval. Never send other operators' identities.
            var prefix = capability[..(capability.IndexOf('.') + 1)];
            var grants = provider.Grants.Select(g => new
                {
                    g.Subject, Actions = g.Permissions.Where(p => p.StartsWith(prefix, StringComparison.Ordinal))
                        .Select(p => p[prefix.Length..]).Order(StringComparer.Ordinal).ToArray()
                })
                .Where(g => g.Actions.Length > 0).OrderBy(g => g.Subject, StringComparer.Ordinal).ToArray();
            var actor = grants.SingleOrDefault(g => g.Subject == subject) ?? throw Rejection.Unavailable();
            claims["resource_permissions"] = string.Join(' ', actor.Actions);
            claims["resource_grants_sha256"] = Digest(JsonSerializer.SerializeToUtf8Bytes(new { pin, prefix, grants }));
        }
        if (change != null)
        {
            var payload = JsonSerializer.SerializeToUtf8Bytes(change, Wire);
            claims["request_id"] = change.RequestId.ToString("D");
            claims["body_sha256"] = Convert.ToHexStringLower(SHA256.HashData(payload));
            request.Content = new ByteArrayContent(payload);
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
        }
        var now = clock.GetUtcNow().UtcDateTime;
        var token = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Issuer = "administration", Audience = "administration:" + provider.Id,
            IssuedAt = now, NotBefore = now, Expires = now.AddSeconds(45), Claims = claims,
            SigningCredentials = new SigningCredentials(new SymmetricSecurityKey(Convert.FromBase64String(provider.SigningKey)),
                SecurityAlgorithms.HmacSha256)
        });
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var client = factory.CreateClient(ClientName);
        try
        {
            using var response = await client.SendAsync(request, ct);
            if (response.StatusCode != HttpStatusCode.OK)
                throw response.StatusCode switch
                {
                    HttpStatusCode.BadRequest => Rejection.Invalid(),
                    HttpStatusCode.Forbidden => new Rejection(403, "provider-denied", "The service denied this operation."),
                    HttpStatusCode.NotFound => Rejection.Unavailable(),
                    HttpStatusCode.Conflict => new Rejection(409, "item-changed", "Refresh the list and review the change again."),
                    _ => Rejection.Offline()
                };
            if (response.Content.Headers.ContentType?.MediaType != "application/json")
                throw Rejection.BadResponse();
            return await response.Content.ReadAsByteArrayAsync(ct);
        }
        catch (HttpRequestException) { throw Rejection.Offline(); }
        catch (OperationCanceledException) { throw Rejection.Offline(); }
    }
}
