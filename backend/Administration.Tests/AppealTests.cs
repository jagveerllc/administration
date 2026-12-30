using Microsoft.Extensions.Logging.Abstractions;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Administration.Application;
using Administration.Domain;
using Administration.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Administration.Tests;

public sealed class AppealTests
{
    private sealed class Accounts : HttpMessageHandler, IHttpClientFactory
    {
        public bool Independent { get; set; }
        public bool IsOwner { get; set; } = true;
        public int Checks { get; private set; }
        public HttpClient CreateClient(string name) => new(this, false);
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            if (request.RequestUri?.AbsolutePath.EndsWith("/owned", StringComparison.Ordinal) == true)
            {
                var listing = await request.Content!.ReadFromJsonAsync<JsonElement>(ct);
                Assert.Equal("member", listing.GetProperty("subject").GetString());
                return new(HttpStatusCode.OK)
                {
                    Content = JsonContent.Create(new { ids = IsOwner ? new[] { "team" } : Array.Empty<string>(), more = false })
                };
            }
            if (request.RequestUri?.AbsolutePath.EndsWith("/independent", StringComparison.Ordinal) == true)
            {
                var check = await request.Content!.ReadFromJsonAsync<JsonElement>(ct);
                Assert.Equal("team", check.GetProperty("workspaceId").GetString());
                Assert.Equal(2, check.EnumerateObject().Count());
                return new(HttpStatusCode.OK) { Content = JsonContent.Create(new { independent = Independent }) };
            }
            Assert.Equal("https://membership.example.org/internal/support/v1/directory/owns", request.RequestUri?.AbsoluteUri);
            Assert.Equal("scope-only", Assert.Single(request.Headers.GetValues("X-Instance-Key")));
            var payload = await request.Content!.ReadFromJsonAsync<JsonElement>(ct);
            Assert.Equal(2, payload.EnumerateObject().Count());
            Assert.Equal("member", payload.GetProperty("subject").GetString());
            Assert.Equal("team", payload.GetProperty("workspaceId").GetString());
            Checks++;
            return new(HttpStatusCode.OK) { Content = JsonContent.Create(new { owner = IsOwner }) };
        }
    }

    [Fact]
    public async Task Reverify_current_owner_and_preserve_independent_restrictions_on_appeal()
    {
        var queue = "teams-" + Guid.NewGuid().ToString("N");
        using var accounts = new Accounts();
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue, Membership = accounts };
        using var reviewer = app.Connect("reviewer");
        using var deputy = app.Connect("deputy");
        using var machine = app.Connect(null);
        machine.DefaultRequestHeaders.Add("X-Instance-Key", app.MachineKey);
        var settings = new SupportSettings
        {
            Queues = [new() { Id = queue }],
            Ownership = new("https://membership.example.org", "directory", "scope-only")
        };
        var member = new Viewer("member", null);
        var reporter = new Viewer("claimant", null);
        async Task<CaseView> MemberAction(Guid id, Viewer viewer, CaseAction? action = null)
        {
            await using var scope = app.Services.CreateAsyncScope();
            var services = scope.ServiceProvider;
            var desk = new CaseDesk(services.GetRequiredService<OperationsDb>(), settings, TimeProvider.System,
                services.GetRequiredService<IJournal>(), new TeamOwnership(settings, accounts), NullLogger<CaseDesk>.Instance);
            return action == null ? await desk.Read(id, viewer, default) : await desk.Act(id, viewer, action, default);
        }
        async Task<CasePage> History()
        {
            await using var scope = app.Services.CreateAsyncScope();
            var services = scope.ServiceProvider;
            var desk = new CaseDesk(services.GetRequiredService<OperationsDb>(), settings, TimeProvider.System,
                services.GetRequiredService<IJournal>(), new TeamOwnership(settings, accounts), NullLogger<CaseDesk>.Instance);
            return await desk.List(member, null, null, null, default);
        }
        async Task<Guid> Report()
        {
            var notice = new ProductNotice(Guid.NewGuid(), "claimant", "copyright", "Private complaint", "notice",
                "42", "v1", "workspace/team", true, null);
            var result = await machine.PostAsJsonAsync($"/internal/support/v1/{queue}/reports", notice);
            result.EnsureSuccessStatusCode();
            return (await result.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
        }
        Task<HttpResponseMessage> Staff(HttpClient user, Guid id, int revision, string action) =>
            user.PostAsJsonAsync($"/api/cases/{id}/actions", new CaseAction(Guid.NewGuid(), revision, action, "Decision for the owner"));
        var first = await Report();
        var second = await Report();
        Assert.NotEqual(first, second);
        await Assert.ThrowsAsync<Rejection>(() => MemberAction(first, member));
        Assert.Empty((await reviewer.GetFromJsonAsync<CasePage>("/api/cases"))!.Items);
        Assert.Equal(HttpStatusCode.NotFound, (await reviewer.GetAsync("/api/cases/" + first)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Staff(reviewer, first, 1, "restrict")).StatusCode);
        accounts.Independent = true;
        Assert.Equal(2, (await reviewer.GetFromJsonAsync<CasePage>("/api/cases"))!.Items.Length);
        (await Staff(reviewer, first, 1, "restrict")).EnsureSuccessStatusCode();
        (await Staff(reviewer, second, 1, "restrict")).EnsureSuccessStatusCode();
        async Task<ItemDecisionView?> Decision(Guid id) =>
            (await reviewer.GetFromJsonAsync<CaseView>($"/api/cases/{id}"))!.ItemDecision;
        Assert.True(await Decision(first) is { Position: 2, Hidden: true, Status: "waiting" });
        Assert.DoesNotContain("itemDecision", await deputy.GetStringAsync($"/api/cases/{first}"));
        Assert.DoesNotContain("itemDecision", await reviewer.GetStringAsync("/api/cases?status=closed"));
        var feed = $"/internal/support/v1/{queue}";
        var epoch = (await machine.GetFromJsonAsync<JsonElement>(feed + "/decisions?after=0")).GetProperty("epoch").GetGuid();
        async Task Acknowledge(int position) =>
            (await machine.PostAsJsonAsync(feed + "/acknowledge", new { epoch, position })).EnsureSuccessStatusCode();
        await Acknowledge(1);
        Assert.Equal("waiting", (await Decision(first))!.Status);
        await Acknowledge(2);
        Assert.Equal("acknowledged", (await Decision(first))!.Status);
        Assert.Equal(2, (await History()).Items.Length);
        var view = await MemberAction(first, member);
        Assert.Null(view.ItemDecision);
        Assert.Equal("Decision for the owner", Assert.Single(view.Messages).Message);
        var appeal = new CaseAction(Guid.NewGuid(), view.Revision, "appeal", "Private defense");
        accounts.IsOwner = false;
        Assert.Empty((await History()).Items);
        await Assert.ThrowsAsync<Rejection>(() => MemberAction(first, member, appeal));
        accounts.IsOwner = true;
        var requested = await MemberAction(first, member, appeal);
        Assert.Equal(3, accounts.Checks);
        var submitted = await MemberAction(first, reporter);
        Assert.DoesNotContain(submitted.Messages, m => m.Message.Contains("Private defense"));
        Assert.Equal("closed", submitted.Status);
        Assert.Empty(submitted.Actions);
        Assert.DoesNotContain("appeal", submitted.Categories);
        var lateReply = new CaseAction(Guid.NewGuid(), requested.Revision, "reply", "Private reporter information");
        await Assert.ThrowsAsync<Rejection>(() => MemberAction(first, reporter, lateReply));
        Assert.DoesNotContain((await MemberAction(first, member)).Messages, m => m.Message.Contains("reporter information"));
        Assert.Equal(HttpStatusCode.Forbidden, (await Staff(reviewer, first, requested.Revision, "overturn")).StatusCode);
        (await Staff(deputy, first, requested.Revision, "overturn")).EnsureSuccessStatusCode();
        Assert.True(await Decision(second) is { Position: 3, Hidden: true, Status: "waiting" });
        var remaining = await MemberAction(second, member, appeal with { RequestId = Guid.NewGuid() });
        (await Staff(deputy, second, remaining.Revision, "overturn")).EnsureSuccessStatusCode();
        Assert.True(await Decision(first) is { Position: 4, Hidden: false, Status: "waiting" });
        await Acknowledge(4);
        Assert.True(await Decision(first) is { Position: 4, Hidden: false, Status: "acknowledged" });
        await using var db = app.Database();
        var events = await db.Decisions.Where(d => d.Instance == queue).OrderBy(d => d.Position).Select(d => d.Hidden).ToListAsync();
        Assert.Equal([true, true, true, false], events);
    }

    [Fact]
    public async Task A_custodian_only_sees_progress_for_the_matching_item_and_a_consistent_queue_head()
    {
        var queue = "feed-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        using var reviewer = app.Connect("reviewer");
        await using var db = app.Database();
        var at = DateTime.UtcNow;
        var ticket = new SupportCase
        {
            Instance = queue, Kind = "report", Reference = "notice/42", ItemKind = "notice",
            ItemId = "42", ItemVersion = "v1", ReceivedAt = at
        };
        db.Cases.Add(ticket);
        ItemDecision Event(string instance, long position, string kind, string id) => new()
        {
            Instance = instance, Position = position, Kind = kind, ItemId = id, Version = "v2",
            CaseId = Guid.NewGuid(), Hidden = true, Temporary = false, At = at
        };
        db.Decisions.AddRange(Event(queue, 2, "comment", "42"), Event(queue, 3, "notice", "43"),
            Event(queue + "-other", 4, "notice", "42"));
        db.Heads.Add(new DecisionHead { Instance = queue + "-other", Position = 4, Acknowledged = 4 });
        async Task<ItemDecisionView?> Read()
        {
            await db.SaveChangesAsync();
            return (await reviewer.GetFromJsonAsync<CaseView>($"/api/cases/{ticket.Id}"))!.ItemDecision;
        }
        Assert.Null(await Read());
        db.Decisions.Add(Event(queue, 1, "notice", "42"));
        Assert.True(await Read() is { Position: 1, Status: "unknown" });
        var head = new DecisionHead { Instance = queue, Position = 0 };
        db.Heads.Add(head);
        Assert.Equal("unknown", (await Read())!.Status);
        head.Position = 3;
        head.Acknowledged = 4;
        Assert.Equal("unknown", (await Read())!.Status);
        head.Acknowledged = -1;
        Assert.Equal("unknown", (await Read())!.Status);
        head.Acknowledged = 2;
        Assert.True(await Read() is { Position: 1, Status: "acknowledged" });
    }

    [Fact]
    public async Task Follow_ups_on_a_later_report_each_reach_reviewers_without_copying_the_message_to_the_first_reporter()
    {
        var queue = "follow-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        await using var site = new ConsoleFactory { UseCases = true, Queue = queue, Public = true, Beside = app };
        using var machine = app.Connect(null);
        using var reviewer = app.Connect("reviewer");
        machine.DefaultRequestHeaders.Add("X-Instance-Key", app.MachineKey);
        async Task<Guid> Report(string reporter)
        {
            var result = await machine.PostAsJsonAsync($"/internal/support/v1/{queue}/reports",
                new ProductNotice(Guid.NewGuid(), reporter, "spam", "Report", "notice", "42", "v1", "author", true, null));
            result.EnsureSuccessStatusCode();
            return (await result.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
        }
        var first = await Report(queue + "-one");
        var before = (await reviewer.GetFromJsonAsync<CaseView>($"/api/cases/{first}"))!;
        var second = await Report(queue + "-two");
        var actions = $"/api/cases/{first}/actions";
        var stale = new CaseAction(Guid.NewGuid(), before.Revision, "reply", "For the original reporter only");
        Assert.Equal(HttpStatusCode.Conflict, (await reviewer.PostAsJsonAsync(actions, stale)).StatusCode);
        using var applicant = site.Connect(queue + "-two", "support-api", "support");
        var original = (await reviewer.GetFromJsonAsync<CaseView>($"/api/cases/{first}"))!;
        var path = $"/api/support/cases/{second}";
        var own = (await applicant.GetFromJsonAsync<CaseView>(path))!;
        Assert.Single(own.Messages);
        foreach (var text in new[] { "More context", "One correction" })
        {
            var reply = new CaseAction(Guid.NewGuid(), own.Revision, "reply", text);
            var response = await applicant.PostAsJsonAsync(path + "/messages", reply);
            response.EnsureSuccessStatusCode();
            own = (await response.Content.ReadFromJsonAsync<CaseView>())!;
            (await applicant.PostAsJsonAsync(path + "/messages", reply)).EnsureSuccessStatusCode();
        }
        var latest = (await reviewer.GetFromJsonAsync<CaseView>($"/api/cases/{first}"))!;
        Assert.Equal(original.Revision + 2, latest.Revision);
        Assert.Equal(["More context", "One correction"], latest.Messages.TakeLast(2).Select(m => m.Message));
        using var other = site.Connect(queue + "-one", "support-api", "support");
        Assert.Single((await other.GetFromJsonAsync<CaseView>($"/api/support/cases/{first}"))!.Messages);
        var answer = new CaseAction(Guid.NewGuid(), latest.Revision, "reply", "Thank you both");
        (await reviewer.PostAsJsonAsync(actions, answer)).EnsureSuccessStatusCode();
        Assert.Equal("Thank you both", (await applicant.GetFromJsonAsync<CaseView>(path))!.Messages.Last().Message);
        await using var db = app.Database();
        Assert.Equal(2, await db.Notices.CountAsync(n => n.CaseId == first && n.Topic == "reply"));
    }

    [Fact]
    public async Task An_author_hears_what_was_requested_without_any_claim_about_serving()
    {
        var queue = "author-" + Guid.NewGuid().ToString("N");
        var author = queue + "author";
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        await using var site = new ConsoleFactory { UseCases = true, Queue = queue, Public = true, Beside = app };
        using var machine = app.Connect(null);
        using var reviewer = app.Connect("reviewer");
        using var member = site.Connect(author, "support-api", "support");
        machine.DefaultRequestHeaders.Add("X-Instance-Key", app.MachineKey);
        var cases = new List<Guid>();
        foreach (var reporter in new[] { "one", "two", "three" })
        {
            Assert.Empty((await member.GetFromJsonAsync<CasePage>("/api/support/cases"))!.Items);
            var result = await machine.PostAsJsonAsync($"/internal/support/v1/{queue}/reports",
                new ProductNotice(Guid.NewGuid(), queue + reporter, "spam", "My private reason", "notice", "42", "v1", author, true, null));
            cases.Add((await result.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid());
        }
        var hidden = Assert.Single((await member.GetFromJsonAsync<CasePage>("/api/support/cases"))!.Items);
        Assert.Equal("Several people reported your item. We asked the product to hide it pending review.",
            Assert.Single(hidden.Messages).Message);
        Assert.DoesNotContain("itemDecision", await member.GetStringAsync($"/api/support/cases/{hidden.Id}"));
        Assert.Empty(hidden.Actions);

        // For the reviewer it is one case, with what each of them wrote.
        var item = Assert.Single((await reviewer.GetFromJsonAsync<CasePage>($"/api/cases?instance={queue}&status=attention"))!.Items);
        Assert.Equal((cases[0], "urgent"), (item.Id, item.Priority));
        Assert.True(item.DueAt <= DateTime.UtcNow.AddMinutes(15));
        item = (await reviewer.GetFromJsonAsync<CaseView>($"/api/cases/{item.Id}"))!;
        Assert.Equal(3, item.Reports);
        Assert.Equal(3, item.Messages.Count(m => m.Author == "applicant" && m.Message.Contains("My private reason")));
        async Task Act(string action, string message)
        {
            var result = await reviewer.PostAsJsonAsync($"/api/cases/{item.Id}/actions", new CaseAction(Guid.NewGuid(), item.Revision, action, message));
            result.EnsureSuccessStatusCode();
            item = (await result.Content.ReadFromJsonAsync<CaseView>())!;
        }
        await Act("reply", "We are looking at it");
        await Act("restore", "Thank you, but this is fine");
        Assert.Equal(3, item.Reports);
        Assert.Empty((await reviewer.GetFromJsonAsync<CasePage>($"/api/cases?instance={queue}&status=attention"))!.Items);
        Assert.Equal(cases[0], Assert.Single((await reviewer.GetFromJsonAsync<CasePage>($"/api/cases?instance={queue}&status=closed"))!.Items).Id);
        // Each reporter has a case of their own, with the same answers.
        foreach (var (id, reporter) in cases.Zip(["one", "two", "three"]))
        {
            var own = (await site.Connect(queue + reporter, "support-api", "support").GetFromJsonAsync<CaseView>($"/api/support/cases/{id}"))!;
            Assert.Equal(["We are looking at it", "Thank you, but this is fine"], own.Messages.Skip(1).Select(m => m.Message));
            Assert.Equal(("closed", null), (own.Status, own.Reports));
        }
        var shown = Assert.Single((await member.GetFromJsonAsync<CasePage>("/api/support/cases"))!.Items);
        Assert.Equal("After review, we asked the product to restore your item.", Assert.Single(shown.Messages.Skip(1)).Message);
        Assert.Equal("closed", shown.Status);

        // Each notice finds the one entry it is about, and with it whom to tell.
        await using var db = app.Database();
        var told = await db.Notices.Where(n => n.Instance == queue && n.Topic == "response")
            .Select(n => new { n.CaseId, Audiences = db.Entries.Where(e => e.CaseId == n.CaseId && e.Revision == n.Revision).Select(e => e.Audience).ToList() })
            .ToListAsync();
        Assert.All(told, n => Assert.Single(n.Audiences));
        Assert.Equal(2, told.Count(n => n.CaseId == cases[0] && n.Audiences[0] == "owner"));
        Assert.Equal(6, told.Count(n => n.Audiences[0] == "applicant"));
        // And the reviewer heard of the first report, and that it was hidden.
        Assert.Equal(["routine", "urgent"], await db.Notices.Where(n => n.Instance == queue && n.Topic != "response").Select(n => n.Topic).Order().ToArrayAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Clear_superseded_temporary_hide_without_reversing_a_new_decision(bool newerBlock)
    {
        var queue = "stale-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        using var machine = app.Connect(null);
        using var reviewer = app.Connect("reviewer");
        machine.DefaultRequestHeaders.Add("X-Instance-Key", app.MachineKey);
        async Task<Guid> Report(string subject, string version)
        {
            var notice = new ProductNotice(Guid.NewGuid(), queue + subject, "spam", "An issue", "notice", "42", version, "author", true, null);
            var result = await machine.PostAsJsonAsync($"/internal/support/v1/{queue}/reports", notice);
            result.EnsureSuccessStatusCode();
            return (await result.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
        }
        async Task<HttpResponseMessage> Decide(Guid id, string action) => await reviewer.PostAsJsonAsync($"/api/cases/{id}/actions",
            new CaseAction(Guid.NewGuid(), (await reviewer.GetFromJsonAsync<CaseView>($"/api/cases/{id}"))!.Revision, action, "Reviewed version"));
        var original = await Report("one", "v1");
        await Report("two", "v1");
        await Report("three", "v1");
        var next = await Report("four", "v2");
        Assert.Equal(HttpStatusCode.Conflict, (await Decide(original, "restrict")).StatusCode);
        (await Decide(next, newerBlock ? "restrict" : "restore")).EnsureSuccessStatusCode();
        (await Decide(original, "restore")).EnsureSuccessStatusCode();
        await using var db = app.Database();
        var events = await db.Decisions.Where(d => d.Instance == queue).OrderBy(d => d.Position).Select(d => d.Hidden).ToListAsync();
        Assert.Equal([true, true, newerBlock], events);
        var initial = await db.Cases.Include(c => c.History).SingleAsync(c => c.Id == original);
        var applicant = initial.View(queue + "one", false, false, DateTime.UtcNow);
        Assert.Equal("Reviewed version", applicant.Messages.Last().Message);
        Assert.Equal(newerBlock ? ["hide"] : ["hide", "show"], initial.History.Where(e => e.Audience == "owner").OrderBy(e => e.Revision).Select(e => e.Action));
        Assert.False(await db.Cases.AnyAsync(c => c.Instance == queue && c.Status != "closed"));
    }
}
