using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Administration.Application;
using Administration.Domain;
using Administration.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace Administration.Tests;

// An installation whose operator is one person: there is nobody else to decide about that person's own items and appeals.
public sealed class SoleReviewerTests
{
    private static async Task<CaseView> Case(HttpResponseMessage response)
    {
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<CaseView>())!;
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Their_own_item_waits_for_somebody_else_only_where_there_is_somebody(bool sole)
    {
        var queue = "sole-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue, Sole = sole };
        var machine = app.Connect(null);
        machine.DefaultRequestHeaders.Add("X-Instance-Key", app.MachineKey);
        var sent = await machine.PostAsJsonAsync($"/internal/support/v1/{queue}/reports",
            new ProductNotice(Guid.NewGuid(), "member", "spam", "Fake notice", "notice", "42", "v1", "reviewer", true, null));
        sent.EnsureSuccessStatusCode();
        var path = "/api/cases/" + (await sent.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
        var reviewer = app.Connect("reviewer");
        var listed = (await reviewer.GetFromJsonAsync<CasePage>("/api/cases?instance=" + queue))!.Items;
        if (!sole)
        {
            Assert.Empty(listed);
            Assert.Equal(HttpStatusCode.NotFound, (await reviewer.GetAsync(path)).StatusCode);
            return;
        }
        Assert.Contains("restrict", Assert.Single(listed).Actions);
        var current = await Case(await reviewer.GetAsync(path));
        async Task Act(string action) => current = await Case(await reviewer.PostAsJsonAsync(path + "/actions",
            new CaseAction(Guid.NewGuid(), current.Revision, action, "Decision details")));
        await Act("restrict");
        await using (var db = app.Database())
        {
            var ticket = await db.Cases.Include(c => c.History).Include(c => c.Clocks).SingleAsync(c => c.Instance == queue);
            ticket.Act(new(Guid.NewGuid(), ticket.Revision, "appeal", "Please review"), "reviewer", false, false, DateTime.UtcNow, true);
            await db.SaveChangesAsync();
        }
        // Their own decision, and still an answer to the appeal.
        current = await Case(await reviewer.GetAsync(path));
        Assert.Contains("overturn", current.Actions);
        await Act("overturn");
        await using var after = app.Database();
        Assert.Equal([true, false], await after.Decisions.Where(d => d.Instance == queue).OrderBy(d => d.Position).Select(d => d.Hidden).ToListAsync());
    }

    [Fact]
    public void They_restore_an_upheld_item_in_one_step_unless_it_has_to_wait_for_a_date()
    {
        var at = DateTime.UtcNow.AddDays(-2);
        var ticket = new SupportCase
        {
            Instance = "north", Kind = "copyright", Reference = "notice/42", ReceivedAt = at, Status = "closed", ClosedAt = at,
            ItemKind = "notice", ItemId = "42", ItemVersion = "v1", Restriction = true, DecidedBy = "one", Appealed = true
        };
        ticket.Clocks.Add(new CaseClock { Category = "copyright", DueAt = at, ClosedAt = at });
        Assert.Contains("lift-restriction", CaseDuties.Steps(ticket, "one", at, true));
        CaseDuties.Apply(ticket, new(Guid.NewGuid(), 1, "deadline/restoration", "Proposed") { Deadline = at.AddDays(1) }, "one", at, true);
        Assert.DoesNotContain("lift-restriction", CaseDuties.Steps(ticket, "one", at, true));
        ticket.History.Add(new CaseEntry
        {
            CaseId = ticket.Id, RequestId = Guid.NewGuid(), Subject = "one", Action = "deadline/restoration", Revision = 2, Staff = true,
            Message = "Proposed", Audience = "internal", At = at, Fingerprint = ""
        });
        Assert.DoesNotContain("lift-restriction", CaseDuties.Steps(ticket, "one", DateTime.UtcNow));
        CaseDuties.Apply(ticket, new(Guid.NewGuid(), 2, "lift-restriction", "Approved"), "one", DateTime.UtcNow, true);
        Assert.False(ticket.Restriction);
        Assert.Empty(ticket.Pending());

        ticket.Restriction = true;
        CaseDuties.Apply(ticket, new(Guid.NewGuid(), 3, "lift-restriction", "No date to wait for"), "one", DateTime.UtcNow, true);
        Assert.False(ticket.Restriction);
    }

    [Theory]
    [InlineData(new[] { "one" }, true)]
    [InlineData(new[] { "one", "two" }, false)]
    public void The_setting_needs_exactly_one_reviewer_in_all_queues(string[] people, bool fits)
    {
        var settings = new SupportSettings
        {
            Enabled = true, FallbackEmail = "help@example.test", SoleReviewer = true,
            Queues = [.. people.Select(p => new CaseQueue { Id = "queue-" + p, Name = p, Reviewers = [p] })]
        };
        if (fits) settings.Validate(new());
        else Assert.Throws<InvalidOperationException>(() => settings.Validate(new()));
    }
}
