using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Administration.Domain;

namespace Administration.Infrastructure;

public static class ManifestReader
{
    public const int ByteLimit = 512 * 1024;
    internal static readonly JsonSerializerOptions Wire = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = false, AllowDuplicateProperties = false,
        NumberHandling = JsonNumberHandling.Strict,
        RespectNullableAnnotations = true, RespectRequiredConstructorParameters = true,
        MaxDepth = 12, UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };

    public static string Digest(byte[] data) => Convert.ToHexStringLower(SHA256.HashData(data));

    public static Manifest Read(byte[] data, string expected)
    {
        if (!Protocol.Id(expected) || data.Length > ByteLimit) throw Rejection.BadResponse();
        try
        {
            var manifest = JsonSerializer.Deserialize<Manifest>(data, Wire) ?? throw Rejection.BadResponse();
            manifest.Validate(expected);
            return manifest;
        }
        catch (JsonException) { throw Rejection.BadResponse(); }
    }

    // Offline. Print a reviewable inventory without echoing arbitrary provider text to the terminal.
    public static async Task<int> Inspect(string instance, string path)
    {
        try
        {
            await using var stream = File.OpenRead(path);
            if (stream.Length > ByteLimit) throw Rejection.BadResponse();
            var data = new byte[stream.Length];
            await stream.ReadExactlyAsync(data);
            var manifest = Read(data, instance);
            Console.WriteLine(JsonSerializer.Serialize(new
            {
                instance = manifest.InstanceId,
                manifestSha256 = Digest(data),
                permissions = manifest.Resources.SelectMany(resource =>
                    resource.Actions.Select(a => resource.Id + "." + a.Id).Prepend(resource.Id + ".read"))
            }));
            return 0;
        }
        catch (Exception ex) when (ex is Rejection or IOException or UnauthorizedAccessException)
        {
            Console.Error.WriteLine("Cannot approve this file. Check its location, instance ID and v1 manifest format.");
            return 1;
        }
    }
}
