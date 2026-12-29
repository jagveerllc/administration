using Administration.Domain;
using FluentValidation;
using MediatR;

namespace Administration.Application;

public sealed record Instances(Actor Actor) : IRequest<InstanceSummary[]>;

public sealed class ListInstances(Registration registry) : IRequestHandler<Instances, InstanceSummary[]>
{
    public Task<InstanceSummary[]> Handle(Instances request, CancellationToken ct) =>
        Task.FromResult(registry.Providers.Where(p => p.Access(request.Actor.Subject) != null)
            .Select(p => new InstanceSummary(p.Id, p.Name)).ToArray());
}

public sealed record ApprovedManifest(int Version, string InstanceId, Resource[] Resources, string ManifestSha256);
public sealed record ReviewedChange(string ItemId, string Revision, string Reason, Guid RequestId, string ManifestSha256, Dictionary<string, string>? Values = null);
public sealed record Discover(Actor Actor, string Instance) : IRequest<ApprovedManifest>;
public sealed record Search(Actor Actor, string Instance, string Resource, string? Query, string? View, string? Cursor) : IRequest<ItemPage>;
public sealed record Execute(Actor Actor, string Instance, string Resource, string Action, ReviewedChange Change) : IRequest<Receipt>;

public sealed class ChangeValidator : AbstractValidator<Change>
{
    public ChangeValidator()
    {
        RuleFor(x => x.RequestId).NotEmpty();
        RuleFor(x => x.ItemId).Must(Protocol.Token);
        RuleFor(x => x.Revision).Must(Protocol.Token);
        RuleFor(x => x.Reason).Must(value => Protocol.Text(value, 500, true));
    }
}

public sealed class Operations(Registration registry, IProviderClient client, IJournal journal, TimeProvider clock,
    IValidator<Change> validator) :
    IRequestHandler<Discover, ApprovedManifest>, IRequestHandler<Search, ItemPage>, IRequestHandler<Execute, Receipt>
{
    private (Provider, Grant) Resolve(Actor actor, string instance)
    {
        var provider = registry.Providers.SingleOrDefault(p => p.Id == instance) ?? throw Rejection.Unavailable();
        return (provider, provider.Access(actor.Subject) ?? throw Rejection.Unavailable());
    }

    public async Task<ApprovedManifest> Handle(Discover request, CancellationToken ct)
    {
        var (provider, grant) = Resolve(request.Actor, request.Instance);
        var manifest = await client.Discover(provider, request.Actor.Subject, ct);
        var resources = manifest.Resources.Where(r => grant.Allows(r.Id, "read")).Select(grant.Filter).ToArray();
        return new ApprovedManifest(manifest.Version, provider.Id, resources, provider.ManifestSha256.ToLowerInvariant());
    }

    private async Task<Resource> RequireResource(Provider provider, Grant grant, string resource, CancellationToken ct)
    {
        if (!Protocol.Id(resource) || !grant.Allows(resource, "read"))
            throw Rejection.Unavailable();
        var manifest = await client.Discover(provider, grant.Subject, ct);
        return manifest.Resources.SingleOrDefault(r => r.Id == resource) ?? throw Rejection.Unavailable();
    }

    public async Task<ItemPage> Handle(Search request, CancellationToken ct)
    {
        var (provider, grant) = Resolve(request.Actor, request.Instance);
        if (request.Query != null && !Protocol.Text(request.Query, 100, true) ||
            request.Cursor != null && !Protocol.Text(request.Cursor, 512))
            throw Rejection.Invalid();
        var resource = await RequireResource(provider, grant, request.Resource, ct);
        if (request.View != null && resource.Views?.Any(v => v.Id == request.View) != true) throw Rejection.Invalid();
        await journal.Read(grant.Subject, provider.Id, resource.Id, ct);
        var page = await client.List(provider, grant.Subject, resource.Id, request.Query, request.View, request.Cursor, ct);
        return page.ForOperator(resource, grant.Filter(resource));
    }

    public async Task<Receipt> Handle(Execute request, CancellationToken ct)
    {
        var (provider, grant) = Resolve(request.Actor, request.Instance);
        if (!Protocol.Id(request.Action) || !grant.Allows(request.Resource, request.Action))
            throw Rejection.Unavailable();
        var review = request.Change;
        if (review.ManifestSha256 != provider.ManifestSha256.ToLowerInvariant())
            throw new Rejection(409, "stale-manifest", "The service changed. Review its current actions before trying again.");
        var now = clock.GetUtcNow();
        if (request.Actor.AuthenticatedAt is not { } signedIn || signedIn > now.AddSeconds(15) ||
            now - signedIn > TimeSpan.FromMinutes(15))
            throw new Rejection(403, "recent-sign-in-required", "Sign in again before making this change.");
        var resource = await RequireResource(provider, grant, request.Resource, ct);
        var operation = resource.Actions.SingleOrDefault(a => a.Id == request.Action) ?? throw Rejection.Unavailable();
        var change = new Change(review.ItemId, review.Revision, review.Reason, review.RequestId, review.Values);
        if (!operation.Accepts(review.Values) || !(await validator.ValidateAsync(change, ct)).IsValid ||
            (operation.RequiresReason && string.IsNullOrWhiteSpace(change.Reason)))
            throw Rejection.Invalid();
        var intent = new Intent(change.RequestId, grant.Subject, provider.Id, resource.Id, operation.Id,
            change.ItemId, change.Revision, provider.ManifestSha256, change.Reason,
            change.Values == null ? null : Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(
                System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(change.Values))));
        if (await journal.Begin(intent, ct) is { } prior) return prior;

        // Once sent, a browser disconnect cannot safely cancel the operation. Bound the provider call
        // independently. A missing outcome remains retryable only with the same idempotency key and body.
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        Receipt result;
        try
        {
            result = await client.Change(provider, grant.Subject, resource.Id, operation.Id, change, timeout.Token);
        }
        catch (Rejection e) when (e.Status is 400 or 403 or 404 or 409)
        {
            await journal.Finish(intent, null, e.Code, timeout.Token);
            throw;
        }
        await journal.Finish(intent, result, null, timeout.Token);
        return result;
    }
}
