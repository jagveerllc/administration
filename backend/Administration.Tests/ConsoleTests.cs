using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Administration.Domain;
using Administration.Application;
using Administration.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace Administration.Tests;

public sealed class ConsoleTests
{
    private const string North = "/api/instances/north/resources/bulletins";
    private const string Pin = North + "/actions/pin";
    private static ReviewedChange NewChange(ConsoleFactory app) => new("42", "v1", "Editorial pick", Guid.NewGuid(),
        ManifestReader.Digest(app.Provider.ManifestBytes("north")));

    [Fact]
    public async Task Public_configuration_has_no_private_registration_data()
    {
        await using var app = new ConsoleFactory();
        var client = app.Connect(null);
        var text = await client.GetStringAsync("/api/config");
        var config = JsonDocument.Parse(text).RootElement;
        Assert.Equal("Administration", config.GetProperty("app").GetProperty("name").GetString());
        Assert.NotEqual("", config.GetProperty("app").GetProperty("version").GetString());
        Assert.Equal(ConsoleFactory.Issuer, config.GetProperty("signIn").GetProperty("authority").GetString());
        Assert.Equal("administrator", config.GetProperty("signIn").GetProperty("clientId").GetString());
        // As in every app: the shared frame of the web apps reads it.
        var customization = config.GetProperty("customization");
        Assert.Equal(1, customization.GetProperty("version").GetInt32());
        Assert.Equal("administration", customization.GetProperty("instance").GetProperty("productId").GetString());
        Assert.Equal(["source"], customization.GetProperty("links").EnumerateObject().Select(link => link.Name));
        Assert.Equal("""{"requiredAcr":"2","casesEnabled":false}""", config.GetProperty("settings").GetRawText());
        Assert.DoesNotContain("north", text);
        Assert.DoesNotContain("editor", text);
        Assert.DoesNotContain("signingKey", text);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/instances")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/internal/administration/v1/manifest")).StatusCode);
    }

    [Fact]
    public async Task Customer_bearers_and_unassigned_subjects_are_not_operators()
    {
        await using var app = new ConsoleFactory();
        Assert.Equal(HttpStatusCode.Unauthorized, (await app.Connect(audience: "customer").GetAsync(North)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await app.Connect(audience: "administration-api/").GetAsync(North)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await app.Connect(issuer: "https://example.org").GetAsync(North)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await app.Connect(type: "ID").GetAsync(North)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await app.Connect(azp: "support").GetAsync(North)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await app.Connect(acr: "1").GetAsync(North)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await app.Connect("visitor").GetAsync(North)).StatusCode);
        Assert.Equal(0, app.Provider.Calls);
    }

    [Fact]
    public async Task Two_instances_same_item_different_grants()
    {
        await using var app = new ConsoleFactory();
        var client = app.Connect();
        foreach (var id in new[] { "north", "south" })
        {
            var root = "/api/instances/" + id;
            var manifest = await client.GetFromJsonAsync<ApprovedManifest>(root + "/manifest");
            Assert.Equal(ManifestReader.Digest(app.Provider.ManifestBytes(id)), manifest!.ManifestSha256);
            var page = await client.GetFromJsonAsync<ItemPage>(root + "/resources/bulletins?q=hello");
            var item = Assert.Single(page!.Items);
            Assert.Equal(id, item.Values["heading"]);
            Assert.Equal(id == "north", item.Actions.Contains("pin"));
            Assert.Equal(id == "north", manifest!.Resources.Single().Actions.Length > 0);
        }
        var reader = app.Connect("reader");
        Assert.DoesNotContain("south", await reader.GetStringAsync("/api/instances"));
        Assert.Empty(Assert.Single((await reader.GetFromJsonAsync<ItemPage>(North))!.Items).Actions);
        Assert.Equal(HttpStatusCode.NotFound, (await reader.GetAsync("/api/instances/south/manifest")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await reader.PostAsJsonAsync(Pin, NewChange(app))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsJsonAsync(Pin.Replace("north", "south"), NewChange(app))).StatusCode);
        Assert.Equal(0, app.Provider.Posts);
    }

    [Fact]
    public async Task A_resource_keeps_its_heading_and_tabs_and_lists_one_of_them()
    {
        await using var app = new ConsoleFactory();
        var client = app.Connect();
        var resource = Assert.Single((await client.GetFromJsonAsync<ApprovedManifest>("/api/instances/north/manifest"))!.Resources);
        Assert.Equal("Community", resource.Group);
        Assert.Equal([("current", true), ("past", false)], resource.Views!.Select(v => (v.Id, v.Queue)));
        Assert.Equal("approve", Assert.Single(resource.Actions).Kind);
        (await client.GetAsync(North + "?q=a%26b&view=past&cursor=2")).EnsureSuccessStatusCode();
        Assert.Equal("?q=a%26b&view=past&cursor=2", app.Provider.Query);
        (await client.GetAsync(North)).EnsureSuccessStatusCode();
        Assert.Equal("?q=", app.Provider.Query);
        foreach (var view in new[] { "future", "", "past%26q%3Db", "PAST" })
            Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync(North + "?view=" + view)).StatusCode);
        Assert.Equal("?q=", app.Provider.Query);
    }

    [Fact]
    public async Task Only_current_approved_contracts_may_be_used()
    {
        await using var app = new ConsoleFactory();
        var client = app.Connect();
        var stale = NewChange(app) with { ManifestSha256 = new string('0', 64) };
        var outdated = await client.PostAsJsonAsync(Pin, stale);
        Assert.Equal(HttpStatusCode.Conflict, outdated.StatusCode);
        Assert.Contains("stale-manifest", await outdated.Content.ReadAsStringAsync());
        Assert.Equal(0, app.Provider.Calls);
        var reviewed = NewChange(app);
        app.Provider.Altered = true;
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await client.PostAsJsonAsync(Pin, reviewed)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync(North.Replace("north", "south"))).StatusCode);
        app.Provider.Altered = false;
        app.Provider.ExtraValue = true;
        var result = await client.GetAsync(North);
        Assert.Equal(HttpStatusCode.BadGateway, result.StatusCode);
        Assert.DoesNotContain("not in contract", await result.Content.ReadAsStringAsync());
        Assert.Equal(0, app.Provider.Posts);
    }

    [Fact]
    public async Task Validate_intent_before_dispatch_and_record_stale_decisions()
    {
        await using var app = new ConsoleFactory();
        var change = NewChange(app);
        Assert.Equal(HttpStatusCode.Forbidden, (await app.Connect(age: null).PostAsJsonAsync(Pin, change)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await app.Connect(age: -120).PostAsJsonAsync(Pin, change)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await app.Connect(age: 901).PostAsJsonAsync(Pin, change)).StatusCode);
        await using (var longer = new ConsoleFactory { Settings = new() { ["Administration:RecentSignInMinutes"] = "720" } })
        {
            Assert.Equal(HttpStatusCode.OK, (await longer.Connect(age: 43100).PostAsJsonAsync(Pin, NewChange(longer))).StatusCode);
            Assert.Equal(HttpStatusCode.Forbidden, (await longer.Connect(age: 43300).PostAsJsonAsync(Pin, NewChange(longer))).StatusCode);
        }
        var client = app.Connect();
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync(Pin, change with { Reason = " " })).StatusCode);
        Assert.Equal(0, app.Provider.Posts);
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsJsonAsync(Pin, change with { Revision = "old" })).StatusCode);
        await using var db = app.Database();
        Assert.Equal("item-changed", (await db.Commands.SingleAsync(c => c.RequestId == change.RequestId)).Rejected);
    }

    [Fact]
    public async Task Lost_response_reuses_provider_receipt_and_refuses_changed_intent()
    {
        await using var app = new ConsoleFactory();
        var client = app.Connect();
        var change = NewChange(app);
        app.Provider.LoseReply = true;
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await client.PostAsJsonAsync(Pin, change)).StatusCode);
        await using var db = app.Database();
        Assert.Null((await db.Commands.AsNoTracking().SingleAsync(c => c.RequestId == change.RequestId)).CompletedAt);
        app.Provider.LoseReply = false;
        for (var i = 0; i < 2; i++)
        {
            var response = await client.PostAsJsonAsync(Pin, change);
            response.EnsureSuccessStatusCode();
            Assert.Equal("v2", (await response.Content.ReadFromJsonAsync<Receipt>())!.Revision);
        }
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsJsonAsync(Pin, change with { ItemId = "77" })).StatusCode);
        Assert.Equal(2, app.Provider.Posts);
        Assert.Single(app.Provider.Results);
        Assert.Equal("v2", (await db.Commands.SingleAsync(c => c.RequestId == change.RequestId)).AppliedRevision);
    }
}
