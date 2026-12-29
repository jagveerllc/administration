using System.Net.Http.Json;
using System.Text.Json;
using Administration.Application;
using Administration.Domain;

namespace Administration.Infrastructure;

// Independent credentials for public member ownership and private staff conflicts.
// No durable roles, member lists, report identifiers or complaint information cross this boundary.
public sealed class TeamOwnership(SupportSettings settings, IHttpClientFactory clients)
{
    public Task<bool> Owns(string subject, string workspaceId, CancellationToken ct) =>
        settings.Ownership is { } owner
            ? Check(owner.Origin, owner.InstanceId, owner.OwnerKey, "owns", "owner", subject, workspaceId, ct)
            : Task.FromResult(false);

    // Discovery is scoped to the authenticated member. No cached grants. Individual reads,
    // exports and appeals recheck the latest owner even when a case was just listed.
    public async Task<string[]> Owned(string subject, CancellationToken ct)
    {
        if (settings.Ownership is not { } options) return [];
        using var client = clients.CreateClient("support-ownership");
        string? after = null;
        var result = new HashSet<string>(StringComparer.Ordinal);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(5));
        try
        {
            do
            {
                using var request = new HttpRequestMessage(HttpMethod.Post,
                    $"{options.Origin}/internal/support/v1/{options.InstanceId}/owned");
                request.Headers.Add("X-Instance-Key", options.OwnerKey);
                request.Content = JsonContent.Create(new { subject, workspaceId = after });
                using var response = await client.SendAsync(request, deadline.Token);
                if (response.StatusCode != System.Net.HttpStatusCode.OK ||
                    response.Content.Headers.ContentType?.MediaType != "application/json") return [];
                var page = await response.Content.ReadFromJsonAsync<JsonElement>(deadline.Token);
                if (page.ValueKind != JsonValueKind.Object || page.EnumerateObject().Count() != 2 ||
                    !page.TryGetProperty("ids", out var ids) || ids.ValueKind != JsonValueKind.Array ||
                    ids.GetArrayLength() > 100 || !page.TryGetProperty("more", out var more) ||
                    more.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return [];
                foreach (var id in ids.EnumerateArray())
                {
                    if (id.ValueKind != JsonValueKind.String || id.GetString() is not { Length: > 0 and <= 64 } key ||
                        !key.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_') || !result.Add("workspace/" + key)) return [];
                    after = key;
                }
                if (!more.GetBoolean()) return result.ToArray();
                if (ids.GetArrayLength() != 100) return [];
            } while (result.Count < 10000);
        }
        catch (Exception error) when (error is HttpRequestException or JsonException ||
            error is OperationCanceledException && !ct.IsCancellationRequested) { return []; }
        return [];
    }

    public Task<bool> Independent(string subject, string workspaceId, CancellationToken ct) =>
        settings.Review is { } review
            ? Check(review.Origin, review.InstanceId, review.ReviewerKey, "independent", "independent", subject, workspaceId, ct)
            : Task.FromResult(false);

    private async Task<bool> Check(string origin, string instance, string key, string route, string fact,
        string subject, string workspaceId, CancellationToken ct)
    {
        if (!Protocol.Text(workspaceId, 255)) return false;
        using var client = clients.CreateClient("support-ownership");
        using var request = new HttpRequestMessage(HttpMethod.Post,
            $"{origin}/internal/support/v1/{instance}/{route}");
        request.Headers.Add("X-Instance-Key", key);
        request.Content = JsonContent.Create(new { subject, workspaceId });
        try
        {
            using var response = await client.SendAsync(request, ct);
            if (response.StatusCode != System.Net.HttpStatusCode.OK ||
                response.Content.Headers.ContentType?.MediaType != "application/json") return false;
            var result = await response.Content.ReadFromJsonAsync<JsonElement>(ct);
            return result.ValueKind == JsonValueKind.Object && result.EnumerateObject().Count() == 1 &&
                result.TryGetProperty(fact, out var value) && value.ValueKind == JsonValueKind.True;
        }
        catch (Exception error) when (error is HttpRequestException or JsonException ||
            error is OperationCanceledException && !ct.IsCancellationRequested) { return false; }
    }
}
