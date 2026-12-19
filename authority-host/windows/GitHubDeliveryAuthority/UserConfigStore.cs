using System.Text.Json;
using System.Text.Json.Nodes;

namespace GitHubDeliveryAuthority;

internal sealed record DeliveryUserConfig(int SchemaVersion, string AuthorityMode);

internal static class UserConfigStore
{
    public static string ConfigPath
    {
        get
        {
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (string.IsNullOrWhiteSpace(local)) throw new InvalidOperationException("local_appdata_unavailable");
            return Path.Combine(local, "github-delivery", "config.json");
        }
    }

    public static DeliveryUserConfig Read() => Read(ConfigPath);

    internal static DeliveryUserConfig Read(string path) => ReadDocument(path).Config;

    private static (JsonObject Document, DeliveryUserConfig Config) ReadDocument(string path)
    {
        JsonObject root;
        try
        {
            root = JsonNode.Parse(File.ReadAllText(path)) as JsonObject
                ?? throw new InvalidOperationException("github_delivery_config_invalid");
        }
        catch (IOException error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            root = new JsonObject
            {
                ["schemaVersion"] = 2,
                ["authorityMode"] = "high-assurance",
                ["ciEvidence"] = new JsonObject { ["defaultMode"] = "remote", ["repositories"] = new JsonObject() },
            };
        }
        catch (JsonException error)
        {
            throw new InvalidOperationException("github_delivery_config_invalid_json", error);
        }

        if (root["schemaVersion"] is not JsonValue schema || !schema.TryGetValue<int>(out var version) ||
            version is not (1 or 2))
            throw new InvalidOperationException("github_delivery_config_schema_version_unsupported");
        if (root["authorityMode"] is not JsonValue value || !value.TryGetValue<string>(out var mode))
            throw new InvalidOperationException("github_delivery_config_authority_mode_invalid");
        ValidateMode(mode);
        return (root, new DeliveryUserConfig(version, mode));
    }

    public static DeliveryUserConfig WriteAuthorityMode(string mode) => WriteAuthorityMode(mode, ConfigPath);

    internal static DeliveryUserConfig WriteAuthorityMode(string mode, string path)
    {
        ValidateMode(mode);
        var directory = Path.GetDirectoryName(path);
        if (string.IsNullOrWhiteSpace(directory)) throw new InvalidOperationException("github_delivery_config_path_invalid");
        Directory.CreateDirectory(directory);

        // The CLI owns ciEvidence. Take its lock before reading and change only our field.
        using var configLock = AcquireConfigLock(path + ".lock");
        var (document, config) = ReadDocument(path);
        document["authorityMode"] = mode;
        var temporaryPath = $"{path}.{Environment.ProcessId}.{Guid.NewGuid():N}.tmp";
        var json = document.ToJsonString(new JsonSerializerOptions { WriteIndented = true }) + Environment.NewLine;
        try
        {
            File.WriteAllText(temporaryPath, json);
            File.Move(temporaryPath, path, overwrite: true);
        }
        finally
        {
            if (File.Exists(temporaryPath)) File.Delete(temporaryPath);
        }
        return config with { AuthorityMode = mode };
    }

    private static FileStream AcquireConfigLock(string path)
    {
        try
        {
            return new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.Read,
                bufferSize: 1, FileOptions.DeleteOnClose);
        }
        catch (IOException error) when (File.Exists(path))
        {
            throw new InvalidOperationException("github_delivery_config_locked", error);
        }
    }

    // Keep precedence in sync with resolveAuthorityMode in scripts/lib/user-config.mjs.
    internal static string ResolveEffectiveMode(string stored, string? requireTrusted, string? modeOverride)
    {
        if (requireTrusted == "1") return "all";
        if (modeOverride is null) return stored;
        var mode = modeOverride.Trim().ToLowerInvariant();
        if (mode is not ("off" or "high-assurance" or "all"))
            throw new InvalidOperationException("github_delivery_authority_mode_invalid");
        return mode;
    }

    public static string DisplayMode(string mode) => mode switch
    {
        "off" => "Off",
        "high-assurance" => "Sensitive actions",
        "all" => "Every GitHub write",
        _ => "Invalid configuration",
    };

    private static void ValidateMode(string mode)
    {
        if (mode is not ("off" or "high-assurance" or "all"))
            throw new InvalidOperationException("github_delivery_config_authority_mode_invalid");
    }
}
