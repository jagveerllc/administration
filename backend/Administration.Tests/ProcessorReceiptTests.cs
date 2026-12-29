using Administration.Application;
using Administration.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Administration.Domain;
using Microsoft.EntityFrameworkCore;

namespace Administration.Tests;

public sealed class ProcessorReceiptTests
{
    private sealed class Source(string instance) : HttpMessageHandler
    {
        public string[] Keys { get; set; } = [];
        public string Status { get; set; } = "pending";
        public bool BadFirstCharset { get; set; }
        public bool Swapped { get; set; }
        public bool Wrong { get; set; }
        public Func<Task>? DuringRead { get; set; }
        public int Calls { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++;
            if (DuringRead != null) await DuringRead();
            var identity = request.RequestUri!.Host == "accounts.example.test";
            var name = identity ? "account-deletion" : "mail";
            Assert.Equal($"/internal/privacy/v1/{instance}/{name}/status", request.RequestUri.AbsolutePath);
            Assert.Equal(Keys[identity ? 1 : 0], Assert.Single(request.Headers.GetValues("X-Processor-Key")));
            var body = await request.Content!.ReadFromJsonAsync<JsonElement>(ct);
            Assert.Equal(identity ? 4 : 2, body.EnumerateObject().Count());
            if (identity) Assert.Equal("member", body.GetProperty("subject").GetString());
            Assert.Equal(2, body.GetProperty("verificationRevision").GetInt32());
            var reply = new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new
                {
                    instance, processor = Swapped ? "account-deletion" : name,
                    caseId = body.GetProperty("caseId").GetGuid(), verificationRevision = Wrong ? 1 : 2,
                    status = Status, receipt = Status == "fulfilled" ? new string('a', 64) : null
                })
            };
            if (BadFirstCharset && Calls == 1)
            {
                // A real remote body is already serialized when a malformed header arrives.
                using var content = reply.Content;
                reply.Content = new ByteArrayContent(await content.ReadAsByteArrayAsync(ct));
                reply.Content.Headers.ContentType = new("application/json") { CharSet = "unknown" };
            }
            return reply;
        }
    }

    [Fact]
    public void Deletion_status_uses_only_the_registered_identity_service()
    {
        var key = Convert.ToBase64String(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));
        var independent = Convert.ToBase64String(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));
        SupportSettings Policy(string origin, string instance) => new()
        {
            Enabled = true, FallbackEmail = "team@example.test",
            Review = new("https://accounts.example.test", "north", independent),
            Queues = [new()
            {
                Id = instance, Name = "Support", Reviewers = ["staff"], Specialists = ["staff"],
                Receipts = [new("account-deletion", origin, key)]
            }]
        };
        Policy("https://accounts.example.test", "north").Validate(new());
        Assert.Throws<InvalidOperationException>(() => Policy("https://other.example.test", "north").Validate(new()));
        Assert.Throws<InvalidOperationException>(() => Policy("https://accounts.example.test", "south").Validate(new()));
    }

    [Fact]
    public async Task A_malformed_first_response_cannot_prevent_reconciliation_of_later_pages()
    {
        var queue = "batch-" + Guid.NewGuid().ToString("N");
        using var source = new Source(queue) { BadFirstCharset = true, Status = "fulfilled" };
        await using var app = new ConsoleFactory { Queue = queue, UseCases = true, Receipts = source, PollReceipts = true };
        source.Keys = app.ReceiptKeys;
        using var client = app.Connect(null);
        await using var db = app.Database();
        var route = app.Services.GetRequiredService<SupportSettings>().Queue(queue);
        for (int i = 0; i < 26; i++)
        {
            var ticket = new SupportCase
            {
                Instance = queue, Kind = "privacy", Reference = "", ReceivedAt = DateTime.UtcNow,
                Verified = true, Revision = 2
            };
            ticket.Route(["privacy"], ticket.ReceivedAt);
            ticket.History.Add(new CaseEntry
            {
                CaseId = ticket.Id, Revision = 2, RequestId = Guid.NewGuid(), Fingerprint = "test",
                Staff = true, Subject = "reviewer", Action = "verify/" + ProcessorReceipts.Token(route, "mail"),
                Audience = "internal", Message = "Verified", At = ticket.ReceivedAt
            });
            db.Add(ticket);
        }
        await db.SaveChangesAsync();
        await app.Services.GetRequiredService<ReceiptReconciliation>().Run(default);
        Assert.Equal(26, source.Calls);
        Assert.Single(await db.Notices.Where(n => n.Instance == queue && n.Topic == "urgent").ToArrayAsync());
        Assert.Equal(25, await db.Entries.CountAsync(e => e.Action == "confirm/mail" &&
            db.Cases.Any(c => c.Id == e.CaseId && c.Instance == queue)));
    }

    [Fact]
    public void Source_pins_allow_key_rotation_but_require_the_same_origin()
    {
        CaseQueue Route(string host, string secret) => new()
        {
            Id = "north", Receipts = [new("mail", "https://" + host, secret)]
        };
        var token = ProcessorReceipts.Token(Route("a.example.test", "first"), "mail");
        Assert.Equal(token, ProcessorReceipts.Token(Route("a.example.test", "rotated"), "mail"));
        Assert.NotEqual(token, ProcessorReceipts.Token(Route("b.example.test", "first"), "mail"));
        Assert.NotEqual(token, ProcessorReceipts.Token(new CaseQueue { Id = "north" }, "mail"));
    }

    [Theory]
    [InlineData(null, false, "reviewer")]
    [InlineData("member", true, "reviewer")]
    [InlineData("member", false, "reader")]
    [InlineData("reviewer", false, "reviewer")]
    public async Task No_erasure_check_for_guests_representatives_unassigned_reviewers_or_self_review(
        string? applicant, bool representative, string subject)
    {
        var queue = "scope-" + Guid.NewGuid().ToString("N");
        using var source = new Source(queue);
        await using var app = new ConsoleFactory { Queue = queue, UseCases = true, Receipts = source };
        using var staff = app.Connect(subject);
        var c = new SupportCase
        {
            Instance = queue, Kind = "privacy", Reference = "", Applicant = applicant,
            Representative = representative, ReceivedAt = DateTime.UtcNow
        };
        c.Route(["privacy"], c.ReceivedAt);
        await using var db = app.Database();
        db.Add(c);
        await db.SaveChangesAsync();
        var result = await staff.PostAsJsonAsync($"/api/cases/{c.Id}/actions",
            new CaseAction(Guid.NewGuid(), 1, "verify-erasure", "Evidence"));
        Assert.Equal(HttpStatusCode.NotFound, result.StatusCode);
        Assert.False(await db.Cases.AnyAsync(x => x.Id == c.Id && x.Verified));
        Assert.Equal(0, source.Calls);
    }

    [Fact]
    public async Task A_hold_during_the_first_read_prevents_the_next_disclosure()
    {
        var queue = "hold-" + Guid.NewGuid().ToString("N");
        using var source = new Source(queue) { Status = "fulfilled" };
        await using var app = new ConsoleFactory { Queue = queue, UseCases = true, Receipts = source, PollReceipts = true };
        source.Keys = app.ReceiptKeys;
        using var staff = app.Connect("reviewer");
        var c = new SupportCase { Instance = queue, Kind = "privacy", Reference = "", Applicant = "member", ReceivedAt = DateTime.UtcNow };
        c.Route(["privacy"], c.ReceivedAt);
        await using var db = app.Database();
        db.Add(c);
        await db.SaveChangesAsync();
        var path = $"/api/cases/{c.Id}/actions";
        async Task Send(int revision, string action) => (await staff.PostAsJsonAsync(path,
            new CaseAction(Guid.NewGuid(), revision, action, "Evidence"))).EnsureSuccessStatusCode();
        await Send(1, "verify-erasure");
        source.DuringRead = () => Send(2, "hold");
        await app.Services.GetRequiredService<ReceiptReconciliation>().Run(default);
        Assert.Equal(1, source.Calls);
        Assert.True(await db.Cases.AnyAsync(x => x.Id == c.Id && x.Held));
        Assert.False(await db.Entries.AnyAsync(x => x.CaseId == c.Id && x.Action.StartsWith("confirm/")));
    }

    [Fact]
    public async Task Polling_respects_holds_and_records_one_alert_then_one_receipt_without_resolving_the_case()
    {
        var queue = "poll-" + Guid.NewGuid().ToString("N");
        using var source = new Source(queue) { Status = "failed" };
        await using var app = new ConsoleFactory { Queue = queue, UseCases = true, Receipts = source, PollReceipts = true };
        source.Keys = app.ReceiptKeys;
        using var staff = app.Connect("reviewer");
        var c = new SupportCase { Instance = queue, Kind = "privacy", Reference = "", ReceivedAt = DateTime.UtcNow };
        c.Route(["privacy"], c.ReceivedAt);
        await using var db = app.Database();
        db.Add(c);
        await db.SaveChangesAsync();
        var path = $"/api/cases/{c.Id}/actions";
        async Task Send(int revision, string action) => (await staff.PostAsJsonAsync(path,
            new CaseAction(Guid.NewGuid(), revision, action, "Approved action"))).EnsureSuccessStatusCode();
        await Send(1, "verify");
        await Send(2, "hold");
        var poll = app.Services.GetRequiredService<ReceiptReconciliation>();
        await poll.Run(default);
        Assert.Equal(0, source.Calls);
        await Send(3, "release");
        await poll.Run(default);
        await poll.Run(default);
        Assert.Equal(1, await db.Notices.CountAsync(n => n.CaseId == c.Id && n.Topic == "urgent"));
        source.Status = "fulfilled";
        await poll.Run(default);
        await poll.Run(default);
        Assert.Equal(3, source.Calls);
        var latest = await db.Cases.AsNoTracking().Include(x => x.History).SingleAsync(x => x.Id == c.Id);
        Assert.Contains("resolve", latest.Allowed("reviewer", true, true, DateTime.UtcNow));
        Assert.Single(latest.History, e => e.Action == "confirm/mail");
        Assert.Empty(latest.View(null, false, false, DateTime.UtcNow).Messages);
    }

    [Fact]
    public async Task Required_receipts_remain_private_and_must_match_the_original_verification()
    {
        var queue = "proof-" + Guid.NewGuid().ToString("N");
        using var source = new Source(queue);
        await using var app = new ConsoleFactory { Queue = queue, UseCases = true, Receipts = source };
        source.Keys = app.ReceiptKeys;
        using var staff = app.Connect("reviewer");
        var c = new SupportCase { Instance = queue, Kind = "privacy", Reference = "", Applicant = "member", ReceivedAt = DateTime.UtcNow };
        c.Route(["privacy"], c.ReceivedAt);
        await using var db = app.Database();
        db.Add(c);
        await db.SaveChangesAsync();
        var path = $"/api/cases/{c.Id}/actions";
        var revision = 1;
        Task<HttpResponseMessage> Send(string action) =>
            staff.PostAsJsonAsync(path, new CaseAction(Guid.NewGuid(), revision, action, "Case evidence"));
        async Task<CaseView> Act(string action)
        {
            var reply = await Send(action);
            reply.EnsureSuccessStatusCode();
            var view = (await reply.Content.ReadFromJsonAsync<CaseView>())!;
            revision = view.Revision;
            return view;
        }
        var verified = await Act("verify-erasure");
        Assert.Contains("check/mail", verified.Actions);
        Assert.DoesNotContain("confirm/mail", verified.Actions);
        Assert.Equal(HttpStatusCode.Forbidden, (await Send("confirm/mail")).StatusCode);
        Assert.DoesNotContain("check/mail", (await Act("hold")).Actions);
        Assert.Equal(HttpStatusCode.NotFound, (await Send("check/mail")).StatusCode);
        Assert.Equal(0, source.Calls);
        await Act("release");
        Assert.DoesNotContain("dismiss", (await Act("check/mail")).Actions);
        source.Status = "failed";
        Assert.Equal("urgent", (await Act("check/mail")).Priority);
        source.Wrong = true;
        source.Status = "fulfilled";
        Assert.Equal(HttpStatusCode.BadGateway, (await Send("check/mail")).StatusCode);
        source.Wrong = false;
        source.Swapped = true;
        Assert.Equal(HttpStatusCode.BadGateway, (await Send("check/mail")).StatusCode);
        source.Swapped = false;
        var mail = await Act("check/mail");
        Assert.Contains(new string('a', 64), mail.Messages.Last().Message);
        Assert.DoesNotContain("resolve", mail.Actions);
        Assert.Contains("resolve", (await Act("check/account-deletion")).Actions);
        Assert.Equal("closed", (await Act("resolve")).Status);
        db.ChangeTracker.Clear();
        var saved = await db.Cases.Include(x => x.History).SingleAsync(x => x.Id == c.Id);
        Assert.Single(saved.View("member", false, false, DateTime.UtcNow).Messages);
    }
}
