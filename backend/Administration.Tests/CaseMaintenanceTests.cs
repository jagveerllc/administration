using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using System.Net;
using Administration.Application;
using Administration.Domain;
using Administration.Infrastructure;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Administration.Tests;

public sealed class CaseMaintenanceTests
{
    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class TestDb(SqliteConnection connection) : IDbContextFactory<OperationsDb>
    {
        public OperationsDb CreateDbContext() =>
            new(new DbContextOptionsBuilder<OperationsDb>().UseSqlite(connection).Options);
    }

    private sealed class Sink : HttpMessageHandler, IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(this, false);
        public bool Available { get; set; }
        public List<string> Requests { get; } = [];
        public List<string> Bodies { get; } = [];
        public Func<string, Task>? DuringSend { get; set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Assert.Equal("https://relay.example.org/dispatch", request.RequestUri?.AbsoluteUri);
            Bodies.Add(await request.Content!.ReadAsStringAsync(ct));
            Assert.DoesNotContain("confidential", Bodies[^1]);
            Requests.Add(Assert.Single(request.Headers.GetValues("Idempotency-Key")));
            if (DuringSend != null) await DuringSend(Requests[^1]);
            return new(Available ? HttpStatusCode.NoContent : HttpStatusCode.ServiceUnavailable);
        }
    }

    // Exercise both sides of an appeal against the same isolated database and clock.
    private sealed class AppealCase(ConsoleFactory app, Clock clock, Sink sink, bool recipients = false)
    {
        private readonly IDbContextFactory<OperationsDb> _factory = app.Services.GetRequiredService<IDbContextFactory<OperationsDb>>();
        private readonly SupportSettings _settings = new()
        {
            Queues = [new() { Id = "appeal-" + Guid.NewGuid().ToString("N"), ItemKinds = ["notice"], Reviewers = ["staff", "deputy"],
                Specialists = ["staff", "deputy"], Custodians = ["staff"] }],
            DispatchUrl = "https://relay.example.org/dispatch", DispatchKey = "for-tests", RetentionDays = 90,
            DispatchRecipients = recipients
        };
        public string Queue => _settings.Queues[0].Id;
        private CaseDesk Desk(OperationsDb db) =>
            new(db, _settings, clock, new Journal(_factory, clock), new TeamOwnership(_settings, sink), NullLogger<CaseDesk>.Instance);
        public Guid Id { get; private set; }
        public async Task Report()
        {
            await using var db = _factory.CreateDbContext();
            Id = await Desk(db).Report(_settings.Queue(Queue), new ProductNotice(Guid.NewGuid(), "claimant", "copyright",
                "confidential", "notice", "42", "v1", "author", true, null), default);
        }
        public async Task<CaseView> Act(string subject, string action, DateTimeOffset? deadline = null)
        {
            await using var db = _factory.CreateDbContext();
            var revision = await db.Cases.Where(c => c.Id == Id).Select(c => c.Revision).SingleAsync();
            return await Desk(db).Act(Id, new(subject, null, subject != "author"),
                new CaseAction(Guid.NewGuid(), revision, action, "Reviewed") { Deadline = deadline }, default);
        }
        public Task Process() => new CaseMaintenance(_factory, clock, _settings, sink).Process(default);
    }

    [Fact]
    public async Task Appeal_does_not_reopen_old_triage_alerts_but_keeps_live_duties_and_new_alerts()
    {
        await using var app = new ConsoleFactory();
        using var host = app.Connect();
        await using var db = app.Database();
        using var sink = new Sink { Available = true };
        var clock = new Clock();
        var ticket = new AppealCase(app, clock, sink);
        var unclaimed = CaseMaintenance.Unacknowledged(db, [ticket.Queue]);
        await ticket.Report();
        await ticket.Act("staff", "escalate");
        await ticket.Process();
        Assert.Equal(2, await unclaimed.CountAsync()); // Urgent and overdue copyright triage.
        await ticket.Act("staff", "deadline/notice", clock.Now);
        await ticket.Process();
        var duty = await unclaimed.SingleAsync(n => n.Topic == "overdue-duty-notice");
        await ticket.Act("staff", "restrict");
        Assert.Equal(duty.Id, (await unclaimed.SingleAsync()).Id);

        clock.Now = clock.Now.AddMinutes(6);
        await ticket.Act("author", "appeal");
        await ticket.Process();
        Assert.Equal(duty.Id, (await unclaimed.SingleAsync()).Id);
        var deputy = await db.Notices.SingleAsync(n => n.CaseId == ticket.Id && n.Topic == "deputy");
        Assert.Equal(duty.Revision, deputy.Revision);
        await ticket.Act("deputy", "complete/notice");
        await ticket.Act("deputy", "escalate");
        await ticket.Process();
        Assert.Equal(["overdue-appeal", "urgent"], await unclaimed.OrderBy(n => n.Topic).Select(n => n.Topic).ToArrayAsync());
        await ticket.Act("deputy", "assign");
        Assert.False(await unclaimed.AnyAsync());
    }

    [Fact]
    public async Task An_upheld_restriction_remains_reviewable_until_lifted_and_all_notices_settle()
    {
        await using var app = new ConsoleFactory();
        using var host = app.Connect();
        await using var db = app.Database();
        using var sink = new Sink { Available = true };
        var clock = new Clock();
        var ticket = new AppealCase(app, clock, sink);
        await ticket.Report();
        await ticket.Act("staff", "restrict");
        await ticket.Act("staff", "deadline/restoration", clock.Now);
        await ticket.Act("author", "appeal");
        await Assert.ThrowsAsync<Rejection>(() => ticket.Act("staff", "uphold"));
        await Assert.ThrowsAsync<Rejection>(() => ticket.Act("staff", "hold"));
        await ticket.Act("deputy", "uphold");
        await Assert.ThrowsAsync<Rejection>(() => ticket.Act("deputy", "lift-restriction"));
        await ticket.Act("deputy", "complete/restoration");
        await ticket.Process();
        clock.Now = clock.Now.AddDays(91);
        await ticket.Process();
        var original = db.Cases.AsNoTracking().Where(c => c.Id == ticket.Id);
        Assert.False(await db.Notices.AnyAsync(n => n.CaseId == ticket.Id && n.DeliveredAt == null));
        Assert.True(await original.AnyAsync(c => c.Restriction == true && c.RedactedAt == null && c.Owner == "author"));
        var held = await ticket.Act("staff", "hold");
        Assert.DoesNotContain("deadline/restoration", held.Actions);
        await Assert.ThrowsAsync<Rejection>(() => ticket.Act("deputy", "release"));
        var released = await ticket.Act("staff", "release");
        Assert.Contains("deadline/restoration", released.Actions);
        await ticket.Act("deputy", "deadline/restoration", clock.Now);
        await Assert.ThrowsAsync<Rejection>(() => ticket.Act("staff", "lift-restriction"));
        await Assert.ThrowsAsync<Rejection>(() => ticket.Act("deputy", "lift-restriction"));
        await ticket.Act("deputy", "complete/restoration");
        await ticket.Act("staff", "deadline/restoration", clock.Now);
        await ticket.Act("staff", "hold");
        await ticket.Act("staff", "release");
        await Assert.ThrowsAsync<Rejection>(() => ticket.Act("deputy", "lift-restriction"));
        await ticket.Act("deputy", "complete/restoration");
        await ticket.Act("staff", "deadline/restoration", clock.Now);
        await ticket.Act("deputy", "lift-restriction");
        Assert.False(await db.Decisions.Where(d => d.CaseId == ticket.Id).OrderByDescending(d => d.Position).Select(d => d.Hidden).FirstAsync());
        await ticket.Process();
        Assert.Null((await original.SingleAsync()).RedactedAt);
        await ticket.Process();
        Assert.True(await original.AnyAsync(c => c.RedactedAt != null && c.Owner == null && c.Applicant == null));
        Assert.False(await db.Entries.AnyAsync(e => e.CaseId == ticket.Id && (e.Message != "" || !e.Staff && e.Subject != null)));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_response_names_its_readers_only_for_a_receiver_that_knows_them(bool recipients)
    {
        await using var app = new ConsoleFactory();
        using var host = app.Connect();
        await using var db = app.Database();
        using var sink = new Sink { Available = true };
        var ticket = new AppealCase(app, new Clock(), sink, recipients);
        await ticket.Report();
        await ticket.Act("staff", "restrict");
        await ticket.Process();
        var bodies = sink.Bodies.Where(b => b.Contains(ticket.Id.ToString())).Select(b => JsonDocument.Parse(b).RootElement).ToList();
        var response = bodies.Single(b => b.GetProperty("topic").GetString() == "response");
        Assert.All(bodies.Where(b => b.GetProperty("topic").GetString() != "response"), b =>
        {
            Assert.Equal(recipients, b.TryGetProperty("recipients", out var staff));
            if (recipients) Assert.Equal(["staff staff", "deputy staff"], People(staff));
        });
        Assert.Equal(recipients, response.TryGetProperty("recipients", out var people));
        if (recipients)
            Assert.Equal(["author owner", "claimant applicant"], People(people));

        static IEnumerable<string> People(System.Text.Json.JsonElement list) => list.EnumerateArray()
            .Select(p => p.GetProperty("subject").GetString() + " " + p.GetProperty("audience").GetString());
    }

    [Fact]
    public async Task Retention_deletes_the_copies_with_the_words_of_a_case()
    {
        await using var app = new ConsoleFactory();
        using var host = app.Connect();
        await using var db = app.Database();
        using var sink = new Sink { Available = true };
        var clock = new Clock();
        var ticket = new AppealCase(app, clock, sink);
        await ticket.Report();
        db.Copies.Add(new CaseCopy { RequestId = Guid.NewGuid(), CaseId = ticket.Id, At = clock.Now.UtcDateTime, Content = "{}" });
        await db.SaveChangesAsync();
        await ticket.Act("staff", "restore");
        await ticket.Process();
        clock.Now = clock.Now.AddDays(89);
        await ticket.Process();
        Assert.True(await db.Copies.AnyAsync(c => c.CaseId == ticket.Id));
        clock.Now = clock.Now.AddDays(2);
        await ticket.Process();
        Assert.False(await db.Copies.AnyAsync(c => c.CaseId == ticket.Id));
        Assert.NotNull((await db.Cases.AsNoTracking().SingleAsync(c => c.Id == ticket.Id)).RedactedAt);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Only_the_current_outstanding_duty_needs_acknowledgement(bool closed)
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var factory = new TestDb(connection);
        await using var db = factory.CreateDbContext();
        await db.Database.EnsureCreatedAsync();
        var clock = new Clock();
        var at = clock.Now.UtcDateTime.AddHours(-1);
        var ticket = new SupportCase { Instance = "north", Reference = "notice", Kind = "copyright", ReceivedAt = at };
        ticket.Route(["copyright"], at);
        if (closed) ticket.Act(new(Guid.NewGuid(), 1, "dismiss", "Done"), "staff", true, false, at, false);
        CaseDuties.Apply(ticket, new(Guid.NewGuid(), ticket.Revision, "deadline/notice", "Required") { Deadline = at }, "staff", at);
        db.Cases.Add(ticket);
        await db.SaveChangesAsync();
        using var sink = new Sink();
        var service = new CaseMaintenance(factory, clock, new() { Queues = [new() { Id = "north" }] }, sink);
        await service.Process(default);
        db.ChangeTracker.Clear();
        ticket = await db.Cases.Include(c => c.Clocks).SingleAsync();
        Assert.True(await CaseMaintenance.Unacknowledged(db, ["north"]).AnyAsync());
        Assert.Contains("assign", ticket.Allowed("staff", true, false, at));
        CaseDuties.Apply(ticket, new(Guid.NewGuid(), ticket.Revision, "complete/notice", "Sent"), "staff", at);
        CaseDuties.Apply(ticket, new(Guid.NewGuid(), ticket.Revision, "deadline/notice", "New") { Deadline = at.AddDays(1) }, "staff", at);
        await db.SaveChangesAsync();
        Assert.False(await CaseMaintenance.Unacknowledged(db, ["north"]).AnyAsync());
        clock.Now = clock.Now.AddMinutes(10);
        await service.Process(default);
        Assert.False(await db.Notices.AnyAsync(n => n.Topic == "deputy"));
        if (!closed)
        {
            ticket.Act(new(Guid.NewGuid(), ticket.Revision, "escalate", "Urgent"), "staff", true, false, at, false);
            CaseDuties.Apply(ticket, new(Guid.NewGuid(), ticket.Revision, "complete/notice", "Done"), "staff", at);
            Assert.Equal(at, ticket.DueAt);
        }
    }

    [Fact]
    public async Task Urgent_and_ordinary_clocks_escalate_independently_and_delivery_is_retried()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var factory = new TestDb(connection);
        await using var db = factory.CreateDbContext();
        await db.Database.EnsureCreatedAsync();
        var at = DateTime.UtcNow.AddHours(-2);
        var ticket = new SupportCase { Instance = "north", Reference = "confidential", Kind = "report", ReceivedAt = at };
        ticket.Route(["threat", "intimate-imagery", "privacy"], at);
        db.Cases.Add(ticket);
        await db.SaveChangesAsync();
        using var sink = new Sink();
        var clock = new Clock();
        var service = new CaseMaintenance(factory, clock,
            new() { Queues = [new() { Id = "north" }], DispatchUrl = "https://relay.example.org/dispatch", DispatchKey = "for-tests" }, sink);
        await service.Process(default);
        db.ChangeTracker.Clear();
        Assert.Equal(2, await db.Notices.CountAsync(n => n.DeliveredAt == null));
        Assert.Equal(2, await db.Clocks.CountAsync(c => c.AlertedAt != null));
        Assert.Equal("escalated", (await db.Cases.SingleAsync()).Status);
        sink.Available = true;
        await service.Process(default);
        Assert.Equal(2, sink.Requests.Count);
        clock.Now = clock.Now.AddSeconds(30);
        await service.Process(default);
        await service.Process(default);
        Assert.Equal(4, sink.Requests.Count);
        Assert.Equal(2, sink.Requests.Distinct().Count());
        Assert.Equal(2, await db.Notices.CountAsync(n => n.DeliveredAt != null));
    }

    [Fact]
    public async Task Concurrent_workers_skip_claims_and_recover_after_timeouts_without_blocking_new_alerts()
    {
        var queue = "relay-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory();
        using var host = app.Connect();
        await using var db = app.Database();
        var factory = app.Services.GetRequiredService<IDbContextFactory<OperationsDb>>();
        var clock = new Clock();
        using var sink = new Sink { Available = true };
        var worker = new CaseMaintenance(factory, clock, new()
        {
            Queues = [new() { Id = queue }], DispatchUrl = "https://relay.example.org/dispatch", DispatchKey = "for-tests"
        }, sink);
        WorkNotice Notice(string topic, int age) => new()
        {
            Instance = queue, CaseId = Guid.NewGuid(), Revision = 1,
            Topic = topic, CreatedAt = clock.Now.UtcDateTime.AddSeconds(-age)
        };
        var slow = Notice("urgent", 4);
        var broken = Notice("ordinary", 3);
        var waiting = Notice("deputy", 2);
        db.Notices.AddRange(slow, broken, waiting);
        await db.SaveChangesAsync();
        sink.DuringSend = async id =>
        {
            if (id == slow.Id.ToString())
            {
                // Another replica reads the same queue while our first request is still in flight.
                await worker.Process(default);
                throw new TaskCanceledException();
            }
            if (id == broken.Id.ToString()) throw new HttpRequestException();
        };
        await worker.Process(default);
        Assert.Equal(3, sink.Requests.Count);
        Assert.Equal(3, sink.Requests.Distinct().Count());
        Assert.True(await db.Notices.AnyAsync(n => n.Id == waiting.Id && n.DeliveredAt != null));
        Assert.Equal(2, await db.Notices.CountAsync(n => n.Instance == queue && n.DeliveredAt == null));

        clock.Now = clock.Now.AddSeconds(30);
        var urgent = Notice("overdue-threat", 0);
        db.Notices.Add(urgent);
        await db.SaveChangesAsync();
        sink.DuringSend = null;
        await worker.Process(default);
        Assert.Equal(urgent.Id.ToString(), sink.Requests[3]);
        Assert.Equal(6, sink.Requests.Count);
        Assert.Equal(4, await db.Notices.CountAsync(n => n.Instance == queue && n.DeliveredAt != null));
    }

    [Fact]
    public async Task No_purge_for_held_or_unsettled_cases()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var factory = new TestDb(connection);
        await using var db = factory.CreateDbContext();
        await db.Database.EnsureCreatedAsync();
        var at = DateTime.UtcNow.AddDays(-100);
        foreach (var state in new[] { "normal", "held", "pending" })
        {
            var ticket = new SupportCase
            {
                Instance = "north", Reference = state, Kind = "bug", ReceivedAt = at, Contact = "confidential",
                Status = "closed", ClosedAt = at, Held = state == "held"
            };
            db.Cases.Add(ticket);
            if (state == "pending") db.Notices.Add(new WorkNotice
                { Instance = "north", CaseId = ticket.Id, Revision = 1, Topic = "response", CreatedAt = at });
        }
        await db.SaveChangesAsync();
        using var sink = new Sink();
        await new CaseMaintenance(factory, TimeProvider.System, new() { Queues = [new() { Id = "north" }], RetentionDays = 90 }, sink).Process(default);
        db.ChangeTracker.Clear();
        Assert.Equal(1, await db.Cases.CountAsync(c => c.Contact == null && c.RedactedAt != null));
        Assert.Equal(2, await db.Cases.CountAsync(c => c.Contact != null && c.RedactedAt == null));
    }

    [Fact]
    public async Task A_relay_receipt_does_not_acknowledge_an_unassigned_emergency()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var factory = new TestDb(connection);
        await using var db = factory.CreateDbContext();
        await db.Database.EnsureCreatedAsync();
        var at = DateTime.UtcNow.AddMinutes(-6);
        foreach (var source in new[] { "unclaimed", "assigned", "closed", "foreign" })
        {
            var item = new SupportCase
            {
                Instance = source == "foreign" ? "south" : "north", ReceivedAt = at,
                Kind = "threat", Reference = source, Status = source == "closed" ? "closed" : "new"
            };
            item.Route(["threat"], at);
            db.Cases.Add(item);
            db.Notices.Add(new WorkNotice { CaseId = item.Id, Instance = item.Instance, Revision = 1,
                Topic = "urgent", CreatedAt = at, DeliveredAt = at });
            if (source == "assigned")
                item.History.Add(new CaseEntry { CaseId = item.Id, RequestId = Guid.NewGuid(), Subject = "specialist",
                    Action = "assign", Revision = 2, Staff = true, Message = "On duty", Audience = "internal",
                    At = at.AddMinutes(2), Fingerprint = "receipt" });
        }
        await db.SaveChangesAsync();
        using var sink = new Sink();
        var worker = new CaseMaintenance(factory, TimeProvider.System, new() { Queues = [new() { Id = "north" }] }, sink);
        await worker.Process(default);
        await worker.Process(default);
        var escalation = await db.Notices.SingleAsync(n => n.Topic == "deputy");
        Assert.Equal("unclaimed", (await db.Cases.FindAsync(escalation.CaseId))!.Reference);
        Assert.Null(escalation.DeliveredAt);
    }
}
