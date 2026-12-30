using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Administration.Domain;
using Administration.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace Administration.Tests;

// The copy of what was reported: kept apart from the conversation, and shown only to a reviewer who asks for it.
public sealed class CopyTests
{
    private static readonly byte[] Png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1];
    private static readonly byte[] Jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 1];
    private static readonly ReportedCopy Copy = new()
    {
        Url = "https://app.example.test/notices/42", Text = "Copied words", Context = "The thread around it",
        Images = [new("image/png", Png)]
    };

    private static ProductNotice Notice(string queue, string reporter, ReportedCopy? copy) =>
        new(Guid.NewGuid(), queue + reporter, "spam", "Fake notice", "notice", "42", "v1", "author", true, null, copy);

    private static async Task<Guid> Sent(HttpResponseMessage response)
    {
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
    }

    [Fact]
    public async Task Only_a_reviewer_who_asks_reads_the_copies_and_each_reading_is_recorded()
    {
        var queue = "copies-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        var machine = app.Connect(null);
        machine.DefaultRequestHeaders.Add("X-Instance-Key", app.MachineKey);
        var reports = $"/internal/support/v1/{queue}/reports";
        var first = Notice(queue, "one", Copy);
        var id = await Sent(await machine.PostAsJsonAsync(reports, first));
        // A repeat of the same report, also one that lost its copy on the way, is the same report.
        Assert.Equal(id, await Sent(await machine.PostAsJsonAsync(reports, first)));
        Assert.Equal(id, await Sent(await machine.PostAsJsonAsync(reports, first with { Copy = null })));
        // The same person reports it again as something urgent: one case, with what they saw both times.
        Assert.Equal(id, await Sent(await machine.PostAsJsonAsync(reports, Notice(queue, "one", Copy with { Text = "Another view" }) with { Category = "unsafe" })));

        var reviewer = app.Connect("reviewer");
        var view = await reviewer.GetStringAsync("/api/cases/" + id);
        Assert.Contains("\"hasCopies\":true", view);
        Assert.DoesNotContain("Copied words", view);
        Assert.DoesNotContain("Copied words", await reviewer.GetStringAsync("/api/cases"));
        Assert.Equal(HttpStatusCode.Forbidden, (await app.Connect("stranger").GetAsync($"/api/cases/{id}/copies")).StatusCode);

        await using var db = app.Database();
        var before = await db.Reads.CountAsync(r => r.Subject == "reviewer" && r.Instance == queue);
        var copies = (await reviewer.GetFromJsonAsync<CopyView[]>($"/api/cases/{id}/copies"))!;
        Assert.Equal(["Copied words", "Another view"], copies.Select(c => c.Copy.Text));
        Assert.Equal(Png, Assert.Single(copies[0].Copy.Images!).Data);
        // Looking again within the hour says nothing new.
        (await reviewer.GetAsync($"/api/cases/{id}/copies")).EnsureSuccessStatusCode();
        Assert.Equal(before + 1, await db.Reads.CountAsync(r => r.Subject == "reviewer" && r.Instance == queue));

        // Neither side of the case sees that there is one.
        var ticket = await db.Cases.Include(c => c.History).Include(c => c.Clocks).SingleAsync(c => c.Id == id);
        Assert.Null(ticket.View("author", false, false, DateTime.UtcNow, true).HasCopies);
        Assert.Null(ticket.View(queue + "one", false, false, DateTime.UtcNow).HasCopies);
    }

    [Fact]
    public async Task A_bug_report_keeps_its_page_log_and_screenshot()
    {
        var queue = "bugs-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        var machine = app.Connect(null);
        machine.DefaultRequestHeaders.Add("X-Instance-Key", app.MachineKey);
        var id = await Sent(await machine.PostAsJsonAsync($"/internal/support/v1/{queue}/bugs", new
        {
            requestId = Guid.NewGuid(), reporter = "member", text = "It stops", version = "1.2.3",
            copy = new ReportedCopy { Path = "/w/team", Browser = "Firefox", Window = "800x600", Language = "de", Log = "one\ntwo", Screenshot = Jpeg }
        }));
        var copy = Assert.Single((await app.Connect("reviewer").GetFromJsonAsync<CopyView[]>($"/api/cases/{id}/copies"))!).Copy;
        Assert.Equal("one\ntwo", copy.Log);
        Assert.Equal(Jpeg, copy.Screenshot);
    }

    [Fact]
    public async Task A_copy_that_breaks_the_limits_is_left_out_and_the_report_still_counts()
    {
        var queue = "limits-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory { UseCases = true, Queue = queue };
        var machine = app.Connect(null);
        machine.DefaultRequestHeaders.Add("X-Instance-Key", app.MachineKey);
        var id = await Sent(await machine.PostAsJsonAsync($"/internal/support/v1/{queue}/reports",
            Notice(queue, "one", Copy with { Images = [new("image/svg+xml", "<svg/>"u8.ToArray())] })));
        var reviewer = app.Connect("reviewer");
        Assert.Contains("\"hasCopies\":false", await reviewer.GetStringAsync("/api/cases/" + id));
        Assert.Empty((await reviewer.GetFromJsonAsync<CopyView[]>($"/api/cases/{id}/copies"))!);
    }

    [Fact]
    public void Limits()
    {
        Assert.True(new ReportedCopy().Valid());
        Assert.True((Copy with { Screenshot = Jpeg }).Valid());
        Assert.True((Copy with { Images = [new("image/webp", [.. "RIFF"u8, 0, 0, 0, 0, .. "WEBPVP8 "u8])] }).Valid());
        Assert.False((Copy with { Text = new string('a', 10_001) }).Valid());
        Assert.False((Copy with { Log = new string('a', 42_001) }).Valid());
        Assert.False((Copy with { Images = [.. Enumerable.Repeat(new ReportedImage("image/png", Png), 5)] }).Valid());
        Assert.False((Copy with { Images = [new("image/png", [.. Png, .. new byte[300 * 1024]])] }).Valid());
        // The declared type has to be the type of the bytes.
        Assert.False((Copy with { Images = [new("image/jpeg", Png)] }).Valid());
        Assert.False((Copy with { Images = [new("text/html", Png)] }).Valid());
        Assert.False((Copy with { Screenshot = Png }).Valid());
        Assert.False((Copy with { Images = [null!] }).Valid());
    }
}
