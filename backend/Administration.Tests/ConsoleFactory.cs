using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using Administration.Domain;
using Administration.Infrastructure;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Microsoft.IdentityModel.Tokens;
using Microsoft.IdentityModel.Protocols;

namespace Administration.Tests;

public sealed class ConsoleFactory : WebApplicationFactory<Program>
{
    // Parallel fixtures share one disposable server database. Match the deployment's
    // single migrator while preserving concurrent API requests and worker tests.
    private static readonly Lock MigrationLock = new();
    public const string Issuer = "https://identity.example.test/realms/bulletin";
    private readonly RSA _rsa = RSA.Create(2048);
    private readonly SqliteConnection _connection = new("Data Source=:memory:");
    private readonly string? _postgres = Environment.GetEnvironmentVariable("ADMINISTRATION_TEST_POSTGRES");
    internal readonly BulletinProvider Provider = new();

    public HttpMessageHandler? Membership { get; init; }
    public bool PollReceipts { get; init; }
    public HttpMessageHandler? Receipts { get; init; }
    public string[] ReceiptKeys { get; } = [Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
        Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))];
    public HttpMessageHandler? Items { get; init; }
    public bool RequireProcessors { get; init; }
    public string? Staged { get; init; }
    public bool UseCases { get; init; }
    public bool Public { get; init; }
    public string Queue { get; init; } = "north";
    public string ItemKind { get; init; } = "notice";
    // One person reviews everything.
    public bool Sole { get; init; }
    // Settings that only one test needs. They come last.
    public Dictionary<string, string> Settings { get; init; } = [];
    public string MachineKey { get; } = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Testing");
        if (Staged != null) builder.UseSetting("ADMINISTRATION_STAGED", Staged);
        builder.UseSetting("ConnectionStrings:Database", _postgres ?? "Host=unused;Database=unused");
        builder.UseSetting("Administration:SourceUrl", "https://source.example.test/v1");
        builder.UseSetting("Administration:Authority", Issuer);
        if (UseCases)
        {
            builder.UseSetting("Support:Enabled", "true");
            builder.UseSetting("Support:Public", Public.ToString());
            builder.UseSetting("Support:FallbackEmail", "operator@example.test");
            builder.UseSetting("Support:MemberClientId", "support");
            const string prefix = "Support:Queues:0:";
            builder.UseSetting(prefix + "Id", Queue);
            builder.UseSetting(prefix + "Name", "Bulletins");
            if (Public) builder.UseSetting("Support:HistoryOnly:0", "unlisted");
            if (!Public)
            {
                if (Receipts != null)
                {
                    builder.UseSetting("Support:Review:InstanceId", Queue);
                    builder.UseSetting("Support:Review:Origin", "https://accounts.example.test");
                    builder.UseSetting("Support:Review:ReviewerKey", Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)));
                }
                if (Membership != null)
                {
                    builder.UseSetting("Support:Review:InstanceId", "directory");
                    builder.UseSetting("Support:Review:Origin", "https://membership.example.org");
                    builder.UseSetting("Support:Review:ReviewerKey", Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)));
                }
                if (Receipts != null)
                {
                    builder.UseSetting(prefix + "PollReceipts", PollReceipts.ToString());
                    builder.UseSetting(prefix + "Processors:0", "mail");
                    for (int i = 0; i < 2; i++)
                    {
                        var route = prefix + "Receipts:" + i + ":";
                        builder.UseSetting(route + "Processor", i == 0 ? "mail" : "account-deletion");
                        builder.UseSetting(route + "Origin", i == 0 ? "https://vendor.example.test" : "https://accounts.example.test");
                        builder.UseSetting(route + "Key", ReceiptKeys[i]);
                    }
                }
                if (RequireProcessors)
                {
                    builder.UseSetting(prefix + "Processors:0", "backups");
                    builder.UseSetting(prefix + "Processors:1", "mail");
                }
                builder.UseSetting(prefix + "Reviewers:0", "reviewer");
                builder.UseSetting(prefix + "Specialists:0", "reviewer");
                if (Sole) builder.UseSetting("Support:SoleReviewer", "true");
                else
                {
                    builder.UseSetting(prefix + "Reviewers:1", "deputy");
                    builder.UseSetting(prefix + "Reviewers:2", "reader");
                    builder.UseSetting(prefix + "Specialists:1", "deputy");
                }
                builder.UseSetting(prefix + "Custodians:0", "reviewer");
                builder.UseSetting(prefix + "ServiceKey", MachineKey);
                builder.UseSetting(prefix + "ItemKinds:0", ItemKind);
                if (Items != null) builder.UseSetting(prefix + "ItemOrigin", "https://items.example.test");
            }
        }
        for (var i = 0; !Public && i < 2; i++)
        {
            var id = i == 0 ? "north" : "south";
            var root = $"Administration:Providers:{i}:";
            builder.UseSetting(root + "Id", id);
            builder.UseSetting(root + "Origin", $"https://{id}.internal");
            builder.UseSetting(root + "Name", $"Bulletins {id}");
            builder.UseSetting(root + "SigningKey", Convert.ToBase64String(Provider.Keys[id]));
            builder.UseSetting(root + "ManifestSha256", Convert.ToHexString(SHA256.HashData(Provider.ManifestBytes(id))));
            builder.UseSetting(root + "Grants:0:Subject", "editor");
            builder.UseSetting(root + "Grants:0:Permissions:0", "bulletins.read");
            if (id == "north")
            {
                builder.UseSetting(root + "Grants:0:Permissions:1", "bulletins.pin");
                builder.UseSetting(root + "Grants:1:Subject", "reader");
                builder.UseSetting(root + "Grants:1:Permissions:0", "bulletins.read");
            }
        }
        foreach (var (key, value) in Settings) builder.UseSetting(key, value);
        builder.ConfigureServices(services =>
        {
            services.PostConfigure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, options =>
            {
                var metadata = new OpenIdConnectConfiguration { Issuer = Issuer };
                metadata.SigningKeys.Add(new RsaSecurityKey(_rsa) { KeyId = "idp-test" });
                options.ConfigurationManager = new StaticConfigurationManager<OpenIdConnectConfiguration>(metadata);
            });
            if (Receipts != null)
                services.AddHttpClient("support-receipts").ConfigurePrimaryHttpMessageHandler(() => Receipts);
            if (Items != null)
                services.AddHttpClient("support-items").ConfigurePrimaryHttpMessageHandler(() => Items);
            if (Membership != null)
                services.AddHttpClient("support-ownership").ConfigurePrimaryHttpMessageHandler(() => Membership);
            services.AddHttpClient(ProviderClient.ClientName).ConfigurePrimaryHttpMessageHandler(() => Provider);
            if (_postgres != null) return;
            _connection.Open();
            services.RemoveAll<IDbContextFactory<OperationsDb>>();
            services.RemoveAll<OperationsDb>();
            services.RemoveAll<DbContextOptions<OperationsDb>>();
            services.RemoveAll<IDbContextOptionsConfiguration<OperationsDb>>();
            services.AddDbContextFactory<OperationsDb>(o => o.UseSqlite(_connection)
                .ReplaceService<IModelCustomizer, SqliteTestModel>());
        });
    }

    // SQLite text loses DateTime.Kind. Round-trip the two timestamps sent to Accounts
    // so its UTC checks see the same values as they do with PostgreSQL.
    private sealed class SqliteTestModel(ModelCustomizerDependencies dependencies) : RelationalModelCustomizer(dependencies)
    {
        public override void Customize(ModelBuilder model, DbContext context)
        {
            base.Customize(model, context);
            model.Entity<ItemDecision>().Property(e => e.At).HasConversion(new DateTimeToBinaryConverter());
            model.Entity<SupportCase>().Property(c => c.ReceivedAt).HasConversion(new DateTimeToBinaryConverter());
        }
    }

    public OperationsDb Database() => Services.GetRequiredService<IDbContextFactory<OperationsDb>>().CreateDbContext();

    public HttpClient Connect(string? subject = "editor", string audience = "administration-api", string azp = "administrator",
        string acr = "2", int? age = 1, string type = "Bearer", string issuer = Issuer)
    {
        var client = CreateClient();
        using (var db = Database())
        {
            if (_postgres == null) db.Database.EnsureCreated();
            else lock (MigrationLock) db.Database.Migrate();
        }
        if (subject == null) return client;
        var now = DateTimeOffset.UtcNow;
        var claims = new Dictionary<string, object> { ["azp"] = azp, ["sub"] = subject, ["acr"] = acr, ["typ"] = type };
        if (age.HasValue) claims["auth_time"] = now.ToUnixTimeSeconds() - age.Value;
        var token = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Issuer = issuer, Audience = audience, IssuedAt = now.UtcDateTime,
            NotBefore = now.UtcDateTime, Expires = now.AddMinutes(3).UtcDateTime,
            Claims = claims,
            SigningCredentials = new SigningCredentials(new RsaSecurityKey(_rsa) { KeyId = "idp-test" }, SecurityAlgorithms.RsaSha256)
        });
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (!disposing) return;
        _connection.Dispose();
        _rsa.Dispose();
    }
}
