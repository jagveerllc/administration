using Administration.Application;
using Administration.Domain;
using Administration.Infrastructure;
using System.Text;
using System.Security.Cryptography;

namespace Administration.Tests;

public sealed class RegistryTests
{
    private static Provider Entry(string id, string? origin = null, string? key = null, string[]? permissions = null) =>
        new()
        {
            Id = id, Name = id, Origin = origin ?? $"https://{id}.example.test",
            SigningKey = key ?? Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
            Grants = [new Grant { Subject = "operator", Permissions = permissions ?? ["notices.read"] }],
            ManifestSha256 = new string('f', 64)
        };

    private static Registration Setup(params Provider[] providers) => new()
    {
        Authority = "https://accounts.example.test/realm", SourceUrl = "https://example.test/source",
        Providers = providers
    };

    [Fact]
    public void Cannot_share_credentials_origins_or_ids()
    {
        var a = Entry("north");
        Setup(a, Entry("south")).Validate(false);
        foreach (var duplicate in new[] { Entry("north"), Entry("south", a.Origin), Entry("south", key: a.SigningKey) })
            Assert.Throws<InvalidOperationException>(() => Setup(a, duplicate).Validate(false));
    }

    [Theory]
    [InlineData("https://host/path")]
    [InlineData("https://user@host")]
    [InlineData("https://host?foo=bar")]
    [InlineData("http://localhost:3000")]
    [InlineData("http://remote")]
    [InlineData("file:///tmp")]
    public void Reject_unsafe_destination(string origin) =>
        Assert.Throws<InvalidOperationException>(() => Setup(Entry("north", origin)).Validate(false));

    [Fact]
    public void Require_explicit_read_and_no_wildcards_or_weak_keys()
    {
        foreach (var invalid in new[] { Entry("north", permissions: ["notices.pin"]),
                     Entry("north", permissions: ["notices.read", "notices.*"]),
                     Entry("north", permissions: ["notices.read", "notices.read"]),
                     Entry("north", key: Convert.ToBase64String(RandomNumberGenerator.GetBytes(31))) })
            Assert.Throws<InvalidOperationException>(() => Setup(invalid).Validate(false));
    }

    [Fact]
    public async Task Retiring_an_instance_removes_discovery_and_access()
    {
        var registry = Setup(Entry("north"));
        registry.Validate(false);
        var actor = new Actor("operator", null);
        var list = await new ListInstances(registry).Handle(new Instances(actor), default);
        Assert.Equal("north", Assert.Single(list).Id);
        var operations = new Operations(registry, null!, null!, TimeProvider.System, new ChangeValidator());
        var rejection = await Assert.ThrowsAsync<Rejection>(() => operations.Handle(new Discover(actor, "south"), default));
        Assert.Equal(404, rejection.Status);
    }

    [Theory]
    [InlineData("1.0")]
    [InlineData("1e0")]
    [InlineData("\"1\"")]
    [InlineData("1,\"version\":1")]
    [InlineData("1,\"template\":\"run\"")]
    public void Offline_and_runtime_readers_reject_ambiguous_wire_versions(string version)
    {
        using var fixture = new BulletinProvider();
        var text = Encoding.UTF8.GetString(fixture.ManifestBytes("north"));
        var malformed = text.Replace("\"version\":1", "\"version\":" + version);
        Assert.Throws<Rejection>(() => ManifestReader.Read(Encoding.UTF8.GetBytes(malformed), "north"));
    }

    [Fact]
    public void Malformed_or_executable_fields_fail_validation()
    {
        var resource = new Resource("notices", "Notices", "", [new Column("title", "Title")],
            [new Operation("pin", "Pin", "", true)]);
        foreach (var bad in new[] { resource with { Id = "../../api" }, resource with { Columns = [new("constructor", "Name")] },
                     resource with { Actions = [new("read", "Read", "", false)] },
                     resource with { Columns = [new("name", "Name"), new("name", "Other")] },
                     resource with { Columns = [new("name", "Name"), new("page", "Page", "html")] },
                     resource with { Group = " " },
                     resource with { Actions = [new("pin", "Pin", "", true, Kind: "purge")] },
                     resource with { Views = [] }, resource with { Views = [new("one", "One")] },
                     resource with { Views = [new("one", "One"), new("one", "Two")] },
                     resource with { Views = [new("one", "One"), new("../two", "Two")] },
                     resource with { Views = [.. Enumerable.Range(1, 7).Select(i => new ResourceView("v" + i, "View"))] } })
            Assert.Throws<Rejection>(() => new Manifest(1, "north", [bad]).Validate("north"));
        foreach (var good in new[] { resource, resource with { Group = "Editorial", Views = [new("one", "One", Queue: true), new("two", "Two")] },
                     resource with { Columns = [new("name", "Name"), new("page", "Page", "link")] },
                     resource with { Actions = [new("add", "Add", "", true, Kind: "create"), new("drop", "Drop", "", true, Kind: "remove")] } })
            new Manifest(1, "north", [good]).Validate("north");
        Assert.Throws<Rejection>(() => new Manifest(2, "north", [resource]).Validate("north"));
        Assert.Throws<Rejection>(() => new Manifest(1, "south", [resource]).Validate("north"));
    }
}
