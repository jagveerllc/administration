using System.Net;
using System.Net.Http.Json;
using Administration.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace Administration.Tests;

public sealed class StagingTests
{
    private static string[] Workers(ConsoleFactory app) => app.Services.GetServices<IHostedService>()
        .Select(service => service.GetType().Name).Where(name => name is "CaseWorker" or "ReceiptWorker").Order().ToArray();

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Staged_origins_allow_readiness_without_processing_cases_or_feeds(bool guest)
    {
        var queue = "paused-" + Guid.NewGuid().ToString("N");
        await using var app = new ConsoleFactory
        {
            Staged = "true", Public = guest, Queue = queue, UseCases = true,
            Receipts = guest ? null : new HttpClientHandler(), PollReceipts = !guest
        };
        using var client = app.Connect(guest ? null : "reviewer");
        Assert.Empty(Workers(app));
        await using var db = app.Database();
        var overdue = DateTime.UtcNow.AddDays(-3);
        db.Cases.Add(new SupportCase
        {
            Instance = queue, Kind = "privacy", Reference = "synthetic", ReceivedAt = overdue,
            DueAt = overdue, Clocks = { new CaseClock { Category = "privacy", DueAt = overdue } }
        });
        await db.SaveChangesAsync();
        foreach (var path in new[] { "/health/live", "/health/ready", guest ? "/api/support/config" : "/api/config" })
        {
            using var response = await client.GetAsync(path);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("true", response.Headers.GetValues("X-Administration-Staged").Single());
        }
        foreach (var path in new[] { "/api/cases", "/api/instances", "/api/support/cases",
            $"/internal/support/v1/{queue}/decisions?after=0", "/api/config/extra" })
            Assert.Equal(HttpStatusCode.ServiceUnavailable, (await client.GetAsync(path)).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await client.PostAsJsonAsync("/api/support/cases", new { })).StatusCode);
        var ticket = await db.Cases.AsNoTracking().Include(c => c.Clocks).SingleAsync(c => c.Instance == queue);
        Assert.Null(Assert.Single(ticket.Clocks).AlertedAt);
        Assert.Empty(await db.Notices.Where(n => n.Instance == queue).ToListAsync());
    }

    [Fact]
    public async Task Only_an_active_release_starts_both_workers()
    {
        await using var active = new ConsoleFactory
        {
            Staged = "false", UseCases = true, Receipts = new HttpClientHandler(), PollReceipts = true
        };
        Assert.Equal(new[] { "CaseWorker", "ReceiptWorker" }, Workers(active));
        await using var invalid = new ConsoleFactory { Staged = "tru" };
        Assert.Throws<InvalidOperationException>(() => invalid.CreateClient());
    }
}
