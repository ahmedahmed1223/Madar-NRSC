using System;
using System.IO;
using System.Net;
using System.Security;
using System.Text;
using System.Text.RegularExpressions;

namespace MadarPrompter
{
    // Native-only preference. Never accept a login URL, path, or any value
    // supplied by a browser, imported script or redirect.
    internal sealed class MadarServer
    {
        internal const string Default = "https://aqwork.tech";
        private const int Limit = 320;
        private readonly string file;
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);

        internal MadarServer(string directory)
        {
            if (!String.IsNullOrEmpty(directory)) file = Path.Combine(directory, "server.txt");
        }

        internal static bool TryOrigin(string input, out string origin)
        {
            origin = null;
            Uri uri;
            if (String.IsNullOrWhiteSpace(input) || input.Length > Limit ||
                !Regex.IsMatch(input, @"\Ahttps?://(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]{1,5})?/?\z",
                    RegexOptions.CultureInvariant | RegexOptions.IgnoreCase) ||
                !Uri.TryCreate(input, UriKind.Absolute, out uri) || uri.Port < 1 || uri.AbsolutePath != "/" ||
                (uri.HostNameType != UriHostNameType.Dns && uri.HostNameType != UriHostNameType.IPv4 &&
                    uri.HostNameType != UriHostNameType.IPv6) || uri.Host.EndsWith(".", StringComparison.Ordinal)) return false;

            string address = input.TrimEnd('/');
            string canonical = uri.GetLeftPart(UriPartial.Authority);
            // Reject numeric shorthand and alternate IPv4 encodings. Framework
            // versions can expand a bracketed IPv6 literal during normalization.
            if (uri.HostNameType != UriHostNameType.IPv6 && !String.Equals(canonical, address, StringComparison.OrdinalIgnoreCase) &&
                !(uri.IsDefaultPort && String.Equals(canonical + ":" + uri.Port, address, StringComparison.OrdinalIgnoreCase))) return false;
            if (uri.Scheme == Uri.UriSchemeHttp && uri.Host != "localhost" && uri.Host != "127.0.0.1" &&
                !(uri.HostNameType == UriHostNameType.IPv6 && IPAddress.Parse(uri.Host.Trim('[', ']')).Equals(IPAddress.IPv6Loopback))) return false;
            origin = canonical;
            return true;
        }

        internal static string Initial()
        {
            string origin;
            return TryOrigin(MadarInstall.Source, out origin) ? origin : Default;
        }

        internal string Read()
        {
            try
            {
                if (!File.Exists(file)) return Initial();
                using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
                {
                    if (stream.Length > Limit) return Default;
                    string origin;
                    using (var reader = new StreamReader(stream, Utf8, false))
                        return TryOrigin(reader.ReadToEnd(), out origin) ? origin : Default;
                }
            }
            catch (IOException) { return Default; }
            catch (UnauthorizedAccessException) { return Default; }
            catch (SecurityException) { return Default; }
            catch (DecoderFallbackException) { return Default; }
        }

        internal bool Save(string address)
        {
            string canonical;
            if (file == null || !TryOrigin(address, out canonical)) return false;
            try
            {
                if (canonical == Initial())
                {
                    if (File.Exists(file)) File.Delete(file);
                    return true;
                }
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                var temp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try
                {
                    File.WriteAllText(temp, canonical, Utf8);
                    if (File.Exists(file)) File.Replace(temp, file, null);
                    else File.Move(temp, file);
                    return true;
                }
                finally { if (File.Exists(temp)) File.Delete(temp); }
            }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
            catch (SecurityException) { return false; }
        }
    }
}
