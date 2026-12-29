using System.Security.Claims;
using System.Threading.RateLimiting;
using Administration.Application;
using Administration.Domain;
using Administration.Infrastructure;
using FluentValidation;
using Jagveer.Platform.Runtime.Database;
using Jagveer.Platform.Runtime.Hosting;
using Jagveer.Platform.Runtime.RateLimits;
using MediatR;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;

if (args is ["inspect", var instanceId, var filePath])
{
    Environment.ExitCode = await ManifestReader.Inspect(instanceId, filePath);
    return;
}

var builder = WebApplication.CreateBuilder(args);
// What the chart writes, without secrets.
builder.Configuration.AddJsonFile("config/appsettings.extra.json", optional: true).AddEnvironmentVariables();
if (Environment.GetEnvironmentVariable("ADMINISTRATION_CONFIG") is { Length: > 0 } file)
{
    // Mounted secrets are mandatory when configured. Restart all replicas after a grant or key change.
    builder.Configuration.AddJsonFile(file, optional: false, reloadOnChange: false).AddEnvironmentVariables();
}
// The migration needs the database's settings and no others.
if (args is ["migrate"])
{
    if (builder.Configuration["ADMINISTRATION_STAGED"] == "true")
        throw new InvalidOperationException("Schema changes require a separate migration process.");
    builder.Configuration["Database:Migrate"] = nameof(MigrateMode.Only);
}
builder.Services.AddDatabase<OperationsDb>(builder.Configuration);
// Contexts apart from the request's: the journal keeps a record even when the change it is about fails.
builder.Services.AddSingleton<IDbContextFactory<OperationsDb>>(provider => new PooledDbContextFactory<OperationsDb>(
    new DbContextOptionsBuilder<OperationsDb>().UseApplicationServiceProvider(provider)
        .UseNpgsql(provider.GetRequiredService<IOptions<DatabaseOptions>>().Value.ConnectionString).Options));
var logins = builder.Configuration.GetSection(DatabaseAccess.SectionName).Get<DatabaseAccess>(o => o.ErrorOnUnknownConfiguration = true) ?? new();
if (await builder.MigrateOnlyAsync((services, ct) => logins.ApplyAsync(services.GetRequiredService<OperationsDb>(), ct))) return;

var settings = builder.Configuration.GetRequiredSection("Administration").Get<Registration>(o => o.ErrorOnUnknownConfiguration = true)
    ?? throw new InvalidOperationException("Administration configuration is required.");
var support = builder.Configuration.GetSection("Support").Get<SupportSettings>(o => o.ErrorOnUnknownConfiguration = true) ?? new();
var surface = builder.Configuration["ADMINISTRATION_SURFACE"];
if (surface is not (null or "operator" or "support") || surface == "operator" && support.Public)
    throw new InvalidOperationException("Registration does not match the selected surface.");
if (surface == "support" && !support.Public) (settings, support) = (settings.ForMembers(), support.ForMembers());
settings.Validate(builder.Environment.IsDevelopment());
support.Validate(settings);
// A staged installation can verify static assets and readiness before any writer starts.
// Treat a misspelled switch as an invalid release rather than activating by accident.
var staged = builder.Configuration["ADMINISTRATION_STAGED"] switch
{
    "true" => true,
    "false" or null => false,
    _ => throw new InvalidOperationException("ADMINISTRATION_STAGED must be true or false.")
};
builder.Services.AddSingleton(support);
builder.Services.AddScoped<CaseDesk>();
builder.Services.AddScoped<TeamOwnership>();
builder.Services.AddHttpClient("support-ownership", http =>
{
    http.Timeout = TimeSpan.FromSeconds(4);
    http.MaxResponseContentBufferSize = 8192;
}).RemoveAllLoggers().ConfigurePrimaryHttpMessageHandler(() =>
    new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false, UseProxy = false });
if (support.Enabled && !support.Public)
{
    builder.Services.AddSingleton<ProcessorReceipts>();
    if (support.Queues.Any(q => q.PollReceipts))
    {
        builder.Services.AddSingleton<ReceiptReconciliation>();
        if (!staged) builder.Services.AddHostedService<ReceiptWorker>();
    }
    builder.Services.AddHttpClient("support-receipts", http =>
    {
        http.Timeout = TimeSpan.FromSeconds(5);
        http.MaxResponseContentBufferSize = 2048;
    }).RemoveAllLoggers().ConfigurePrimaryHttpMessageHandler(() =>
        new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false, UseProxy = false });
    builder.Services.AddSingleton<ItemVerification>();
    builder.Services.AddHttpClient("support-items", http =>
    {
        http.Timeout = TimeSpan.FromSeconds(6);
        http.MaxResponseContentBufferSize = 4096;
    }).RemoveAllLoggers().ConfigurePrimaryHttpMessageHandler(() =>
        new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false, UseProxy = false });
    builder.Services.AddSingleton<CaseMaintenance>();
    if (!staged) builder.Services.AddHostedService<CaseWorker>();
    builder.Services.AddHttpClient("support-dispatch", http =>
    {
        http.Timeout = TimeSpan.FromSeconds(5);
        http.MaxResponseContentBufferSize = 16384;
    }).RemoveAllLoggers().ConfigurePrimaryHttpMessageHandler(() =>
        new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false, UseProxy = false });
}
builder.Services.AddSingleton(settings);
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddHosting<OperationsDb>(builder.Configuration);
builder.Services.AddScoped<IJournal, Journal>();
builder.Services.AddScoped<IProviderClient, ProviderClient>();
builder.Services.AddSingleton<IValidator<Change>, ChangeValidator>();
builder.Services.AddMediatR(cfg => cfg.RegisterServicesFromAssemblyContaining<Operations>());
builder.Services.AddHttpClient(ProviderClient.ClientName, client =>
{
    client.Timeout = TimeSpan.FromSeconds(10);
    client.MaxResponseContentBufferSize = ManifestReader.ByteLimit;
}).RemoveAllLoggers().ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
{
    AllowAutoRedirect = false, UseCookies = false, UseProxy = false, ConnectTimeout = TimeSpan.FromSeconds(4),
    MaxConnectionsPerServer = 16, PooledConnectionLifetime = TimeSpan.FromMinutes(3)
});
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer(o =>
{
    o.Authority = settings.Authority;
    o.MapInboundClaims = false;
    o.RequireHttpsMetadata = !builder.Environment.IsDevelopment();
    o.IncludeErrorDetails = false;
    o.Events = new JwtBearerEvents
    {
        OnTokenValidated = context =>
        {
            // Metadata can contribute additional issuers. Only this installation's exact issuer is trusted.
            if (context.SecurityToken.Issuer != settings.Authority ||
                context.Principal?.FindFirstValue("typ") is "ID" or "Refresh" or "Offline")
                context.Fail("An operator access token is required.");
            return Task.CompletedTask;
        }
    };
    o.TokenValidationParameters = new TokenValidationParameters
    {
        ValidateIssuer = true, ValidIssuer = settings.Authority, ValidateAudience = true, ValidAudience = support.Public ? support.MemberAudience : settings.Audience,
        IgnoreTrailingSlashWhenValidatingAudience = false,
        ValidateLifetime = true, RequireSignedTokens = true, ValidateIssuerSigningKey = true,
        ClockSkew = TimeSpan.FromSeconds(15), ValidAlgorithms = [SecurityAlgorithms.RsaSha256]
    };
});
builder.Services.AddAuthorizationBuilder().AddPolicy("operator", p => p.RequireAuthenticatedUser()
    .RequireClaim("azp", settings.ClientId)
    .RequireClaim("acr", settings.RequiredAcr)
    .RequireAssertion(c => c.User.FindFirstValue("sub") is { Length: > 0 and <= 255 } subject &&
        (support.Staff(subject) || settings.Providers.Any(provider => provider.Access(subject) != null))));
builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = 429;
    o.AddPolicy("intake", context => RateLimitPartition.GetFixedWindowLimiter(
        RateLimitSetup.AddressOf(context),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 120, Window = TimeSpan.FromMinutes(1) }));
    // A new case alerts a person, and needs no account.
    o.AddPolicy("open", context => RateLimitPartition.GetFixedWindowLimiter(
        RateLimitSetup.AddressOf(context),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 20, Window = TimeSpan.FromHours(1) }));
    o.AddPolicy("operator", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirstValue("sub") ?? "anonymous",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 120, Window = TimeSpan.FromMinutes(1) }));
});
builder.WebHost.ConfigureKestrel(o => o.Limits.MaxRequestBodySize = 32768);
builder.Services.ConfigureHttpJsonOptions(o =>
{
    o.SerializerOptions.AllowDuplicateProperties = false;
    o.SerializerOptions.UnmappedMemberHandling = System.Text.Json.Serialization.JsonUnmappedMemberHandling.Disallow;
    o.SerializerOptions.MaxDepth = 8;
});
var issuerOrigin = new Uri(settings.Authority).GetLeftPart(UriPartial.Authority);
var app = builder.Build();
// A missing database stops the start instead of the first request.
_ = app.Services.GetRequiredService<IOptions<DatabaseOptions>>().Value.ConnectionString;
app.UseHosting();
// The products' servers and the readiness probe use a port of their own. Then no mistake in the routing to the other one can
// publish these addresses.
if (builder.Configuration.GetValue<int?>("ADMINISTRATION_INTERNAL_PORT") is { } internalPort)
    app.Use((context, next) =>
    {
        var path = context.Request.Path;
        var inside = path.StartsWithSegments("/internal") || path.StartsWithSegments("/health/ready");
        if (inside == (context.Connection.LocalPort == internalPort)) return next(context);
        context.Response.StatusCode = StatusCodes.Status404NotFound;
        return Task.CompletedTask;
    });
app.Use(async (context, next) =>
{
    context.Response.Headers.CacheControl = "no-store";
    context.Response.Headers.XContentTypeOptions = "nosniff";
    context.Response.Headers["Referrer-Policy"] = "no-referrer";
    context.Response.Headers.XFrameOptions = "DENY";
    context.Response.Headers.ContentSecurityPolicy =
        "default-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'none'; " +
        "style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; font-src 'self'; " +
        $"connect-src 'self' {issuerOrigin}";
    try { await next(); }
    catch (Rejection e) when (!context.Response.HasStarted)
    {
        await Results.Problem(statusCode: e.Status, type: e.Code, detail: e.Message,
            extensions: new Dictionary<string, object?> { ["code"] = e.Code }).ExecuteAsync(context);
    }
});
var publicRoot = Path.Combine(app.Environment.ContentRootPath, "support");
if (Directory.Exists(support.Public ? publicRoot : app.Environment.WebRootPath))
{
    if (support.Public)
    {
        var index = await File.ReadAllTextAsync(Path.Combine(publicRoot, "index.html"));
        var fallback = System.Net.WebUtility.HtmlEncode(support.FallbackEmail);
        var html = index.Replace("{{SUPPORT_EMAIL}}", fallback).Replace("{{ SUPPORT_EMAIL }}", fallback);
        app.Use(async (context, next) =>
        {
            if (context.Request.Path is var path && (path == "/" || path == "/index.html"))
            {
                context.Response.ContentType = "text/html; charset=utf-8";
                await context.Response.WriteAsync(html);
            }
            else await next(context);
        });
        app.UseStaticFiles(new StaticFileOptions { FileProvider = new Microsoft.Extensions.FileProviders.PhysicalFileProvider(publicRoot) });
    }
    else
    {
        app.UseDefaultFiles();
        app.UseStaticFiles();
    }
}
if (staged)
{
    app.Use(async (context, next) =>
    {
        // Even GET on a feed or case may create a cursor or a read receipt.
        if (!HttpMethods.IsGet(context.Request.Method) ||
            context.Request.Path.Value is not ("/health/live" or "/health/ready" or "/api/config" or "/api/support/config"))
        {
            context.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            return;
        }
        context.Response.Headers["X-Administration-Staged"] = "true";
        context.Request.Headers.Remove("Authorization");
        await next(context);
    });
}
app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();
app.MapGet("/health/live", () => Results.Ok());
app.MapGet("/health/ready", async (OperationsDb db, CancellationToken ct) =>
{
    try
    {
        if (support.Enabled) _ = await db.Cases.AnyAsync(ct);
        if (!support.Public)
        {
            _ = await db.Commands.AnyAsync(ct);
            _ = await db.Reads.AnyAsync(ct);
        }
        return Results.Ok();
    }
    catch (System.Data.Common.DbException) { return Results.StatusCode(503); }
});
app.MapSupport(support, settings);
if (!support.Public)
{
    app.MapGet("/api/config", () => new { settings.Authority, settings.ClientId, settings.RequiredAcr, settings.SourceUrl, settings.SupportUrl, CasesEnabled = support.Enabled });
    var api = app.MapGroup("/api/instances").RequireAuthorization("operator").RequireRateLimiting("operator");
    api.MapGet("", async (ClaimsPrincipal user, ISender sender, CancellationToken ct) =>
        new { Items = await sender.Send(new Instances(Operator(user)), ct) });
    api.MapGet("/{instance}/manifest", (string instance, ClaimsPrincipal user, ISender sender, CancellationToken ct) =>
        sender.Send(new Discover(Operator(user), instance), ct));
    api.MapGet("/{instance}/resources/{resource}", (string instance, string resource, string? q, string? cursor,
        ClaimsPrincipal user, ISender sender, CancellationToken ct) =>
        sender.Send(new Search(Operator(user), instance, resource, q, cursor), ct));
    api.MapPost("/{instance}/resources/{resource}/actions/{action}", (string instance, string resource, string action,
        [FromBody] ReviewedChange change, ClaimsPrincipal user, ISender sender, CancellationToken ct) =>
        sender.Send(new Execute(Operator(user), instance, resource, action, change), ct));
}
await app.RunAsync();

static Actor Operator(ClaimsPrincipal principal)
{
    var authenticated = long.TryParse(principal.FindFirstValue("auth_time"), out var time) &&
        time is > 0 and <= 253402300799 ? DateTimeOffset.FromUnixTimeSeconds(time) : (DateTimeOffset?)null;
    return new Actor(principal.FindFirstValue("sub")!, authenticated);
}

public partial class Program;
