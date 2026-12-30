using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Administration.Domain;
using Administration.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.EntityFrameworkCore;

namespace Administration.Tests;

public sealed class ItemVerificationTests
{
    private sealed class Product(string queue, string id) : HttpMessageHandler
    {
        public string Key { get; set; } = "";
        public string Author { get; set; } = "publisher";
        public string Version { get; set; } = "v1";
        public int Calls { get; set; }
        public bool Sole { get; init; }
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++;
            Assert.Equal($"https://items.example.test/internal/support/v1/{queue}/verify-item", request.RequestUri?.AbsoluteUri);
            Assert.Equal(Key, Assert.Single(request.Headers.GetValues("X-Instance-Key")));
            var data = await request.Content!.ReadFromJsonAsync<JsonElement>(ct);
            // Products refuse a field they don't know, and only a single reviewer needs this one.
            Assert.Equal(Sole ? 4 : 3, data.EnumerateObject().Count());
            if (Sole) Assert.True(data.GetProperty("sole").GetBoolean());
            Assert.Equal("notice", data.GetProperty("kind").GetString());
            Assert.Equal(id, data.GetProperty("itemId").GetString());
            Assert.Equal("reviewer", data.GetProperty("reviewer").GetString());
            return new(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new { kind = "notice", itemId = id, version = Version, author = Author })
            };
        }
    }

    [Fact]
    public async Task An_untrusted_reference_needs_a_product_fact_and_a_fresh_check_before_restriction()
    {
        var queue = "link-" + Guid.NewGuid().ToString("N");
        var id = Guid.NewGuid().ToString();
        using var product = new Product(queue, id);
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue, Items = product };
        product.Key = app.MachineKey;
        var reviewer = app.Connect("reviewer");
        await using var db = app.Database();
        var ticket = new SupportCase
        {
            Instance = queue, Kind = "report", Reference = "sensitive statement", ReceivedAt = DateTime.UtcNow
        };
        ticket.Route(["report"], ticket.ReceivedAt);
        db.Cases.Add(ticket);
        db.Cases.Add(new SupportCase
        {
            Instance = queue, Kind = "report", Reference = "old report", ReceivedAt = ticket.ReceivedAt.AddTicks(100),
            ItemId = id, ItemKind = "notice", ItemVersion = "v0", Status = "closed"
        });
        await db.SaveChangesAsync();
        var path = $"/api/cases/{ticket.Id}/actions";
        var link = new CaseAction(Guid.NewGuid(), 1, "link-item", "Checked reference") { ItemKind = "notice", ItemId = id };
        Assert.Equal(HttpStatusCode.NotFound, (await app.Connect("reader").PostAsJsonAsync(path, link)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await reviewer.PostAsJsonAsync(path, link with { ItemKind = "other" })).StatusCode);
        Assert.Equal(0, product.Calls);
        var response = await reviewer.PostAsJsonAsync(path, link);
        response.EnsureSuccessStatusCode();
        (await reviewer.PostAsJsonAsync(path, link)).EnsureSuccessStatusCode();
        Assert.Equal(1, product.Calls);
        Assert.False(await db.Decisions.AnyAsync(d => d.CaseId == ticket.Id));
        product.Version = "changed";
        var restrict = new CaseAction(Guid.NewGuid(), 2, "restrict", "Policy reason");
        Assert.Equal(HttpStatusCode.Conflict, (await reviewer.PostAsJsonAsync(path, restrict)).StatusCode);
        product.Version = "v1";
        (await reviewer.PostAsJsonAsync(path, restrict)).EnsureSuccessStatusCode();
        Assert.True((await db.Decisions.SingleAsync(d => d.CaseId == ticket.Id)).Hidden);
        db.ChangeTracker.Clear();
        var saved = await db.Cases.Include(c => c.History).SingleAsync(c => c.Id == ticket.Id);
        var view = saved.View("publisher", false, false, DateTime.UtcNow, true);
        Assert.Equal("notice/" + id, view.Reference);
        Assert.Equal("Policy reason", Assert.Single(view.Messages).Message);
        Assert.Null(view.Messages[0].Revision);
        Assert.Null(view.Messages[0].Audience);
        var staff = saved.View("reviewer", true, false, DateTime.UtcNow);
        Assert.Equal("owner", staff.Messages.Last().Audience);
        Assert.Equal(3, staff.Messages.Last().Revision);
    }

    [Fact]
    public async Task Guest_follow_up_survives_replay_restriction_and_appeal_until_every_duty_is_done()
    {
        var queue = "follow-" + Guid.NewGuid().ToString("N");
        var id = Guid.NewGuid().ToString();
        using var product = new Product(queue, id) { Sole = true };
        var settings = new Dictionary<string, string> { ["Support:IntimateImageFollowUpHours"] = "48" };
        await using var app = new ConsoleFactory { Queue = queue, UseCases = true, Items = product, Sole = true, Settings = settings };
        await using var site = new ConsoleFactory { Queue = queue, UseCases = true, Public = true, Beside = app, Settings = settings };
        product.Key = app.MachineKey;
        using var staff = app.Connect("reviewer");
        using var guest = site.Connect(null);
        using var owner = site.Connect(product.Author, "support-api", "support");
        const string inbox = "/api/support/cases";
        var input = new Intake(queue, "report", null, "Please help", "guest@example.test", false, Guid.NewGuid(),
            new string('A', 64), ["intimate-imagery", "intimate-imagery"]);
        static async Task<CaseView> Result(HttpResponseMessage response)
        {
            response.EnsureSuccessStatusCode();
            return (await response.Content.ReadFromJsonAsync<CaseView>())!;
        }
        var submitted = await Result(await guest.PostAsJsonAsync(inbox, input));
        Assert.Equal(submitted.Id, (await Result(await guest.PostAsJsonAsync(inbox, input))).Id);
        Assert.Null(submitted.Duties);
        Assert.Equal(submitted.ReceivedAt.AddHours(1), submitted.DueAt);
        var receipt = inbox + "/" + submitted.Id;
        guest.DefaultRequestHeaders.Add("X-Case-Key", input.AccessKey);
        var path = "/api/cases/" + submitted.Id;
        async Task<CaseView[]> List(string status) =>
            (await staff.GetFromJsonAsync<CasePage>($"/api/cases?instance={queue}&status={status}"))!.Items;
        var view = Assert.Single(await List("attention"));
        Assert.Equal(input.Contact, view.Contact);
        Assert.Equal(["copies", "notice", "removal"], view.Duties!.Select(d => d.Duty).Order());
        Assert.All(view.Duties!, d => Assert.Equal(view.ReceivedAt.AddHours(48), d.DueAt));
        await using var db = app.Database();
        Assert.False(await db.Decisions.AnyAsync(d => d.CaseId == view.Id));
        var alerts = CaseMaintenance.Unacknowledged(db, [queue]);
        Assert.Equal("urgent", (await alerts.SingleAsync()).Topic);
        async Task Act(string action, string message) =>
            view = await Result(await staff.PostAsJsonAsync(path + "/actions", new CaseAction(Guid.NewGuid(), view.Revision, action, message)));
        Assert.DoesNotContain("assign", view.Actions);
        await Act("note", "Review today");
        Assert.False(await alerts.AnyAsync());
        var link = new CaseAction(Guid.NewGuid(), view.Revision, "link-item", "Verified") { ItemKind = "notice", ItemId = id };
        view = await Result(await staff.PostAsJsonAsync(path + "/actions", link));
        await Act("restrict", "Policy decision");
        view = await Result(await owner.PostAsJsonAsync(receipt + "/messages", new CaseAction(Guid.NewGuid(), view.Revision, "appeal", "Review again")));
        await Act("uphold", "Reviewed");
        Assert.Equal("closed", view.Status);
        Assert.Empty(await List("open"));
        Assert.Equal(view.Id, Assert.Single(await List("attention")).Id);
        var earlier = DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.AddDays(-3).ToUnixTimeSeconds());
        var correction = new CaseAction(Guid.NewGuid(), view.Revision, "earlier-receipt", "Original email") { Deadline = earlier };
        Assert.Equal(HttpStatusCode.NotFound, (await guest.PostAsJsonAsync(receipt + "/messages", correction)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await staff.PostAsJsonAsync(path + "/actions", correction with { Deadline = DateTimeOffset.UtcNow })).StatusCode);
        view = await Result(await staff.PostAsJsonAsync(path + "/actions", correction));
        Assert.Equal(view.Revision, (await Result(await staff.PostAsJsonAsync(path + "/actions", correction))).Revision);
        Assert.Equal(earlier.UtcDateTime.AddHours(48), view.DueAt);
        Assert.All(view.Duties!, d => Assert.Equal(view.DueAt, d.DueAt));
        Assert.Contains(view.Messages, m => m.Audience == "internal" && m.Message.Contains("Original email"));
        var later = correction with { RequestId = Guid.NewGuid(), Revision = view.Revision, Deadline = earlier.AddHours(1) };
        Assert.Equal(HttpStatusCode.BadRequest, (await staff.PostAsJsonAsync(path + "/actions", later)).StatusCode);
        var service = app.Services.GetRequiredService<CaseMaintenance>();
        await service.Process(default);
        await service.Process(default);
        Assert.Equal(["overdue-duty-copies", "overdue-duty-notice", "overdue-duty-removal"],
            await alerts.OrderBy(n => n.Topic).Select(n => n.Topic).ToArrayAsync());
        view = Assert.Single(await List("attention"));
        await Act("note", "Following up");
        Assert.False(await alerts.AnyAsync());
        var removal = new CaseAction(Guid.NewGuid(), view.Revision, "complete/removal", "Checked playback, links, files and previews");
        Assert.Equal(HttpStatusCode.BadRequest, (await staff.PostAsJsonAsync(path + "/actions", removal)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await staff.PostAsJsonAsync(path + "/actions", removal with { RemovalOutcome = "unknown" })).StatusCode);
        removal = removal with { RemovalOutcome = "serving-checked" };
        view = await Result(await staff.PostAsJsonAsync(path + "/actions", removal));
        Assert.Equal(view.Revision, (await Result(await staff.PostAsJsonAsync(path + "/actions", removal))).Revision);
        Assert.Contains(view.Messages, m => m.Audience == "internal" && m.Message.Contains("[serving-checked]"));
        await Act("complete/copies", "No other copies found");
        Assert.Equal("notice", Assert.Single(Assert.Single(await List("attention")).Duties!).Duty);
        await Act("complete/notice", "Contacted guest manually");
        Assert.Empty(await List("attention"));
        Assert.Equal(view.Id, Assert.Single(await List("closed")).Id);
        var publicView = (await guest.GetFromJsonAsync<CaseView>(receipt))!;
        Assert.Equal(view.ReceivedAt, publicView.ReceivedAt);
        Assert.Null(publicView.DueAt);
        Assert.Null(publicView.Duties);
        Assert.Equal(input.Details, Assert.Single(publicView.Messages).Message);
    }

    [Theory]
    [InlineData("reviewer")]
    [InlineData("workspace/team")]
    public async Task The_only_reviewer_can_link_and_restrict_their_own_items(string author)
    {
        var queue = "sole-" + Guid.NewGuid().ToString("N");
        var id = Guid.NewGuid().ToString();
        using var product = new Product(queue, id) { Author = author, Sole = true };
        // Nobody is asked whether the reviewer is independent of the team: there is no one else to decide.
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue, Items = product, Sole = true };
        product.Key = app.MachineKey;
        var reviewer = app.Connect("reviewer");
        await using var db = app.Database();
        var ticket = new SupportCase { Instance = queue, Kind = "report", Reference = "a link", ReceivedAt = DateTime.UtcNow };
        ticket.Route(["report"], ticket.ReceivedAt);
        db.Cases.Add(ticket);
        await db.SaveChangesAsync();
        var path = $"/api/cases/{ticket.Id}/actions";
        (await reviewer.PostAsJsonAsync(path, new CaseAction(Guid.NewGuid(), 1, "link-item", "Checked") { ItemKind = "notice", ItemId = id }))
            .EnsureSuccessStatusCode();
        (await reviewer.PostAsJsonAsync(path, new CaseAction(Guid.NewGuid(), 2, "restrict", "Policy reason"))).EnsureSuccessStatusCode();
        Assert.True((await db.Decisions.SingleAsync(d => d.CaseId == ticket.Id)).Hidden);
    }

    private sealed class Directory : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var data = await request.Content!.ReadFromJsonAsync<JsonElement>(ct);
            return new(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new { independent = data.GetProperty("subject").GetString() == "reviewer" })
            };
        }
    }

    [Fact]
    public async Task Signed_in_applicant_cannot_be_bound_to_their_own_workspace()
    {
        var queue = "own-" + Guid.NewGuid().ToString("N");
        var id = Guid.NewGuid().ToString();
        using var product = new Product(queue, id) { Author = "workspace/team" };
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue, Items = product, Membership = new Directory() };
        product.Key = app.MachineKey;
        var reviewer = app.Connect("reviewer");
        await using var db = app.Database();
        var ticket = new SupportCase
        {
            Instance = queue, Kind = "report", Reference = "claim", Applicant = "member", ReceivedAt = DateTime.UtcNow
        };
        db.Cases.Add(ticket);
        await db.SaveChangesAsync();
        var link = new CaseAction(Guid.NewGuid(), 1, "link-item", "Verified") { ItemKind = "notice", ItemId = id };
        var response = await reviewer.PostAsJsonAsync($"/api/cases/{ticket.Id}/actions", link);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Null((await db.Cases.AsNoTracking().SingleAsync(c => c.Id == ticket.Id)).ItemId);
    }

    [Fact]
    public async Task Outstanding_duties_survive_closure_and_restoration_needs_an_independent_specialist()
    {
        var queue = "duties-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        var reviewer = app.Connect("reviewer");
        var deputy = app.Connect("deputy");
        await using var db = app.Database();
        var ticket = new SupportCase
        {
            Instance = queue, Kind = "copyright", Reference = "restricted", ItemKind = "notice",
            ItemId = Guid.NewGuid().ToString(), ItemVersion = "v1", Owner = "maker",
            ReceivedAt = DateTime.UtcNow.AddMinutes(-3)
        };
        ticket.Route(["copyright"], ticket.ReceivedAt);
        db.Cases.Add(ticket);
        await db.SaveChangesAsync();
        var path = $"/api/cases/{ticket.Id}/actions";
        int revision = 1;
        async Task<CaseView> Act(HttpClient actor, string action, DateTimeOffset? deadline = null)
        {
            var reply = await actor.PostAsJsonAsync(path, new CaseAction(Guid.NewGuid(), revision, action, "Verified evidence")
            { Deadline = deadline });
            reply.EnsureSuccessStatusCode();
            var result = (await reply.Content.ReadFromJsonAsync<CaseView>())!;
            revision = result.Revision;
            return result;
        }
        var notice = DateTimeOffset.UtcNow.AddDays(1);
        await Act(reviewer, "deadline/notice", notice);
        var closed = await Act(reviewer, "restrict");
        Assert.Equal("closed", closed.Status);
        Assert.Equal("notice", Assert.Single(closed.Duties!).Duty);
        var proposed = await Act(reviewer, "deadline/restoration", DateTimeOffset.UtcNow.AddMinutes(-1));
        Assert.DoesNotContain("lift-restriction", proposed.Actions);
        var outcome = await Act(deputy, "lift-restriction");
        Assert.Single(outcome.Duties!);
        Assert.False((await db.Decisions.Where(d => d.CaseId == ticket.Id).OrderBy(d => d.Position).LastAsync()).Hidden);
        Assert.Null((await Act(deputy, "complete/notice")).DueAt);
        await using var scope = app.Services.CreateAsyncScope();
        var desk = scope.ServiceProvider.GetRequiredService<CaseDesk>();
        var history = await desk.Read(ticket.Id, new Viewer("maker", null), default);
        Assert.Null(history.Duties);
        Assert.DoesNotContain("appeal", history.Actions);
        Assert.Equal(2, history.Messages.Length);
    }
}
