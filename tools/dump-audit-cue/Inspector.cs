using System.IO.Compression;
using System.Text.Json;
using System.Text.RegularExpressions;
using CUE4Parse.UE4.Pak;
using CUE4Parse.UE4.Versions;
using UAssetAPI;
using UAssetAPI.UnrealTypes;

static class Inspector
{
    static readonly Regex Gameplay = new(@"damage|radius|ammo|cooldown|speed|duration|multiplier|gravity|collision|recoil|spread|cost|enabled|toggle", RegexOptions.IgnoreCase);

    public static List<string> Read(string path)
    {
        CUE4Parse.Compression.ZlibHelper.Initialize(Path.GetFullPath(
            OperatingSystem.IsWindows() ? ".dump-audit/zlib-ng2.dll" : "/app/libz-ng.so"));
        var temp = Directory.CreateTempSubdirectory();
        var facts = new List<string>();
        try
        {
            if (path.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
            {
                using var zip = ZipFile.OpenRead(path);
                long total = 0;
                foreach (var entry in zip.Entries.Where(e => e.Name.EndsWith(".pak", StringComparison.OrdinalIgnoreCase)).Take(8))
                {
                    total += entry.Length;
                    if (total > 128 * 1024 * 1024) break;
                    var nested = Path.Combine(temp.FullName, "inner.pak");
                    entry.ExtractToFile(nested, true);
                    InspectPak(nested, temp.FullName, facts);
                }
            }
            else InspectPak(path, temp.FullName, facts);
            return facts.Distinct().Take(6000).ToList();
        }
        finally { temp.Delete(true); }
    }

    static void InspectPak(string path, string directory, List<string> facts)
    {
        using var reader = new PakFileReader(path, new VersionContainer(EGame.GAME_UE4_25));
        reader.Mount(StringComparer.OrdinalIgnoreCase);
        var files = reader.Files.ToDictionary(pair => pair.Key, pair => pair.Value, StringComparer.OrdinalIgnoreCase);
        foreach (var (key, entry) in files.Where(f => f.Key.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase)
            || f.Key.EndsWith(".umap", StringComparison.OrdinalIgnoreCase)).Take(80))
        {
            var file = Path.Combine(directory, "asset.uasset");
            var sidecar = Path.ChangeExtension(file, ".uexp");
            var label = Path.GetFileNameWithoutExtension(key);
            if (label.Length > 150) continue;
            try
            {
                if (entry.Size > 8_000_000) continue;
                File.Delete(sidecar);
                if (files.TryGetValue(Path.ChangeExtension(key, ".uexp"), out var exports))
                {
                    if (exports.Size > 8_000_000) continue;
                    File.WriteAllBytes(sidecar, exports.Read());
                }
                File.WriteAllBytes(file, entry.Read());
                var asset = new UAsset(file, EngineVersion.VER_UE4_27);
                using var json = JsonDocument.Parse(asset.SerializeJson(false), new JsonDocumentOptions { MaxDepth = 180 });
                var decoded = new List<string>();
                ReadExports(json.RootElement, label, decoded);
                facts.AddRange(decoded.Where(line => line.Contains(" calls ")).Take(10));
                facts.AddRange(decoded.Where(line => !line.Contains(" calls ")).Distinct()
                    .OrderByDescending(line => Gameplay.IsMatch(line[(line.IndexOf(' ') + 1)..])).Take(30));
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                Console.Error.WriteLine($"Skipped asset ({ex.GetType().Name})");
            }
        }
    }

    static void ReadExports(JsonElement root, string label, List<string> facts)
    {
        var imports = root.GetProperty("Imports");
        var exports = root.GetProperty("Exports");
        string Name(int id) => (id < 0 ? imports[-id - 1] : exports[id - 1]).GetProperty("ObjectName").ToString();
        foreach (var export in exports.EnumerateArray())
        {
            if (facts.Count >= 600) return;
            var name = export.GetProperty("ObjectName").ToString();
            var prefix = $"{label}.{name}";
            var start = facts.Count;
            var ops = new List<string>();
            if (export.TryGetProperty("ScriptBytecode", out var code) && code.ValueKind == JsonValueKind.Array)
            {
                Walk(code, "", true);
                if (ops.Count > 0) facts.Add($"{prefix} calls {string.Join(" ", ops.Take(32))}");
            }
            if (export.TryGetProperty("Data", out var data) && data.ValueKind == JsonValueKind.Array)
                Walk(data, "", false);

            void Walk(JsonElement node, string field, bool script)
            {
                if (facts.Count - start >= 24 || field.Length > 180) return;
                if (node.ValueKind == JsonValueKind.Array)
                {
                    foreach (var child in node.EnumerateArray()) Walk(child, field, script);
                    return;
                }
                if (node.ValueKind != JsonValueKind.Object) return;
                if (script)
                {
                    if (node.TryGetProperty("StackNode", out var index) && index.TryGetInt32(out var id) && id != 0)
                        ops.Add(Name(id));
                    if (node.TryGetProperty("VirtualFunctionName", out var function)) ops.Add(function.ToString());
                    foreach (var prop in node.EnumerateObject()) Walk(prop.Value, field, true);
                    return;
                }
                if (node.TryGetProperty("Name", out var key)) field = field == "" ? key.ToString() : field + "." + key;
                if (!node.TryGetProperty("Value", out var value)) return;
                if (value.ValueKind is JsonValueKind.Array or JsonValueKind.Object) Walk(value, field, false);
                else if (field.Length > 0 && value.ValueKind != JsonValueKind.Null && value.ToString().Length is > 0 and < 100)
                {
                    var text = value.ToString();
                    if (node.GetProperty("$type").ToString().Contains("ObjectPropertyData") && value.TryGetInt32(out var id) && id != 0)
                        text = Name(id);
                    facts.Add($"{prefix} {field}={text}");
                }
            }
        }
    }
}
