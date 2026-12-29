using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Administration.Application;
using Administration.Domain;

namespace Administration.Infrastructure;

public sealed class ItemVerification(IHttpClientFactory clients)
{
    public sealed record Fact(string Kind, string ItemId, string Version, string Author);
    private static readonly JsonSerializerOptions Wire = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = false, AllowDuplicateProperties = false,
        UnmappedMemberHandling = System.Text.Json.Serialization.JsonUnmappedMemberHandling.Disallow,
        RespectNullableAnnotations = true, RespectRequiredConstructorParameters = true
    };

    public async Task<Fact> Verify(CaseQueue queue, string kind, string itemId, string reviewer, bool sole, CancellationToken ct)
    {
        if (queue.ItemOrigin == null || queue.ServiceKey == null || !queue.ItemKinds.Contains(kind) ||
            !Guid.TryParseExact(itemId, "D", out var id) || id == Guid.Empty || id.ToString() != itemId)
            throw Rejection.Invalid();
        using var client = clients.CreateClient("support-items");
        using var request = new HttpRequestMessage(HttpMethod.Post,
            $"{queue.ItemOrigin}/internal/support/v1/{queue.Id}/verify-item");
        request.Headers.Add("X-Instance-Key", queue.ServiceKey);
        // The product refuses a reviewer's own items, unless the installation has nobody else.
        request.Content = sole ? JsonContent.Create(new { kind, itemId, reviewer, sole })
            : JsonContent.Create(new { kind, itemId, reviewer });
        try
        {
            using var response = await client.SendAsync(request, ct);
            if (response.StatusCode == HttpStatusCode.NotFound) throw Rejection.Unavailable();
            if (response.StatusCode != HttpStatusCode.OK || response.Content.Headers.ContentType?.MediaType != "application/json")
                throw Rejection.Offline();
            var fact = await response.Content.ReadFromJsonAsync<Fact>(Wire, ct);
            if (fact == null || fact.Kind != kind || fact.ItemId != itemId || !Protocol.Text(fact.Version, 128) ||
                !Protocol.Text(fact.Author, 255) || fact.Author == reviewer && !sole || fact.Author == "workspace/")
                throw Rejection.BadResponse();
            return fact;
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException ||
            ex is OperationCanceledException && !ct.IsCancellationRequested) { throw Rejection.Offline(); }
    }
}
