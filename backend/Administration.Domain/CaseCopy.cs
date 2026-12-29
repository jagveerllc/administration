namespace Administration.Domain;

public sealed record ReportedImage(string Type, byte[] Data);

// What was on the screen when a person reported an item or a bug. The report itself never depends on it.
public sealed record ReportedCopy
{
    public string? Url { get; init; }
    public string? Text { get; init; }
    public string? Context { get; init; }
    public ReportedImage[]? Images { get; init; }
    public string? Path { get; init; }
    public string? Browser { get; init; }
    public string? Window { get; init; }
    public string? Language { get; init; }
    public string? Log { get; init; }
    public byte[]? Screenshot { get; init; }

    public const int RequestBytes = 3 * 1024 * 1024;

    public bool Valid() =>
        Fits(Url, 2000) && Fits(Text, 10_000) && Fits(Context, 2000) && Fits(Path, 1000) && Fits(Browser, 1000) &&
        Fits(Window, 1000) && Fits(Language, 1000) && Fits(Log, 42_000) &&
        (Images == null || Images.Length <= 4 && Images.All(i => i is { Data.Length: <= 300 * 1024 } && Picture(i.Type, i.Data))) &&
        (Screenshot == null || Screenshot.Length <= 500 * 1024 && Picture("image/jpeg", Screenshot));

    private static bool Fits(string? value, int most) => value == null || value.Length <= most;

    // The type decides how a reviewer's browser reads the bytes, so they have to agree. No SVG or HTML.
    private static bool Picture(string type, ReadOnlySpan<byte> data) => type switch
    {
        "image/png" => data.StartsWith((ReadOnlySpan<byte>)[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        "image/jpeg" => data.StartsWith((ReadOnlySpan<byte>)[0xFF, 0xD8, 0xFF]),
        "image/webp" => data.Length > 12 && data.StartsWith("RIFF"u8) && data[8..].StartsWith("WEBP"u8),
        _ => false
    };
}

// Apart from the conversation, which the reporter and the owner can read. Retention deletes it with the case's text.
public sealed class CaseCopy
{
    public required Guid RequestId { get; init; }
    public required Guid CaseId { get; init; }
    public required DateTime At { get; init; }
    // The ReportedCopy as JSON.
    public required string Content { get; init; }
}

public sealed record CopyView(DateTime At, ReportedCopy Copy);
