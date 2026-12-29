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
