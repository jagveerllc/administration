using System.Net.Http.Json;
using System.Text.Json;
using Administration.Application;
using Administration.Domain;

namespace Administration.Infrastructure;

// The public service may ask only whether the current member owns a named workspace.
// No durable roles, member lists, report identifiers or complaint information cross this boundary.
public sealed class TeamOwnership(SupportSettings settings, IHttpClientFactory clients)
{
    public async Task<bool> Owns(string subject, string workspaceId, CancellationToken ct)
    {
        if (settings.Ownership is not { } options || !Protocol.Text(workspaceId, 255)) return false;
        using var client = clients.CreateClient("support-ownership");
        using var request = new HttpRequestMessage(HttpMethod.Post,
            $"{options.Origin}/internal/support/v1/{options.InstanceId}/owns");
        request.Headers.Add("X-Instance-Key", options.OwnerKey);
        request.Content = JsonContent.Create(new { subject, workspaceId });
        try
        {
            using var response = await client.SendAsync(request, ct);
            if (response.StatusCode != System.Net.HttpStatusCode.OK ||
                response.Content.Headers.ContentType?.MediaType != "application/json") return false;
            var result = await response.Content.ReadFromJsonAsync<JsonElement>(ct);
            return result.ValueKind == JsonValueKind.Object && result.EnumerateObject().Count() == 1 &&
                result.TryGetProperty("owner", out var value) && value.ValueKind == JsonValueKind.True;
        }
        catch (Exception error) when (error is HttpRequestException or JsonException ||
            error is OperationCanceledException && !ct.IsCancellationRequested) { return false; }
    }
}
