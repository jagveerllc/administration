using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Administration.Domain;
using Administration.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace Administration.Tests;

public sealed class SupportTests
{
    private const string Public = "/api/support/cases";
    private const string Cases = "/api/cases";
    private static Intake Request(string queue, string kind = "privacy") =>
        new(queue, kind, "account", "Can I correct my profile?", "member@example.test", false,
            Guid.NewGuid(), Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32)));
    private static async Task<CaseView> Case(HttpResponseMessage response)
    {
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<CaseView>())!;
    }

    [Fact]
    public async Task Guest_receipts_cannot_read_other_cases_or_private_routes()
    {
        await using var app = new ConsoleFactory { UseCases = true, Public = true };
        var guest = app.Connect(null);
        var request = Request(app.Queue) with { Categories = ["threat", "copyright"] };
        var result = await Case(await guest.PostAsJsonAsync(Public, request));
        var again = await Case(await guest.PostAsJsonAsync(Public, request));
        Assert.Equal(result.Id, again.Id);
        Assert.Equal(3, result.Categories.Length);
        Assert.Null(result.Contact);
        Assert.Equal(HttpStatusCode.Conflict, (await guest.PostAsJsonAsync(Public, request with { Kind = "bug" })).StatusCode);
        var path = Public + "/" + result.Id;
        foreach (var denied in new[] { path, Cases, "/api/instances", "/api/config", "/internal/support/v1/north/decisions?after=0" })
            Assert.Equal(HttpStatusCode.NotFound, (await guest.GetAsync(denied)).StatusCode);
        guest.DefaultRequestHeaders.Add("X-Case-Key", request.AccessKey);
        Assert.Equal(result.Id, (await Case(await guest.GetAsync(path))).Id);
        var other = await Case(await guest.PostAsJsonAsync(Public, Request(app.Queue)));
        Assert.Equal(HttpStatusCode.NotFound, (await guest.GetAsync(Public + "/" + other.Id)).StatusCode);
        var forged = new CaseAction(Guid.NewGuid(), 1, "restrict", "Cannot decide on a public route");
        Assert.Equal(HttpStatusCode.Forbidden, (await guest.PostAsJsonAsync(path + "/messages", forged)).StatusCode);
        var reply = forged with { Action = "reply" };
        Assert.Equal(2, (await Case(await guest.PostAsJsonAsync(path + "/messages", reply))).Revision);
        Assert.Equal(2, (await Case(await guest.PostAsJsonAsync(path + "/messages", reply))).Revision);
        await using var db = app.Database();
        Assert.Equal(1, await db.Notices.CountAsync(n => n.CaseId == result.Id && n.Topic == "urgent"));
    }

    [Theory]
    [InlineData("intimate-imagery", null, 0)]
    [InlineData("intimate-imagery", "24", 3)]
    [InlineData("other", "24", 0)]
    public async Task Automatic_follow_up_is_opt_in_and_only_for_intimate_imagery(string kind, string? hours, int count)
    {
        await using var app = new ConsoleFactory
        {
            UseCases = true, Public = true,
            Settings = hours == null ? [] : new() { ["Support:IntimateImageFollowUpHours"] = hours }
        };
        using var guest = app.Connect(null);
        var view = await Case(await guest.PostAsJsonAsync(Public, Request(app.Queue, kind) with { Contact = null, Reference = null }));
        Assert.Null(view.Duties);
        Assert.DoesNotContain("earlier-receipt", view.Actions);
        await using var db = app.Database();
        var saved = await db.Cases.Include(c => c.Clocks).SingleAsync(c => c.Id == view.Id);
        Assert.Equal(count, saved.Pending().Count());
        Assert.All(saved.Pending(), d => Assert.Equal(saved.ReceivedAt.AddHours(24), d.DueAt));
    }

    [Fact]
    public void Disabling_intake_follow_up_preserves_pending_work_and_independent_manual_deadlines()
    {
        var now = DateTime.UtcNow;
        var ticket = new SupportCase { Instance = "north", Kind = "intimate-imagery", Reference = "", ReceivedAt = now };
        ticket.Route([ticket.Kind], now);
        ticket.ScheduleFollowUp(48);
        CaseAction Change(string action, DateTime? due = null) =>
            new(Guid.NewGuid(), ticket.Revision, action, "Private reason") { Deadline = due };
        CaseDuties.Apply(ticket, Change("complete/notice"), "reviewer", now);
        CaseDuties.Apply(ticket, Change("deadline/notice", now.AddDays(4)), "reviewer", now);
        CaseDuties.Apply(ticket, Change("earlier-receipt", now.AddDays(-3)), "reviewer", now);
        ticket.Act(Change("resolve"), "reviewer", true, false, now, false);
        Assert.Equal(now.AddDays(-1), ticket.DueAt);
        Assert.Contains("earlier-receipt", CaseDuties.Steps(ticket, "reviewer", now));
        CaseDuties.Apply(ticket, Change("complete/removal") with { RemovalOutcome = "not-applicable" }, "reviewer", now);
        CaseDuties.Apply(ticket, Change("complete/copies"), "reviewer", now);
        Assert.Equal(now.AddDays(4), ticket.DueAt);
        Assert.Equal("duty-notice", Assert.Single(ticket.Pending()).Category);
    }

    [Fact]
    public async Task Reviewers_see_what_is_open_and_the_queues_they_work_on()
    {
        var queue = "open-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory
        {
            UseCases = true, Queue = queue,
            Settings = new()
            {
                ["Support:Queues:1:Id"] = "other",
                ["Support:Queues:1:Name"] = "Somebody else’s",
                ["Support:Queues:1:Reviewers:0"] = "another"
            }
        };
        var reviewer = app.Connect("reviewer");
        await using (var db = app.Database())
        {
            foreach (var status in new[] { "open", "appealed", "closed" })
                db.Cases.Add(new SupportCase { Instance = queue, Kind = "other", Reference = status, Status = status, ReceivedAt = DateTime.UtcNow });
            await db.SaveChangesAsync();
        }
        async Task<string[]> List(string status)
        {
            var page = (await reviewer.GetFromJsonAsync<CasePage>($"/api/cases?instance={queue}&status={status}"))!;
            Assert.Equal(new InstanceSummary(queue, "Bulletins"), Assert.Single(page.Queues!));
            return [.. page.Items.Select(c => c.Status).Order(StringComparer.Ordinal)];
        }
        Assert.Equal(["open"], await List("open"));
        Assert.Equal(["appealed", "open"], await List("attention"));
        Assert.Equal(["closed"], await List("closed"));
        Assert.Equal(3, (await List("")).Length);

        await using var members = new ConsoleFactory { UseCases = true, Public = true, Queue = queue, Beside = app };
        Assert.DoesNotContain("queues", await members.Connect("member", "support-api", "support").GetStringAsync(Public));
    }

    [Fact]
    public async Task Member_history_requires_separate_client_and_subject()
    {
        await using var app = new ConsoleFactory { UseCases = true, Public = true };
        var member = app.Connect("member", "support-api", "support");
        var result = await Case(await member.PostAsJsonAsync(Public, Request(app.Queue)));
        var path = Public + "/" + result.Id;
        Assert.Equal(HttpStatusCode.Unauthorized, (await app.Connect().GetAsync(path)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await app.Connect("member", "support-api").GetAsync(path)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await app.Connect("another", "support-api", "support").GetAsync(path)).StatusCode);
        Assert.Equal(result.Id, (await Case(await member.GetAsync(path))).Id);
    }

    [Fact]
    public async Task Restricted_queue_holds_private_notes_and_appeal_independence()
    {
        var queue = "review-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        var reviewer = app.Connect("reviewer");
        var deputy = app.Connect("deputy");
        var request = Request(queue);
        Guid id;
        await using (var db = app.Database())
        {
            var c = new SupportCase { Instance = queue, Kind = "privacy", Reference = "review", ReceivedAt = DateTime.UtcNow };
            c.Route(["privacy"], c.ReceivedAt);
            db.Add(c);
            await db.SaveChangesAsync();
            id = c.Id;
        }
        var path = Cases + "/" + id;
        Assert.Equal(HttpStatusCode.NotFound, (await reviewer.GetAsync(Public + "/" + id)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await app.Connect("reader").GetAsync(path)).StatusCode);
        var current = await Case(await reviewer.GetAsync(path));
        Assert.DoesNotContain("resolve", current.Actions);
        Assert.DoesNotContain("hold", (await Case(await deputy.GetAsync(path))).Actions);
        async Task<CaseView> Update(HttpClient staff, string action) =>
            await Case(await staff.PostAsJsonAsync(path + "/actions", new CaseAction(Guid.NewGuid(), current.Revision, action, "Decision details")));
        current = await Update(reviewer, "hold");
        Assert.True(current.Held);
        current = await Update(reviewer, "note");
        current = await Update(reviewer, "verify");
        current = await Update(reviewer, "resolve");
        Assert.Equal("closed", current.Status);
        await using (var db = app.Database())
        {
            var c = await db.Cases.Include(x => x.History).Include(x => x.Clocks).SingleAsync(x => x.Id == id);
            Assert.Single(c.View(null, false, false, DateTime.UtcNow).Messages);
            c.Act(new(Guid.NewGuid(), c.Revision, "appeal", "Please review"), null, false, false, DateTime.UtcNow, false);
            await db.SaveChangesAsync();
        }
        current = await Case(await reviewer.GetAsync(path));
        Assert.Empty(current.Actions);
        current = await Update(deputy, "overturn");
        Assert.Equal("closed", current.Status);
        Assert.True(current.Held);
        Assert.DoesNotContain("release", current.Actions);
        current = await Case(await reviewer.GetAsync(path));
        Assert.Equal(["release"], current.Actions);
        current = await Update(reviewer, "release");
        Assert.False(current.Held);
        Assert.Equal(["hold"], current.Actions);
    }

    [Fact]
    public async Task Only_attested_reports_trigger_visibility_and_scoped_decision_receipts()
    {
        var queue = "reports-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        var machine = app.Connect(null);
        var path = "/internal/support/v1/" + queue;
        var notice = new ProductNotice(Guid.NewGuid(), "guest", "spam", "Fake notice", "notice", "42", "v1", "author", true, null);
        Task<HttpResponseMessage> Report(ProductNotice input) => machine.PostAsJsonAsync(path + "/reports", input);
        Assert.Equal(HttpStatusCode.NotFound, (await Report(notice)).StatusCode);
        machine.DefaultRequestHeaders.Add("X-Instance-Key", app.MachineKey);
        Assert.Equal(HttpStatusCode.BadRequest, (await Report(notice with { Reporter = "author" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Report(notice with { MembershipChecked = false })).StatusCode);
        foreach (var reporter in new[] { "one", "two", "two", "three" })
            (await Report(notice with { Reporter = queue + reporter, RequestId = Guid.NewGuid() })).EnsureSuccessStatusCode();
        var page = await machine.GetFromJsonAsync<JsonElement>(path + "/decisions?after=0");
        Assert.Equal(1, page.GetProperty("position").GetInt64());
        Assert.True(page.GetProperty("events")[0].GetProperty("hidden").GetBoolean());
        Assert.Equal(DateTimeKind.Utc, page.GetProperty("events")[0].GetProperty("at").GetDateTime().Kind);
        Assert.DoesNotContain("Fake notice", page.ToString());
        var epoch = page.GetProperty("epoch").GetGuid();
        Assert.Equal(HttpStatusCode.Conflict, (await machine.GetAsync(path + "/decisions?after=1&epoch=" + Guid.NewGuid())).StatusCode);
        (await machine.PostAsJsonAsync(path + "/acknowledge", new { epoch, position = 1 })).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.Conflict, (await machine.PostAsJsonAsync(path + "/acknowledge", new { epoch, position = 2 })).StatusCode);
    }

    [Fact]
    public async Task Private_services_permit_only_existing_authorized_history()
    {
        await using var app = new ConsoleFactory { UseCases = true, Public = true };
        var guest = app.Connect(null);
        var member = app.Connect("person", "support-api", "support");
        Assert.DoesNotContain("unlisted", await guest.GetStringAsync("/api/support/config"));
        Assert.Equal(HttpStatusCode.NotFound, (await member.PostAsJsonAsync(Public, Request("unlisted"))).StatusCode);
        var item = new SupportCase
        {
            Instance = "unlisted", Kind = "bug", Reference = "private", Applicant = "person", ReceivedAt = DateTime.UtcNow
        };
        await using var db = app.Database();
        db.Add(item);
        await db.SaveChangesAsync();
        var path = Public + "/" + item.Id;
        Assert.Equal(item.Id, (await Case(await member.GetAsync(path))).Id);
        Assert.Equal(HttpStatusCode.NotFound, (await guest.GetAsync(path)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await app.Connect("other", "support-api", "support").GetAsync(path)).StatusCode);
    }

    [Fact]
    public async Task Only_custodians_see_aggregate_alerts_and_instance_receipts()
    {
        var queue = "health-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        var reviewer = app.Connect("reviewer");
        var deputy = app.Connect("deputy");
        var at = DateTime.UtcNow.AddSeconds(-10);
        await using var db = app.Database();
        var item = new SupportCase { Instance = queue, Kind = "threat", ReceivedAt = at, Reference = "private context" };
        item.Route(["threat"], at);
        db.Cases.Add(item);
        db.Notices.Add(new WorkNotice
        {
            CaseId = item.Id, Revision = 1, Instance = queue, Topic = "urgent", CreatedAt = at
        });
        db.Heads.Add(new DecisionHead { Instance = queue, Position = 10, Acknowledged = 8 });
        db.Decisions.AddRange(new[] { 8, 9, 10 }.Select(position => new ItemDecision
        {
            Instance = queue, Position = position, CaseId = item.Id, Kind = "notice", ItemId = "1", Version = "v1", Hidden = true,
            Temporary = false, At = DateTime.UnixEpoch.AddDays(position)
        }));
        db.Heads.Add(new DecisionHead { Instance = "out-of-scope-" + Guid.NewGuid().ToString("N") });
        await db.SaveChangesAsync();
        Assert.True((await reviewer.GetFromJsonAsync<CasePage>(Cases))!.CanReadCaseHealth);
        Assert.False((await deputy.GetFromJsonAsync<CasePage>(Cases))!.CanReadCaseHealth);
        Assert.Equal(HttpStatusCode.NotFound, (await deputy.GetAsync(Cases + "/health")).StatusCode);
        var metrics = await reviewer.GetFromJsonAsync<JsonElement>(Cases + "/health");
        Assert.DoesNotContain("private context", metrics.ToString());
        Assert.Equal(1, metrics.GetProperty("unacknowledged").GetInt32());
        Assert.Equal(1, metrics.GetProperty("pending").GetInt32());
        Assert.Equal(0, metrics.GetProperty("overdue").GetInt32());
        Assert.False(metrics.GetProperty("dispatchConfigured").GetBoolean());
        var feed = Assert.Single(metrics.GetProperty("feeds").EnumerateArray());
        Assert.Equal(8, feed.GetProperty("acknowledged").GetInt64());
        Assert.Equal(DateTime.UnixEpoch.AddDays(9), feed.GetProperty("waitingSince").GetDateTime());
    }

    [Fact]
    public async Task Replaying_an_old_restore_must_not_reopen_content_between_batches()
    {
        var queue = "replay-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        var product = app.Connect(null);
        product.DefaultRequestHeaders.Add("X-Instance-Key", app.MachineKey);
        var head = new DecisionHead { Instance = queue, Position = 102 };
        var target = Guid.NewGuid().ToString("D");
        await using var db = app.Database();
        db.Heads.Add(head);
        for (var position = 1; position <= head.Position; position++)
            db.Decisions.Add(new ItemDecision
            {
                Instance = queue, Position = position, CaseId = Guid.NewGuid(), Kind = "notice", Version = "v1",
                ItemId = position is 1 or 101 or 102 ? target : Guid.NewGuid().ToString("D"),
                Hidden = position == 101, Temporary = false, At = DateTime.UtcNow
            });
        await db.SaveChangesAsync();
        var path = $"/internal/support/v1/{queue}/decisions?after=";
        var first = (await product.GetFromJsonAsync<JsonElement>(path + "0")).GetProperty("events");
        Assert.Equal(100, first.GetArrayLength());
        Assert.True(first[0].GetProperty("hidden").GetBoolean());
        Assert.False(first[1].GetProperty("hidden").GetBoolean());
        var last = (await product.GetFromJsonAsync<JsonElement>(path + "100&epoch=" + head.Epoch)).GetProperty("events");
        Assert.True(last[0].GetProperty("hidden").GetBoolean());
        Assert.False(last[1].GetProperty("hidden").GetBoolean());
        Assert.False((await db.Decisions.SingleAsync(d => d.Instance == queue && d.Position == 1)).Hidden);
    }

    [Fact]
    public async Task Ordinary_daily_quota_does_not_block_a_separate_legal_notice()
    {
        var queue = "quota-" + Guid.NewGuid().ToString("N");
        var actor = "person-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        var machine = app.Connect(null);
        machine.DefaultRequestHeaders.Add("X-Instance-Key", app.MachineKey);
        await using var db = app.Database();
        for (var i = 0; i < 20; i++)
            db.Cases.Add(new SupportCase
            {
                Instance = queue, Kind = "report", ReceivedAt = DateTime.UtcNow, Applicant = actor,
                ItemId = i.ToString(), ItemKind = "notice", Reference = "notice/" + i
            });
        await db.SaveChangesAsync();
        var path = "/internal/support/v1/" + queue + "/reports";
        var item = new ProductNotice(Guid.NewGuid(), actor, "spam", "Complaint", "notice", "new", "v1", "author", true, null);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await machine.PostAsJsonAsync(path, item)).StatusCode);
        var legal = item with { RequestId = Guid.NewGuid(), Category = "copyright" };
        Assert.Equal(HttpStatusCode.OK, (await machine.PostAsJsonAsync(path, legal)).StatusCode);
    }

    [Fact]
    public async Task Urgent_followups_shorten_triage_and_realert_without_extra_votes_or_overwriting_appeals()
    {
        var queue = "urgent-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        var machine = app.Connect(null);
        machine.DefaultRequestHeaders.Add("X-Instance-Key", app.MachineKey);
        var path = "/internal/support/v1/" + queue + "/reports";
        var report = new ProductNotice(Guid.NewGuid(), queue, "spam", "Initial report", "notice", "42", "v1", "author", true, null);
        async Task<Guid> File(ProductNotice input)
        {
            using var response = await machine.PostAsJsonAsync(path, input);
            response.EnsureSuccessStatusCode();
            return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
        }

        var id = await File(report);
        var escalation = report with { RequestId = Guid.NewGuid(), Category = "unsafe", Reason = "New details" };
        Assert.Equal(id, await File(escalation));
        Assert.Equal(id, await File(escalation));
        Assert.Equal(id, await File(escalation with { RequestId = Guid.NewGuid() }));
        await using var db = app.Database();
        var ticket = await db.Cases.Include(c => c.Clocks).Include(c => c.History).SingleAsync(c => c.Id == id);
        Assert.Equal("urgent", ticket.Priority);
        Assert.Equal(2, ticket.Revision);
        Assert.Contains(ticket.History, e => e.Message.Contains("New details"));
        Assert.Equal(ticket.DueAt, Assert.Single(ticket.Clocks).DueAt);
        Assert.True(ticket.DueAt <= DateTime.UtcNow.AddMinutes(15));
        Assert.Equal(1, await db.Notices.CountAsync(n => n.CaseId == id && n.Topic == "urgent"));
        Assert.Equal(id, await File(escalation with { RequestId = Guid.NewGuid(), Category = "illegal" }));
        await db.Entry(ticket).ReloadAsync();
        Assert.Equal(3, ticket.Revision);
        Assert.Equal(2, await db.Notices.CountAsync(n => n.CaseId == id && n.Topic == "urgent"));
        Assert.False(await db.Decisions.AnyAsync(d => d.Instance == queue));
        ticket.Appealed = true;
        ticket.Status = "appealed";
        await db.SaveChangesAsync();
        Assert.NotEqual(id, await File(escalation with { RequestId = Guid.NewGuid(), Category = "malware" }));
    }

    [Fact]
    public async Task An_import_without_a_reporter_and_an_appeal_cannot_vote_or_change_the_owner()
    {
        var queue = "import-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        var machine = app.Connect(null);
        machine.DefaultRequestHeaders.Add("X-Instance-Key", app.MachineKey);
        await using var db = app.Database();
        var path = "/internal/support/v1/" + queue + "/reports";
        var notice = new ProductNotice(Guid.NewGuid(), queue + "-1", "spam", "Reason", "notice", "42", "v1", "author", true, null);
        foreach (var appeal in new[] { false, true })
            db.Cases.Add(new SupportCase
            {
                Instance = queue, Kind = "report", ReceivedAt = DateTime.UtcNow, Applicant = appeal ? "previous" : null,
                Appealed = appeal, Status = appeal ? "appealed" : "open", Owner = "author",
                ItemKind = "notice", ItemId = "42", ItemVersion = "v1", Reference = "notice/42"
            });
        await db.SaveChangesAsync();
        (await machine.PostAsJsonAsync(path, notice)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.Conflict, (await machine.PostAsJsonAsync(path,
            notice with { RequestId = Guid.NewGuid(), Author = "other" })).StatusCode);
        (await machine.PostAsJsonAsync(path, notice with { RequestId = Guid.NewGuid(), Reporter = queue + "-2" })).EnsureSuccessStatusCode();
        Assert.False(await db.Decisions.AnyAsync(d => d.Instance == queue));
        (await machine.PostAsJsonAsync(path, notice with { RequestId = Guid.NewGuid(), Reporter = queue + "-3" })).EnsureSuccessStatusCode();
        Assert.True((await db.Decisions.SingleAsync(d => d.Instance == queue)).Temporary);
    }
}
