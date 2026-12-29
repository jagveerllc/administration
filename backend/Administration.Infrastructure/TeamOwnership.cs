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
