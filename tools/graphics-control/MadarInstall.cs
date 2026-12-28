using System;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

// Public installation hint only. No credential, ticket, session or device state.
// Each consumer must apply its own server policy before showing the address.
internal static class MadarInstall
{
    internal static string Origin(string folder)
    {
        try
        {
            var path = Path.Combine(folder, "madar-origin.json");
            if (!File.Exists(path) || (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) return null;
            using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (stream.Length < 1 || stream.Length > 2048) return null;
                using (var reader = new StreamReader(stream, new UTF8Encoding(false, true), false))
                {
                    // Accept only the installer schema, including exactly one of each key.
                    const string version = @"""version""\s*:\s*1";
                    const string origin = @"""origin""\s*:\s*""(?<address>https?://[a-zA-Z0-9.:\[\]-]{1,312})""";
                    var match = Regex.Match(reader.ReadToEnd(), @"\A\s*\{\s*(?:" +
                        version + @"\s*,\s*" + origin + "|" + origin + @"\s*,\s*" + version + @")\s*\}\s*\z",
                        RegexOptions.CultureInvariant);
                    return match.Success ? match.Groups["address"].Value : null;
                }
            }
        }
        catch (IOException) { }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
        catch (UnauthorizedAccessException) { }
        catch (System.Security.SecurityException) { }
        return null;
    }
    internal static string Source { get { return Origin(AppDomain.CurrentDomain.BaseDirectory); } }
}
