using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Administration.Application;
using Administration.Domain;

namespace Administration.Infrastructure;

// These calls only observe external work. They cannot issue deletion, data delivery or hold commands.
public sealed class ProcessorReceipts(IHttpClientFactory clients)
{
    public const string Account = "account-deletion";
    public sealed record Result(Guid CaseId, int VerificationRevision, string Status, string? Receipt);
    private static readonly JsonSerializerOptions Wire = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = false, AllowDuplicateProperties = false,
        UnmappedMemberHandling = System.Text.Json.Serialization.JsonUnmappedMemberHandling.Disallow,
        RespectNullableAnnotations = true, RespectRequiredConstructorParameters = true
    };

    public static bool CanVerifyErasure(SupportCase c, CaseQueue queue) =>
        c.Applicant != null && !c.Representative && !c.Held && queue.Receipts.Any(r => r.Processor == Account);

    // Pin the route at verification. A key rotation is fine, changing the source of evidence is not.
    public static string Token(CaseQueue queue, string id)
    {
        var endpoint = queue.Receipts.SingleOrDefault(r => r.Processor == id);
        if (endpoint == null) return id;
        var route = $"{endpoint.Origin}/internal/privacy/v1/{queue.Id}/{id}/status";
        return id + ":" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(route)));
    }

    public async Task<Result> Read(CaseQueue queue, SupportCase c, string id, CancellationToken ct)
    {
        var verified = c.History.Single(e => e.Staff && e.Action.StartsWith("verify/", StringComparison.Ordinal));
        var endpoint = queue.Receipts.SingleOrDefault(r => r.Processor == id);
        if (endpoint == null || !verified.Action.Split('/').Skip(1).Contains(Token(queue, id)) ||
            c.Held || id == Account && !CanVerifyErasure(c, queue)) throw Rejection.Unavailable();
        var verificationRevision = verified.Revision;
        using var request = new HttpRequestMessage(HttpMethod.Post,
            $"{endpoint.Origin}/internal/privacy/v1/{queue.Id}/{id}/status");
        request.Headers.Add("X-Processor-Key", endpoint.Key);
        request.Content = id == Account
            ? JsonContent.Create(new { caseId = c.Id, verificationRevision, subject = c.Applicant, c.ReceivedAt })
            : JsonContent.Create(new { caseId = c.Id, verificationRevision });
        using var client = clients.CreateClient("support-receipts");
        try
        {
            using var reply = await client.SendAsync(request, ct);
            if (reply.StatusCode != HttpStatusCode.OK || reply.Content.Headers.ContentType?.MediaType != "application/json")
                throw Rejection.Offline();
            var result = await reply.Content.ReadFromJsonAsync<Result>(Wire, ct);
            if (result == null || result.CaseId != c.Id || result.VerificationRevision != verificationRevision ||
                result.Status is not ("fulfilled" or "pending" or "failed") ||
                (result.Status == "fulfilled" ? result.Receipt is not { Length: >= 1 and <= 96 } ||
                    result.Receipt.Any(ch => !char.IsAsciiLetterOrDigit(ch) && ch is not ('-' or '_'))
                    : result.Receipt != null)) throw Rejection.BadResponse();
            return result;
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException ||
            ex is OperationCanceledException && !ct.IsCancellationRequested) { throw Rejection.Offline(); }
    }
}
