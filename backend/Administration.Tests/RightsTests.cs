using System.Net;
using System.Net.Http.Json;
using Administration.Domain;
using Microsoft.EntityFrameworkCore;

namespace Administration.Tests;

public sealed class RightsTests
{
    [Fact]
    public async Task A_solo_review_keeps_both_private_checks_and_the_reason_for_an_exclusion()
    {
        var queue = "privacy-" + Guid.NewGuid().ToString("N");
        await using var console = new ConsoleFactory
        {
            UseCases = true, Sole = true, Queue = queue, Settings = new()
            {
                ["Support:Queues:0:Processors:0"] = "service-records",
                ["Support:Queues:0:Processors:1"] = "external-copies"
            }
        };
        using var staff = console.Connect("reviewer");
        await using var members = new ConsoleFactory { Public = true, UseCases = true, Queue = queue, Beside = console };
        using var guest = members.Connect(null);
        var intake = new Intake(queue, "privacy", null, "Correct my details", null, false,
            Guid.NewGuid(), new string('b', 64));
        var ticket = (await (await guest.PostAsJsonAsync("/api/support/cases", intake))
            .Content.ReadFromJsonAsync<CaseView>())!;
        Task<HttpResponseMessage> Send(string action, string reason) => staff.PostAsJsonAsync(
            $"/api/cases/{ticket.Id}/actions", new CaseAction(Guid.NewGuid(), ticket.Revision, action, reason));
        async Task Act(string action, string reason)
        {
            var result = await Send(action, reason);
            result.EnsureSuccessStatusCode();
            ticket = (await result.Content.ReadFromJsonAsync<CaseView>())!;
        }
        await Act("verify", "Verified representative and scope");
        Assert.Equal(HttpStatusCode.Forbidden, (await Send("resolve", "Too early")).StatusCode);
        await Act("confirm/service-records", "Updated in product, record 23");
        Assert.Equal(HttpStatusCode.Forbidden, (await Send("dismiss", "Still too early")).StatusCode);
        await Act("confirm/external-copies", "No external copy contains that field");
        await Act("resolve", "Your correction is complete.");
        Assert.Contains(ticket.Messages, m => m.Message.Contains("No external copy"));
        guest.DefaultRequestHeaders.Add("X-Case-Key", intake.AccessKey);
        var visible = await guest.GetStringAsync($"/api/support/cases/{ticket.Id}");
        Assert.Contains("Your correction is complete.", visible);
        Assert.DoesNotContain("record 23", visible);
        Assert.DoesNotContain("external-copies", visible);
        Assert.DoesNotContain("No external copy", visible);
    }

    [Fact]
    public async Task Incomplete_processor_checks_cannot_be_bypassed_through_dismissal()
    {
        var queue = "privacy-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { Queue = queue, UseCases = true, RequireProcessors = true };
        var staff = app.Connect("reviewer");
        var c = new SupportCase { Instance = queue, Kind = "privacy", Reference = "", ReceivedAt = DateTime.UtcNow };
        c.Route(["privacy"], c.ReceivedAt);
        await using var db = app.Database();
        db.Add(c);
        await db.SaveChangesAsync();
        var path = $"/api/cases/{c.Id}/actions";
        var revision = 1;
        Task<HttpResponseMessage> Send(string action) =>
            staff.PostAsJsonAsync(path, new CaseAction(Guid.NewGuid(), revision, action, "Private reconciliation receipt"));
        async Task<CaseView> Act(string action)
        {
            var response = await Send(action);
            response.EnsureSuccessStatusCode();
            var result = (await response.Content.ReadFromJsonAsync<CaseView>())!;
            revision = result.Revision;
            return result;
        }
        var verified = await Act("verify");
        Assert.Contains("confirm/mail", verified.Actions);
        Assert.DoesNotContain("resolve", verified.Actions);
        Assert.Equal(HttpStatusCode.Forbidden, (await Send("confirm/unknown")).StatusCode);
        Assert.Equal("urgent", (await Act("failed/mail")).Priority);
        Assert.Contains("confirm/mail", (await Act("confirm/backups")).Actions);
        Assert.Equal(HttpStatusCode.Forbidden, (await Send("dismiss")).StatusCode);
        Assert.Contains("resolve", (await Act("confirm/mail")).Actions);
        Assert.Equal("closed", (await Act("resolve")).Status);
        db.ChangeTracker.Clear();
        var saved = await db.Cases.Include(x => x.History).SingleAsync(x => x.Id == c.Id);
        Assert.Single(saved.View(null, false, false, DateTime.UtcNow).Messages);
        Assert.Equal(1, await db.Notices.CountAsync(x => x.CaseId == c.Id && x.Topic == "urgent"));
    }

    [Fact]
    public async Task A_guest_can_correct_contact_or_withdraw_without_closing_parallel_safety_claims()
    {
        await using var app = new ConsoleFactory { Public = true, UseCases = true };
        var guest = app.Connect(null);
        var key = new string('b', 64);
        guest.DefaultRequestHeaders.Add("X-Case-Key", key);
        var input = new Intake("north", "privacy", null, "Correct my details", null, true, Guid.NewGuid(), key);
        var start = (await (await guest.PostAsJsonAsync("/api/support/cases", input)).Content.ReadFromJsonAsync<CaseView>())!;
        var path = $"/api/support/cases/{start.Id}/messages";
        var correction = new CaseAction(Guid.NewGuid(), 1, "correct-contact", "new@example.org");
        var result = (await (await guest.PostAsJsonAsync(path, correction)).Content.ReadFromJsonAsync<CaseView>())!;
        Assert.DoesNotContain(result.Messages, m => m.Message.Contains("new@example.org"));
        await using var db = app.Database();
        Assert.Equal("new@example.org", (await db.Cases.SingleAsync(c => c.Id == start.Id)).Contact);
        var withdrawal = new CaseAction(Guid.NewGuid(), 2, "withdraw", "No longer needed");
        var closed = (await (await guest.PostAsJsonAsync(path, withdrawal)).Content.ReadFromJsonAsync<CaseView>())!;
        Assert.Empty(closed.Actions);
        Assert.Equal("closed", closed.Status);
        var urgent = input with { RequestId = Guid.NewGuid(), Categories = ["threat"] };
        var parallel = (await (await guest.PostAsJsonAsync("/api/support/cases", urgent)).Content.ReadFromJsonAsync<CaseView>())!;
        Assert.DoesNotContain("withdraw", parallel.Actions);
    }
}
