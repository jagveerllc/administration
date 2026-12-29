using System.Security.Cryptography;
using Administration.Application;

namespace Administration.Tests;

public sealed class DispatchSettingsTests
{
    private const string Relay = "https://relay.example.test/dispatch";
    private const string Directory = "https://accounts.example.test";
    private static string Key(int size = 32) => Convert.ToBase64String(RandomNumberGenerator.GetBytes(size));

    private static SupportSettings Private(string? url = null, string? dispatch = null, int? days = null,
        string? reviewer = null, string? service = null) => new()
    {
        Enabled = true, FallbackEmail = "help@example.test",
        DispatchUrl = url, DispatchKey = dispatch, RetentionDays = days,
        Review = reviewer == null ? null : new(Directory, "directory", reviewer),
        Queues = [new() { Id = "north", Name = "North", Reviewers = ["reviewer"], ServiceKey = service }]
    };

    private static SupportSettings Public(string owner) => new()
    {
        Enabled = true, Public = true, FallbackEmail = "help@example.test",
        MemberClientId = "member", Ownership = new(Directory, "directory", owner),
        Queues = [new() { Id = "north", Name = "North" }]
    };

    [Fact]
    public void Retention_requires_a_complete_dispatch_configuration()
    {
        Private().Validate(new());
        Private(Relay, Key()).Validate(new());
        Private(Relay, Key(), 90, Key(64), Key()).Validate(new());
        Public(Key(64)).Validate(new());
        Assert.Throws<InvalidOperationException>(() => Private(days: 90).Validate(new()));
        Assert.Throws<InvalidOperationException>(() => Private(Relay, days: 90).Validate(new()));
        Assert.Throws<InvalidOperationException>(() => Private(dispatch: Key(), days: 90).Validate(new()));
        Assert.Throws<InvalidOperationException>(() => Private("http://relay.example.test", Key(), 90).Validate(new()));
    }

    [Theory]
    [InlineData(" ")]
    [InlineData("\t")]
    [InlineData("\r\n")]
    [InlineData("\n")]
    [InlineData("\u00a0")]
    public void Reject_whitespace_anywhere_in_header_keys(string whitespace)
    {
        var key = Key(64);
        foreach (var value in new[] { whitespace + key, key.Insert(76, whitespace), key + whitespace })
        {
            Assert.Throws<InvalidOperationException>(() => Private(Relay, value).Validate(new()));
            Assert.Throws<InvalidOperationException>(() => Private(reviewer: value).Validate(new()));
            Assert.Throws<InvalidOperationException>(() => Private(service: value).Validate(new()));
            Assert.Throws<InvalidOperationException>(() => Public(value).Validate(new()));
        }
    }

    [Fact]
    public void Header_keys_must_still_be_unique_and_decode_to_32_through_64_bytes()
    {
        var key = Key();
        Assert.Throws<InvalidOperationException>(() => Private(Relay, key, reviewer: key).Validate(new()));
        Assert.Throws<InvalidOperationException>(() => Private(reviewer: key, service: key).Validate(new()));
        var registration = new Registration { Providers = [new() { SigningKey = key }] };
        Assert.Throws<InvalidOperationException>(() => Private(Relay, key).Validate(registration));
        foreach (var value in new[] { "", "invalid", Key(31), Key(65) })
            Assert.Throws<InvalidOperationException>(() => Private(Relay, value).Validate(new()));
    }

    [Fact]
    public void A_product_and_an_identity_consumer_cannot_share_a_decision_feed()
    {
        static SupportSettings Feed(params string[] kinds) => new()
        {
            Enabled = true, FallbackEmail = "help@example.test",
            Queues = [new() { Id = "north", Name = "North", Reviewers = ["reviewer"], ServiceKey = Key(), ItemKinds = kinds }]
        };
        Feed("profile", "agent").Validate(new());
        Feed("title", "comment").Validate(new());
        Assert.Throws<InvalidOperationException>(() => Feed("title", "profile").Validate(new()));
        Assert.Throws<InvalidOperationException>(() => Feed("agent", "comment").Validate(new()));
    }
}
