using System.Net;
using System.Net.Http.Json;
using Administration.Domain;
using Microsoft.EntityFrameworkCore;

namespace Administration.Tests;

public sealed class RightsTests
{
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
