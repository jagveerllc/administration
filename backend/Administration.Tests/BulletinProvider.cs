using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Administration.Domain;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Administration.Tests;

// This independent service checks the actual wire request, including the delegated identity.
// Both installations intentionally use the same item ID and different credentials.
internal sealed class BulletinProvider : HttpMessageHandler
{
    public readonly Dictionary<string, byte[]> Keys = new()
    {
        ["north"] = RandomNumberGenerator.GetBytes(32),
        ["south"] = RandomNumberGenerator.GetBytes(32)
    };
    public bool Altered { get; set; }
    public bool LoseReply { get; set; }
    public bool ExtraValue { get; set; }
    public int Posts { get; private set; }
    public int Calls { get; private set; }
    public string? Query { get; private set; }
    public Dictionary<Guid, Receipt> Results { get; } = [];

    public byte[] ManifestBytes(string id) => JsonSerializer.SerializeToUtf8Bytes(
        new Manifest(1, id, [new Resource("bulletins", "Bulletins", "Public notices",
            [new Column("heading", "Heading")],
            [new Operation("pin", Altered && id == "north" ? "Replace" : "Pin", "Show first", true, Kind: "approve")],
            "Community", [new ResourceView("current", "Current", Queue: true), new ResourceView("past", "Past")])]),
        JsonSerializerOptions.Web);

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        Calls++;
        var uri = request.RequestUri!;
        var id = uri.Host.Split('.')[0];
        Assert.Equal($"https://{id}.internal", uri.GetLeftPart(UriPartial.Authority));
        var auth = request.Headers.Authorization!;
        Assert.Equal("Bearer", auth.Scheme);
        var validation = await new JsonWebTokenHandler().ValidateTokenAsync(auth.Parameter, new TokenValidationParameters
        {
            ValidIssuer = "administration", ValidAudience = "administration:" + id,
            IssuerSigningKey = new SymmetricSecurityKey(Keys[id]), ValidAlgorithms = [SecurityAlgorithms.HmacSha256],
            ClockSkew = TimeSpan.FromSeconds(5)
        });
        Assert.True(validation.IsValid);
        var token = (JsonWebToken)validation.SecurityToken;
        Assert.Equal(id, token.GetClaim("instance").Value);
        Assert.Equal("administration", token.GetClaim("azp").Value);
        Assert.Contains(token.Subject, new[] { "editor", "reader" });
        Assert.Equal(45, (token.ValidTo - token.IssuedAt).TotalSeconds);
        var capability = token.GetClaim("capability").Value;
        if (capability != "manifest")
        {
            var pin = Convert.ToHexStringLower(SHA256.HashData(ManifestBytes(id)));
            Assert.Equal(pin, token.GetClaim("manifest_sha256").Value);
            Assert.Equal(id == "north" && token.Subject == "editor" ? "pin read" : "read",
                token.GetClaim("resource_permissions").Value);
            var grants = id == "north"
                ? new[] { new { Subject = "editor", Actions = new[] { "pin", "read" } },
                    new { Subject = "reader", Actions = new[] { "read" } } }
                : [new { Subject = "editor", Actions = new[] { "read" } }];
            var bytes = JsonSerializer.SerializeToUtf8Bytes(new { pin, prefix = "bulletins.", grants });
            Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(bytes)), token.GetClaim("resource_grants_sha256").Value);
        }
        const string root = "/internal/administration/v1/";
        switch (uri.AbsolutePath)
        {
            case root + "manifest":
                Assert.Equal("manifest", capability);
                var body = new ByteArrayContent(ManifestBytes(id));
                body.Headers.ContentType = new("application/json");
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = body };
            case root + "resources/bulletins":
                Assert.Equal("bulletins.read", capability);
                Assert.Equal(HttpMethod.Get, request.Method);
                Query = uri.Query;
                var fields = new Dictionary<string, string> { ["heading"] = id };
                if (ExtraValue) fields.Add("private", "not in contract");
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = JsonContent.Create(new ItemPage([new Item("42", "v1", fields, ["pin"])], null))
                };
            case root + "resources/bulletins/actions/pin":
                Posts++;
                Assert.Equal("north", id);
                Assert.Equal(HttpMethod.Post, request.Method);
                Assert.Equal("bulletins.pin", capability);
                var bytes = await request.Content!.ReadAsByteArrayAsync(ct);
                var command = JsonSerializer.Deserialize<Change>(bytes, JsonSerializerOptions.Web)!;
                Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(bytes)), token.GetClaim("body_sha256").Value);
                Assert.Equal(command.RequestId.ToString(), token.GetClaim("request_id").Value);
                if (command.Revision != "v1") return new(HttpStatusCode.Conflict);
                Results.TryAdd(command.RequestId, new(command.RequestId, "applied", "Pinned", "v2"));
                if (LoseReply) throw new HttpRequestException("Dropped provider connection");
                return new(HttpStatusCode.OK) { Content = JsonContent.Create(Results[command.RequestId]) };
            default: throw new InvalidOperationException("Unexpected provider route");
        }
    }
}
