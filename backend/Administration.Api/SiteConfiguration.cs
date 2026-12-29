using Administration.Application;
using Administration.Domain;
using Jagveer.Platform.Contracts;
using Jagveer.Platform.Runtime.Tools;

/// <summary>
/// What each of the two web apps reads before anything else. Everybody can read all of it. It has the shape that
/// <c>GET /api/config</c> has in every app, so that the shared frame of the web apps understands it.
/// </summary>
internal static class SiteConfiguration
{
    public static object Console(Registration registration, SupportSettings support) =>
        For("Administration", "administration", registration, registration.ClientId,
            [("terms", support.TermsUrl), ("privacy", support.PrivacyUrl), ("support", registration.SupportUrl)],
            new { registration.RequiredAcr, CasesEnabled = support.Enabled });

    public static object Support(Registration registration, SupportSettings support) =>
        For("Support", "support", registration, support.MemberClientId ?? "support",
            [("terms", support.TermsUrl), ("privacy", support.PrivacyUrl)],
            new
            {
                Members = support.MemberClientId != null,
                support.FallbackEmail,
                Instances = support.Queues.Select(q => new InstanceSummary(q.Id, q.Name)).ToArray()
            });

    private static object For(string name, string id, Registration registration, string clientId,
        (string Name, string? Url)[] links, object settings) => new
        {
            App = new { Name = name, Version = typeof(SiteConfiguration).Assembly.ProductVersion() },
            SignIn = new { registration.Authority, clientId },
            Customization = new InstanceConfiguration(
                new(id, id, null, null, null, [], null),
                new(null, null, null, null, "system", true, null, null),
                new(null, [], [], false, false, []),
                links.Append(("source", registration.SourceUrl)).Where(link => link.Item2 != null)
                    .ToDictionary(link => link.Item1, link => link.Item2!),
                new Dictionary<string, bool>()),
            Settings = settings
        };
}
