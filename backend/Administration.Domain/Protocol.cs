using System.Text.RegularExpressions;
using System.Text.Json.Serialization;
using System.Globalization;

namespace Administration.Domain;

// This protocol intentionally contains no product names, routes, templates or executable conditions.
public sealed record InstanceSummary(string Id, string Name);
public sealed record Manifest(int Version, string InstanceId, Resource[] Resources);
// Group, Views, a column's Type and an operation's Kind say how the console arranges what it shows. They grant nothing.
public sealed record Resource(string Id, string Label, string Description, Column[] Columns, Operation[] Actions,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Group = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ResourceView[]? Views = null);
public sealed record ResourceView(string Id, string Label,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool Queue = false);
public sealed record Column(string Key, string Label,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Type = null);
public sealed record FieldSpec(string Key, string Label, string Type, bool Required, int MaxLength);
public sealed record Operation(string Id, string Label, string Description, bool RequiresReason,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] FieldSpec[]? Fields = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Kind = null);
public sealed record Item(string Id, string Revision, Dictionary<string, string> Values, string[] Actions);
public sealed record ItemPage(Item[] Items, string? NextCursor);
public sealed record Change(string ItemId, string Revision, string Reason, Guid RequestId,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Dictionary<string, string>? Values = null);
public sealed record Receipt(Guid RequestId, string Status, string Message, string Revision);

public sealed class Rejection(int status, string code, string detail) : Exception(detail)
{
    public int Status { get; } = status;
    public string Code { get; } = code;

    public static Rejection Unavailable() => new(404, "not-found", "The requested resource is unavailable.");
    public static Rejection Invalid() => new(400, "validation", "Check your input and try again.");
    public static Rejection BadResponse() => new(502, "invalid-provider-response", "The service returned an incompatible response.");
    public static Rejection Offline() => new(503, "provider-unavailable", "The service could not confirm the result. Retry with the same request ID.");
}

public static partial class Protocol
{
    [GeneratedRegex(@"\A[a-z][a-z0-9-]{0,62}\z", RegexOptions.CultureInvariant)]
    private static partial Regex Identifier();
    [GeneratedRegex(@"\A[A-Za-z][A-Za-z0-9_-]{0,62}\z", RegexOptions.CultureInvariant)]
    private static partial Regex Field();
    [GeneratedRegex(@"\A[A-Za-z0-9_-]{1,128}\z", RegexOptions.CultureInvariant)]
    private static partial Regex Opaque();

    public static bool Id(string? value) => value != null && Identifier().IsMatch(value);
    public static bool Token(string? value) => value != null && Opaque().IsMatch(value);
    public static bool Text(string? value, int max, bool optional = false) =>
        value != null && value.Length <= max && (optional || !string.IsNullOrWhiteSpace(value)) &&
        !value.Any(c => char.IsControl(c) && c != '\n' && c != '\r' && c != '\t');

    private static bool ValidSet<T>(T[]? values, int maximum, Func<T, string> key) where T : class =>
        values is { Length: > 0 } && values.Length <= maximum && !values.Any(v => v == null) &&
        values.Select(key).Distinct(StringComparer.Ordinal).Count() == values.Length;

    public static bool Accepts(this Operation op, Dictionary<string, string>? values)
    {
        if (op.Fields == null) return values == null;
        if (values == null || values.Count != op.Fields.Length) return false;
        foreach (var field in op.Fields)
        {
            if (!values.TryGetValue(field.Key, out var value) || !Text(value, field.MaxLength, !field.Required))
                return false;
            if (field.Type == "datetime" && value.Length != 0 && !DateTimeOffset.TryParseExact(value,
                    ["yyyy-MM-dd'T'HH:mm:ss'Z'", "yyyy-MM-dd'T'HH:mm:ss.FFFFFFF'Z'"],
                    CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out _))
                return false;
        }
        return true;
    }

    private static bool ValidFields(FieldSpec[]? fields) => fields == null ||
        ValidSet(fields, 12, f => f.Key) && fields.All(f => f.Key != null && Field().IsMatch(f.Key) &&
            f.Key is not ("prototype" or "constructor") && Text(f.Label, 100) &&
            f.Type is "text" or "textarea" or "datetime" && f.MaxLength is >= 1 and <= 2000 &&
            (f.Type != "datetime" || f.MaxLength == 35)) && fields.Sum(f => f.MaxLength) <= 4000;

    public static void Validate(this Manifest manifest, string instance)
    {
        if (manifest.Version != 1 || manifest.InstanceId != instance ||
            !ValidSet(manifest.Resources, 32, r => r.Id))
            throw Rejection.BadResponse();
        foreach (var r in manifest.Resources)
        {
            if (!Id(r.Id) || !Text(r.Label, 100) || !Text(r.Description, 500, true) ||
                r.Group != null && !Text(r.Group, 100) ||
                r.Views != null && (r.Views.Length < 2 || !ValidSet(r.Views, 6, v => v.Id) || r.Views.Any(v => !Id(v.Id) || !Text(v.Label, 100))) ||
                !ValidSet(r.Columns, 12, c => c.Key) ||
                r.Columns.Any(c => c.Key == null || !Field().IsMatch(c.Key) || c.Key is "prototype" or "constructor" || !Text(c.Label, 100) ||
                    c.Type is not (null or "link")) ||
                !ValidSet(r.Actions, 16, a => a.Id) ||
                r.Actions.Any(a => !Id(a.Id) || a.Id == "read" || !ValidFields(a.Fields) ||
                    a.Kind is not (null or "create" or "approve" or "reject" or "remove") || !Text(a.Label, 100) || !Text(a.Description, 500, true)))
                throw Rejection.BadResponse();
        }
    }

    // Do not forward additional provider fields or unavailable actions to a less privileged browser.
    public static ItemPage ForOperator(this ItemPage page, Resource original, Resource allowed)
    {
        if (page.Items == null || page.Items.Length > 100 ||
            (page.NextCursor != null && !Text(page.NextCursor, 512)) ||
            page.Items.Any(item => item == null || !Token(item.Id) || !Token(item.Revision) ||
                item.Values == null || item.Values.Count != original.Columns.Length ||
                original.Columns.Any(c => !item.Values.TryGetValue(c.Key, out var value) || !Text(value, 2000, true)) ||
                item.Actions == null || item.Actions.Length > original.Actions.Length ||
                item.Actions.Any(name => !original.Actions.Any(a => a.Id == name))) ||
            page.Items.Select(i => i.Id).Distinct().Count() != page.Items.Length)
            throw Rejection.BadResponse();
        return page with { Items = page.Items.Select(item => item with
        {
            Actions = item.Actions.Intersect(allowed.Actions.Select(a => a.Id)).ToArray()
        }).ToArray() };
    }
}
