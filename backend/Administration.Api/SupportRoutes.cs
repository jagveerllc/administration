using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Administration.Application;
using Administration.Domain;
using Administration.Infrastructure;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

internal static class SupportRoutes
{
    public static void MapSupport(this WebApplication host, SupportSettings settings, Registration registration)
    {
        if (!settings.Enabled) return;
        if (settings.Public)
        {
            var api = host.MapGroup("/api/support").RequireRateLimiting("intake");
            api.MapGet("/config", () => SiteConfiguration.Support(registration, settings));
            api.MapPost("/cases", (HttpContext http, Intake input, CaseDesk desk, CancellationToken ct) =>
                desk.Open(input, Applicant(http, settings).Subject, ct)).RequireRateLimiting("open");
            api.MapGet("/cases", (HttpContext http, string? cursor, CaseDesk desk, CancellationToken ct) =>
                desk.List(Applicant(http, settings), null, null, cursor, ct));
            api.MapGet("/cases/{id:guid}", (Guid id, HttpContext http, CaseDesk desk, CancellationToken ct) =>
                desk.Read(id, Applicant(http, settings), ct));
            api.MapPost("/cases/{id:guid}/messages", (Guid id, CaseAction body, HttpContext http, CaseDesk desk, CancellationToken ct) =>
                desk.Act(id, Applicant(http, settings), body, ct));
            return;
        }
        var deskApi = host.MapGroup("/api/cases").RequireAuthorization("operator").RequireRateLimiting("operator");
        deskApi.MapGet("", (ClaimsPrincipal principal, string? instance, string? status, string? cursor,
            CaseDesk desk, CancellationToken ct) => desk.List(Staff(principal), instance, status, cursor, ct));
        deskApi.MapGet("/{id:guid}", (Guid id, ClaimsPrincipal principal, CaseDesk desk, CancellationToken ct) =>
            desk.Read(id, Staff(principal), ct));
        deskApi.MapGet("/{id:guid}/copies", (Guid id, ClaimsPrincipal principal, CaseDesk desk, CancellationToken ct) =>
            desk.Copies(id, Staff(principal), ct));
        deskApi.MapPost("/{id:guid}/actions", (Guid id, CaseAction input, ClaimsPrincipal principal,
            CaseDesk desk, TimeProvider clock, CancellationToken ct) =>
        {
            registration.RequireRecent(principal.AuthenticatedAt(), clock.GetUtcNow());
            return desk.Act(id, Staff(principal), input, ct);
        });

        deskApi.MapGet("/health", async (ClaimsPrincipal principal, OperationsDb db, TimeProvider clock, CancellationToken ct) =>
        {
            var queues = settings.Queues.Where(q => q.Custodians.Contains(principal.FindFirstValue("sub"))).Select(q => q.Id).ToArray();
            if (queues.Length == 0) throw Rejection.Unavailable();
            var now = clock.GetUtcNow().UtcDateTime;
            return new
            {
                DispatchConfigured = settings.DispatchUrl != null,
                Pending = await db.Notices.CountAsync(n => queues.Contains(n.Instance) && n.DeliveredAt == null, ct),
                OldestPending = await db.Notices.Where(n => queues.Contains(n.Instance) && n.DeliveredAt == null)
                    .MinAsync(n => (DateTime?)n.CreatedAt, ct),
                Unacknowledged = await CaseMaintenance.Unacknowledged(db, queues).Select(n => n.CaseId).Distinct().CountAsync(ct),
                Overdue = await db.Cases.CountAsync(c => queues.Contains(c.Instance) && c.DueAt < now, ct),
                Feeds = await db.Heads.Where(h => queues.Contains(h.Instance)).OrderBy(h => h.Instance).Select(h => new
                {
                    h.Instance, h.Epoch, h.Position, h.Acknowledged,
                    // The oldest decision that the service hasn't taken over.
                    WaitingSince = db.Decisions.Where(d => d.Instance == h.Instance && d.Position > h.Acknowledged).Min(d => (DateTime?)d.At)
                }).ToArrayAsync(ct)
            };
        });

        var services = host.MapGroup("/internal/support/v1/{instance}").ExcludeFromDescription();
        services.MapPost("/bugs", async (string instance, HttpContext http, CaseDesk desk, CancellationToken ct) =>
        {
            Service(http, instance, settings);
            var input = await Body<BugRequest>(http, ct);
            if (!Protocol.Text(input.Reporter, 255) || !Protocol.Text(input.Version, 120)) throw Rejection.Invalid();
            var request = new Intake(instance, "bug", input.Version, input.Text, null, false, input.RequestId,
                Convert.ToHexStringLower(SHA256.HashData(input.RequestId.ToByteArray())));
            var ticket = await desk.Open(request, input.Reporter, ct, productBug: true, input.Copy);
            return new { ticket.Id };
        }).WithMetadata(new RequestSizeLimitAttribute(ReportedCopy.RequestBytes));
        services.MapPost("/reports", async (string instance, HttpContext http, CaseDesk desk, CancellationToken ct) =>
        {
            var queue = Service(http, instance, settings);
            return new { Id = await desk.Report(queue, await Body<ProductNotice>(http, ct), ct) };
        }).WithMetadata(new RequestSizeLimitAttribute(ReportedCopy.RequestBytes));
        services.MapGet("/decisions", async (string instance, HttpContext http, Guid? epoch, long after,
            OperationsDb db, CancellationToken ct) =>
        {
            Service(http, instance, settings);
            var head = await Head(db, instance, ct);
            if (after < 0 || after > head.Position || epoch != null && epoch != head.Epoch || after > 0 && epoch == null)
                throw new Rejection(409, "reset-feed", "Rebuild visibility from the beginning of this feed.");
            var events = await db.Decisions.AsNoTracking().Where(d => d.Instance == instance &&
                    d.Position > after && d.Position <= head.Position).OrderBy(d => d.Position).Take(100)
                // This feed enforces visibility. Replaying an old restore must never reopen
                // an item for which a later restriction exists, even on the next page.
                .Select(d => new
                {
                    d.Position, d.ItemId, d.Kind, d.Version,
                    Hidden = d.Hidden || db.Decisions.Any(next => next.Instance == d.Instance &&
                        next.Kind == d.Kind && next.ItemId == d.ItemId && next.Position > d.Position && next.Hidden),
                    d.At
                }).ToArrayAsync(ct);
            return new { head.Epoch, head.Position, Events = events };
        });
        services.MapPost("/acknowledge", async (string instance, HttpContext http, Acknowledgement body,
            OperationsDb db, CancellationToken ct) =>
        {
            Service(http, instance, settings);
            var head = await Head(db, instance, ct);
            if (body.Epoch != head.Epoch || body.Position < 0 || body.Position > head.Position) throw SupportCase.Stale();
            head.Acknowledged = Math.Max(head.Acknowledged, body.Position);
            try { await db.SaveChangesAsync(ct); }
            catch (DbUpdateConcurrencyException) { throw SupportCase.Stale(); }
            return new { head.Epoch, head.Acknowledged };
        });
    }

    private sealed record BugRequest(Guid RequestId, string Reporter, string Text, string Version, ReportedCopy? Copy = null);
    private sealed record Acknowledgement(Guid Epoch, long Position);

    // Read after the key is checked: with a copy of what was reported these are the largest bodies.
    private static async Task<T> Body<T>(HttpContext http, CancellationToken ct)
    {
        if (!http.Request.HasJsonContentType()) throw Rejection.Invalid();
        try { return await http.Request.ReadFromJsonAsync<T>(ct) ?? throw Rejection.Invalid(); }
        catch (System.Text.Json.JsonException) { throw Rejection.Invalid(); }
    }

    private static async Task<DecisionHead> Head(OperationsDb db, string instance, CancellationToken ct)
    {
        var existing = await db.Heads.SingleOrDefaultAsync(h => h.Instance == instance, ct);
        if (existing != null) return existing;
        var head = new DecisionHead { Instance = instance };
        db.Heads.Add(head);
        try { await db.SaveChangesAsync(ct); }
        catch (DbUpdateException error) when (error.InnerException is Npgsql.PostgresException { SqlState: "23505" })
        {
            db.ChangeTracker.Clear();
            return await db.Heads.SingleAsync(h => h.Instance == instance, ct);
        }
        return head;
    }

    private static CaseQueue Service(HttpContext http, string instance, SupportSettings settings)
    {
        var queue = settings.Queue(instance);
        var key = http.Request.Headers["X-Instance-Key"].ToString();
        if (queue.ServiceKey == null || http.Request.Headers.ContainsKey("Origin") ||
            http.Request.Headers.ContainsKey("Sec-Fetch-Site") || http.Request.Headers.ContainsKey("Authorization") ||
            !CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(queue.ServiceKey), Encoding.UTF8.GetBytes(key)))
            throw Rejection.Unavailable();
        return queue;
    }

    private static Viewer Staff(ClaimsPrincipal principal) => new(principal.FindFirstValue("sub"), null, true);

    private static Viewer Applicant(HttpContext http, SupportSettings settings)
    {
        if (http.Request.Headers.ContainsKey("Authorization"))
        {
            if (settings.MemberClientId == null || http.User.Identity?.IsAuthenticated != true ||
                http.User.FindFirstValue("azp") != settings.MemberClientId ||
                http.User.FindFirstValue("sub") is not { Length: > 0 and <= 255 } subject)
                throw new Rejection(401, "member-required", "Sign in again to access your cases.");
            return new(subject, null);
        }
        return new(null, http.Request.Headers["X-Case-Key"].FirstOrDefault());
    }
}

internal static class SignedIn
{
    // When the identity provider last checked who this is. Renewing a token doesn't change it.
    public static DateTimeOffset? AuthenticatedAt(this ClaimsPrincipal principal) =>
        long.TryParse(principal.FindFirstValue("auth_time"), out var time) && time is > 0 and <= 253402300799
            ? DateTimeOffset.FromUnixTimeSeconds(time) : null;
}
