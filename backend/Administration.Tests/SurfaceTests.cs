using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Administration.Application;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace Administration.Tests;

public sealed class SurfaceTests
{
    // The test server has no ports: the one in the address stands in for the one a request arrived at.
    private sealed class Ports : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use((context, following) =>
            {
                context.Connection.LocalPort = context.Request.Host.Port ?? 80;
                return following(context);
            });
            next(app);
        };
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task The_internal_port_and_the_browsers_port_share_no_address(bool guest)
    {
        await using var app = new ConsoleFactory
        {
            UseCases = true, Public = guest, Settings = new() { ["ADMINISTRATION_INTERNAL_PORT"] = "8081" }
        };
        app.Connect(null).Dispose();
        await using var host = app.WithWebHostBuilder(b => b.ConfigureServices(s => s.AddTransient<IStartupFilter, Ports>()));
        using var client = host.CreateClient();
        async Task<HttpStatusCode> Get(int port, string path)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, $"http://localhost:{port}{path}");
            request.Headers.Add("X-Instance-Key", app.MachineKey);
            return (await client.SendAsync(request)).StatusCode;
        }
        const string feed = "/internal/support/v1/north/decisions?after=0";
        Assert.Equal(HttpStatusCode.NotFound, await Get(8080, feed));
        Assert.Equal(HttpStatusCode.NotFound, await Get(8080, "/INTERNAL/support/v1/north/decisions?after=0"));
        Assert.Equal(guest ? HttpStatusCode.NotFound : HttpStatusCode.OK, await Get(8081, feed));
        Assert.Equal(HttpStatusCode.NotFound, await Get(8080, "/health/ready"));
        Assert.Equal(HttpStatusCode.OK, await Get(8081, "/health/ready"));
        var config = guest ? "/api/support/config" : "/api/config";
        Assert.Equal(HttpStatusCode.OK, await Get(8080, config));
        Assert.Equal(HttpStatusCode.NotFound, await Get(8081, config));
        Assert.Equal(HttpStatusCode.OK, await Get(8080, "/health/live"));
    }

    [Fact]
    public async Task One_file_describes_both_surfaces()
    {
        // The operators' registration with the members' settings beside it.
        static Dictionary<string, string> Settings(string surface) => new()
        {
            ["ADMINISTRATION_SURFACE"] = surface,
            ["Support:PrivacyUrl"] = "https://example.test/privacy",
            ["Support:IntimateImageFollowUpHours"] = "48",
            ["Support:HistoryOnly:0"] = "unlisted",
            // A queue of the console's that the public site doesn't offer.
            ["Support:Queues:1:Id"] = "unlisted",
            ["Support:Queues:1:Name"] = "A private service",
            ["Support:Queues:1:Reviewers:0"] = "reviewer",
            ["Support:Ownership:Origin"] = "https://accounts.example.test",
            ["Support:Ownership:InstanceId"] = "directory",
            // Each surface gets only its own secrets.
            ["Support:Ownership:OwnerKey"] = surface == "support" ? Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)) : ""
        };
        await using var console = new ConsoleFactory { UseCases = true, Settings = Settings("operator") };
        (await console.Connect("reviewer").GetAsync("/api/cases")).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await console.Connect(null).GetAsync("/api/support/config")).StatusCode);
        var policies = (await console.Connect(null).GetFromJsonAsync<JsonElement>("/api/config")).GetProperty("customization").GetProperty("links");
        Assert.Equal(["privacy", "source"], policies.EnumerateObject().Select(link => link.Name));

        await using var members = new ConsoleFactory { UseCases = true, Settings = Settings("support") };
        var guest = members.Connect(null);
        guest.DefaultRequestHeaders.Add("X-Instance-Key", members.MachineKey);
        var config = await guest.GetFromJsonAsync<JsonElement>("/api/support/config");
        var links = config.GetProperty("customization").GetProperty("links");
        Assert.Equal(["privacy", "source"], links.EnumerateObject().Select(link => link.Name));
        Assert.Equal("https://example.test/privacy", links.GetProperty("privacy").GetString());
        Assert.Equal("support", config.GetProperty("signIn").GetProperty("clientId").GetString());
        Assert.Equal("""{"members":true,"fallbackEmail":"operator@example.test","instances":[{"id":"north","name":"Bulletins"}]}""",
            config.GetProperty("settings").GetRawText());
        foreach (var path in new[] { "/api/config", "/api/cases", "/api/instances", "/internal/support/v1/north/decisions?after=0" })
            Assert.Equal(HttpStatusCode.NotFound, (await guest.GetAsync(path)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await members.Connect("reviewer").GetAsync("/api/cases")).StatusCode);
        var kept = members.Services.GetRequiredService<SupportSettings>();
        Assert.True(kept.Public);
        Assert.Equal(48, kept.IntimateImageFollowUpHours);
        Assert.Null(kept.Review);
        Assert.All(kept.Queues, q => Assert.True(q.ServiceKey == null && q.Reviewers.Length == 0 && q.ItemOrigin == null));
        Assert.Empty(members.Services.GetRequiredService<Registration>().Providers);
    }

    [Theory]
    [InlineData("operator", true)]
    [InlineData("members", false)]
    public void A_surface_that_does_not_fit_stops_the_start(string surface, bool guest)
    {
        using var app = new ConsoleFactory { UseCases = true, Public = guest, Settings = new() { ["ADMINISTRATION_SURFACE"] = surface } };
        Assert.Throws<InvalidOperationException>(() => app.CreateClient());
    }

    [Fact]
    public async Task One_address_opens_a_limited_number_of_cases()
    {
        await using var app = new ConsoleFactory { UseCases = true, Public = true };
        var guest = app.Connect(null);
        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i < 21; i++) statuses.Add((await guest.PostAsJsonAsync("/api/support/cases", new { })).StatusCode);
        Assert.DoesNotContain(HttpStatusCode.TooManyRequests, statuses.Take(20));
        Assert.Equal(HttpStatusCode.TooManyRequests, statuses[20]);
        // Reading and answering stay open.
        Assert.Equal(HttpStatusCode.OK, (await guest.GetAsync("/api/support/config")).StatusCode);
    }

    [Fact]
    public void Addresses_inside_the_cluster_need_their_own_setting()
    {
        static Registration At(string authority, bool inside) => new()
        {
            Authority = authority, SourceUrl = "https://source.example.test", AllowPrivateHttp = inside,
            Providers = [new() { Id = "north", Name = "North", Origin = "http://north.north.svc", ManifestSha256 = new string('a', 64),
                SigningKey = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)), Grants = [new() { Subject = "one", Permissions = ["a.read"] }] }]
        };
        At("https://login.example.test", true).Validate(false);
        Assert.Throws<InvalidOperationException>(() => At("https://login.example.test", false).Validate(false));
        // People's browsers go to the issuer: that one stays HTTPS.
        Assert.Throws<InvalidOperationException>(() => At("http://login.example.test", true).Validate(false));
    }

    [Theory]
    [InlineData(4)]
    [InlineData(1441)]
    public void A_sign_in_counts_as_recent_for_a_day_at_most(int minutes)
    {
        static Registration Lasting(int minutes) => new()
        {
            Authority = "https://login.example.test", SourceUrl = "https://source.example.test", RecentSignInMinutes = minutes
        };
        Lasting(720).Validate(false);
        Assert.Throws<InvalidOperationException>(() => Lasting(minutes).Validate(false));
        // Nobody changes anything on the public surface as an operator.
        Assert.Equal(15, Lasting(720).ForMembers().RecentSignInMinutes);
    }
}
