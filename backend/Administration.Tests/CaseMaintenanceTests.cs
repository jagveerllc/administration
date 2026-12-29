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
        public Func<string, Task>? DuringSend { get; set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Assert.Equal("https://relay.example.org/dispatch", request.RequestUri?.AbsoluteUri);
            Assert.DoesNotContain("confidential", await request.Content!.ReadAsStringAsync(ct));
            Requests.Add(Assert.Single(request.Headers.GetValues("Idempotency-Key")));
            if (DuringSend != null) await DuringSend(Requests[^1]);
            return new(Available ? HttpStatusCode.NoContent : HttpStatusCode.ServiceUnavailable);
        }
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
