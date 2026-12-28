using System;
using System.IO;
using System.Net;
using System.Text;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Globalization;
using System.Web.Script.Serialization;
using System.Collections.Generic;

// One Windows user, one existing MadarGraphics registration. Never return a
// secret to a renderer, a command line, a browser, a download or an audit log.
internal static class MadarStudioDevice
{
    internal sealed class Error : Exception
    {
        internal readonly int Status;
        internal Error(int status) { Status = status; }
    }
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    static readonly byte[] Purpose = Encoding.UTF8.GetBytes("Madar.Graphics.Device.v1");
    internal static string ProfilePath {
        get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MadarGraphics", "device.dpapi"); }
    }

    internal static string[] ReadProfile(string path)
    {
        if (!File.Exists(path)) return null;
        var info = new FileInfo(path);
        if (info.Length > 16384 || (info.Attributes & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException();
        byte[] data = ProtectedData.Unprotect(File.ReadAllBytes(path), Purpose, DataProtectionScope.CurrentUser);
        try {
            string[] pieces = Utf8.GetString(data).Split('\n');
            if (pieces.Length != 3 || (pieces[0] != "0" && pieces[0] != "1") ||
                !Regex.IsMatch(pieces[2], @"\A[a-f0-9]{64}\z")) throw new InvalidDataException();
            return pieces;
        }
        finally { Array.Clear(data,0,data.Length); }
    }

    internal static byte[] Read(string origin, string action, string kind, string date, string id)
    {
        if (action != "prompterCatalog" && action != "script") throw new Error(400);
        string unused;
        return Fetch(ProfilePath, origin, action, kind, date, id, 0, out unused);
    }

    // Origin matching is exact, including protocol and port. The saved address
    // is the only possible destination. The local caller cannot specify a path.
    internal static byte[] Fetch(string path, string origin, string action, string kind, string date,
        string id, long version, out string sha)
    {
        sha = null;
        string[] saved;
        try { saved = ReadProfile(path); } catch (Exception) { throw new Error(403); }
        Uri server;
        if (saved == null || !Uri.TryCreate(saved[1], UriKind.Absolute, out server) ||
            server.AbsolutePath != "/" || server.UserInfo.Length != 0 || server.Query.Length != 0 || server.Fragment.Length != 0 ||
            (server.Scheme != "https" && !(server.Scheme == "http" && server.IsLoopback)) ||
            server.GetLeftPart(UriPartial.Authority) != origin) throw new Error(403);
        string route;
        switch (action) {
            case "catalog": route = "ograf/catalog"; break;
            case "playlist": route = "ograf/playlist"; break;
            case "prompterCatalog": route = "prompter/catalog"; break;
            case "script": route = "prompter/script"; break;
            default: throw new Error(400);
        }
        DateTime day;
        if ((kind != "bulletin" && kind != "episode") ||
            !DateTime.TryParseExact(date,"yyyy-MM-dd",CultureInfo.InvariantCulture, DateTimeStyles.None,out day)) throw new Error(400);
        bool zip = action == "playlist";
        string url = "/api/v1/graphics-control/devices/studio/" + route + "?kind=" + kind + "&date=" + date;
        if (zip || action == "script") {
            if (String.IsNullOrEmpty(id) || id.Length > 256) throw new Error(400);
            url += "&id=" + Uri.EscapeDataString(id);
        }
        if (zip) {
            if (version <= 0) throw new Error(400);
            url += "&version=" + version.ToString(CultureInfo.InvariantCulture);
        }
        try {
            var req = (HttpWebRequest)WebRequest.Create(new Uri(server,url));
            if (server.IsLoopback) req.Proxy = null;
            req.AllowAutoRedirect = false;
            req.UseDefaultCredentials = false;
            req.CachePolicy = new System.Net.Cache.RequestCachePolicy(System.Net.Cache.RequestCacheLevel.NoCacheNoStore);
            req.Timeout = req.ReadWriteTimeout = zip ? 60000 : 15000;
            req.Headers["Authorization"] = "MadarDevice " + saved[2];
            req.Accept = zip ? "application/zip" : "application/json";
            int limit = zip ? 104857600 : 6291456;
            using (var reply = (HttpWebResponse)req.GetResponse()) {
                if (reply.StatusCode != HttpStatusCode.OK || reply.ContentLength > limit ||
                    !String.Equals((reply.ContentType ?? "").Split(';')[0], req.Accept, StringComparison.OrdinalIgnoreCase)) throw new Error(503);
                if (zip) {
                    sha = reply.Headers["X-Madar-Package-Sha256"];
                    if (sha == null || !Regex.IsMatch(sha, @"\A[a-f0-9]{64}\z")) throw new Error(503);
                }
                using (var input = reply.GetResponseStream())
                using (var bytes = new MemoryStream()) {
                    var buf = new byte[65536];
                    int n;
                    while ((n = input.Read(buf,0,buf.Length)) != 0) {
                        if (bytes.Length + n > limit) throw new Error(503);
                        bytes.Write(buf,0,n);
                    }
                    if (bytes.Length == 0 || (reply.ContentLength >= 0 && bytes.Length != reply.ContentLength)) throw new Error(503);
                    // A local disconnect or switch while downloading invalidates the reply.
                    var current = ReadProfile(path);
                    if (current == null || current[2] != saved[2] || current[1] != saved[1]) throw new Error(403);
                    return bytes.ToArray();
                }
            }
        } catch (WebException ex) {
            using (var reply = ex.Response as HttpWebResponse) { throw new Error(reply == null ? 503 : (int)reply.StatusCode); }
        } catch (Error) { throw; }
        catch (Exception) { throw new Error(503); }
    }

    internal static int Run()
    {
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        var json = new JavaScriptSerializer { MaxJsonLength = 4096, RecursionLimit = 3 };
        byte[] data = new byte[0];
        string digest = null;
        int code = 400;
        try {
            using (var input = Console.OpenStandardInput())
            using (var bytes = new MemoryStream()) {
                int c;
                while ((c = input.ReadByte()) != -1 && c != 10) {
                    if (bytes.Length >= 4096) throw new Error(400);
                    bytes.WriteByte((byte)c);
                }
                var p = json.DeserializeObject(Utf8.GetString(bytes.ToArray())) as Dictionary<string,object>;
                var action = (string)p["action"];
                if (action != "catalog" && action != "playlist") throw new Error(400);
                data = Fetch(ProfilePath, (string)p["origin"], action, (string)p["kind"], (string)p["date"],
                    action == "playlist" ? (string)p["id"] : null,
                    action == "playlist" ? Convert.ToInt64(p["version"]) : 0L, out digest);
                code = 200;
            }
        }
        catch (Error e) { code = e.Status; }
        catch (Exception) { code = 400; }
        try {
            var head = new Dictionary<string,object> { {"status",code}, {"size",data.Length} };
            if (code == 200 && digest != null) head.Add("sha256",digest);
            var line = Utf8.GetBytes(json.Serialize(head) + "\n");
            using (var output = Console.OpenStandardOutput()) {
                output.Write(line,0,line.Length);
                output.Write(data,0,data.Length);
            }
            return 0;
        } catch (IOException) { return 2; }
    }
}
