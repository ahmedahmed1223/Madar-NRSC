using System;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace MadarGraphics
{
    // Encrypt the origin and enabled flag with the secret. Editing a plaintext
    // server address must never redirect an existing device's credentials.
    internal sealed partial class DeviceProfile
    {
        private static readonly byte[] Purpose = Encoding.UTF8.GetBytes("Madar.Graphics.Device.v1");
        private readonly string token;
        internal readonly Uri Origin;
        internal readonly string Fingerprint;
        internal readonly bool Enabled;
        internal static string DefaultPath
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"MadarGraphics","device.dpapi"); }
        }
        private static string Hex(byte[] bytes) { return BitConverter.ToString(bytes).Replace("-","").ToLowerInvariant(); }

        internal static bool TryOrigin(string input,out Uri origin)
        {
            origin = null;
            Uri parsed;
            if (String.IsNullOrWhiteSpace(input) || input.Length > 320 ||
                !Regex.IsMatch(input,@"\Ahttps?://(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]{1,5})?/?\z",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant) ||
                !Uri.TryCreate(input,UriKind.Absolute,out parsed) || parsed.Port <= 0 || parsed.AbsolutePath != "/" ||
                (parsed.HostNameType != UriHostNameType.IPv4 && parsed.HostNameType != UriHostNameType.IPv6 && parsed.HostNameType != UriHostNameType.Dns))
                return false;
            string address = input.TrimEnd('/');
            string canonical = parsed.GetLeftPart(UriPartial.Authority);
            // .NET Framework expands compressed IPv6 literals when canonicalizing.
            if (parsed.HostNameType != UriHostNameType.IPv6 && !String.Equals(address,canonical,StringComparison.OrdinalIgnoreCase) &&
                !(parsed.IsDefaultPort && String.Equals(address,canonical+":"+parsed.Port,StringComparison.OrdinalIgnoreCase))) return false;
            if (parsed.Scheme != Uri.UriSchemeHttps && !(parsed.Scheme == Uri.UriSchemeHttp &&
                (parsed.Host == "127.0.0.1" || parsed.Host == "localhost" ||
                (parsed.HostNameType == UriHostNameType.IPv6 && IPAddress.Parse(parsed.Host.Trim('[',']')).Equals(IPAddress.IPv6Loopback))))) return false;
            origin = new Uri(canonical);
            return true;
        }

        private DeviceProfile(Uri origin,string key,bool enabled)
        {
            Origin = origin;
            token = key;
            Enabled = enabled;
            using (var sha = SHA256.Create()) Fingerprint = Hex(sha.ComputeHash(Encoding.UTF8.GetBytes(token)));
        }
        internal DeviceProfile Configure(Uri origin,bool enabled)
        {
            if (origin != Origin) return Create(origin,enabled);
            return new DeviceProfile(Origin,token,enabled);
        }
        internal static DeviceProfile Create(Uri origin,bool enabled)
        {
            Uri parsed;
            if (!TryOrigin(origin.AbsoluteUri,out parsed)) throw new InvalidDataException();
            byte[] secret = new byte[32];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(secret);
            try { return new DeviceProfile(parsed,Hex(secret),enabled); }
            finally { Array.Clear(secret,0,secret.Length); }
        }

        internal void Save(string path)
        {
            string dir = Path.GetDirectoryName(path);
            Directory.CreateDirectory(dir);
            string temp = TemporaryFiles.NewName(dir,"device");
            byte[] data = Encoding.UTF8.GetBytes((Enabled ? "1" : "0") + "\n" + Origin.AbsoluteUri + "\n" + token);
            try
            {
                byte[] encrypted = ProtectedData.Protect(data,Purpose,DataProtectionScope.CurrentUser);
                using (var stream = new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                {
                    stream.Write(encrypted,0,encrypted.Length);
                    stream.Flush(true);
                }
                if (File.Exists(path)) File.Replace(temp,path,null);
                else File.Move(temp,path);
            }
            finally
            {
                Array.Clear(data,0,data.Length);
                if (File.Exists(temp)) File.Delete(temp);
            }
        }

        internal static DeviceProfile Load(string path)
        {
            if (!File.Exists(path)) return null;
            if (new FileInfo(path).Length > 16384) throw new InvalidDataException();
            byte[] data = ProtectedData.Unprotect(File.ReadAllBytes(path),Purpose,DataProtectionScope.CurrentUser);
            try
            {
                string[] pieces = new UTF8Encoding(false,true).GetString(data).Split('\n');
                Uri parsed;
                if (pieces.Length != 3 || (pieces[0] != "0" && pieces[0] != "1") || !Transfer.Hex(pieces[2]) ||
                    !TryOrigin(pieces[1],out parsed)) throw new InvalidDataException();
                return new DeviceProfile(parsed,pieces[2],pieces[0] == "1");
            }
            finally { Array.Clear(data,0,data.Length); }
        }

        internal Transfer Sync(HttpWebRequest request,string snapshot,string state,string selector=null)
        {
            if (request.RequestUri != new Uri(Origin,"/api/v1/graphics-control/devices/sync")) throw new InvalidOperationException();
            return Transfer.Fetch(request,token,snapshot,state,selector);
        }
    }

    // This cache is independent of the operator's open file and of one-time
    // handoffs. Sync may stage a different bulletin but never loads it itself.
    internal sealed class DeviceConnection
    {
        internal readonly DeviceProfile Profile;
        internal readonly CatalogEntry Selection;
        private HttpWebRequest active;
        private bool stopped;
        internal Show Latest { get; private set; }
        internal string LiveStory { get; private set; }
        internal int Delay { get; private set; }
        internal int Status { get; private set; }
        internal int Denials { get; private set; }
        internal bool Connected { get { return !stopped && Profile.Enabled && (Status == 200 || Status == 204); } }
        internal bool Offline { get { return !stopped && Profile.Enabled && (Status == -1 || Status >= 500 || Status == 429); } }
        internal bool Busy { get { return active != null; } }
        internal string Message
        {
            get
            {
                if (!Profile.Enabled || stopped) return "اتصال مدار معطّل على هذا الجهاز.";
                if (Status == 403) return "الجهاز غير مسجّل أو لا يملك صلاحية الوصول. راجع إعداداته في مدار.";
                if (Selection!=null && (Status==409 || Status==404)) return "القائمة المختارة لم تعد متاحة. اختر قائمة أخرى من مدار.";
                if (Status == 409) return "متصل بمدار · بانتظار نشرة معتمدة لهذا الجهاز.";
                if (Connected) return "متصل بمدار · " + Latest.Title;
                if (Status == 0) return "جارٍ الاتصال بمدار…";
                return (Offline ? "الاتصال متعذّر" : "تعذّر التحقق من ردّ مدار") + " · إعادة المحاولة بعد " + Delay/1000 + " ث";
            }
        }
        internal DeviceConnection(DeviceProfile profile,CatalogEntry selection=null) { Profile=profile; Selection=selection; Delay=10000; }
        internal void Observe(int status,Show incoming,string live=null)
        {
            if (stopped || !Profile.Enabled) return;
            if (status == 200 && (incoming == null || incoming.BulletinId == null)) status = 422;
            if (status == 200 && Selection!=null && incoming.BulletinId!=Selection.Key) status=422;
            if (status == 204 && Latest == null) status = 422;
            Status = status;
            if(status==403)Denials++;
            if (status == 200) Latest = incoming;
            else if (status != 204 && !Offline) Latest = null;
            LiveStory = null;
            if (Connected && !String.IsNullOrEmpty(live) && live.Length <= 4608 &&
                Regex.IsMatch(live,@"\A(?:[A-Za-z0-9!~*'()_.-]|%[a-fA-F0-9]{2})+\z"))
            {
                string id = Uri.UnescapeDataString(live);
                if (id.Length <= 512 && Latest.Stories.FindAll(s=>s.Id==id).Count == 1) LiveStory=id;
            }
            Delay = Connected || status == 409 || status == 403 ? 10000 : Math.Min(120000,Delay*2);
        }

        internal sealed class Reply
        {
            internal readonly int Status;
            internal readonly Show Data;
            internal readonly string Live;
            internal Reply(int code,Show data=null,string live=null) { Status=code; Data=data; Live=live; }
        }
        internal Task<Reply> Request(string state)
        {
            if (stopped || !Profile.Enabled || Busy) throw new InvalidOperationException();
            try
            {
                string snapshot = Latest == null ? null : Latest.Snapshot;
                var request = active = Transfer.Request(Profile.Origin,"devices/sync");
                request.UseDefaultCredentials = false;
                request.CookieContainer = null;
                if (Profile.Origin.IsLoopback) request.Proxy = null;
                return Task.Run(()=>Fetch(request,snapshot,state));
            }
            catch (Exception) { return Task.FromResult(new Reply(-1)); }
        }
        private Reply Fetch(HttpWebRequest request,string snapshot,string state)
        {
            try
            {
                var result = Profile.Sync(request,snapshot,state,Selection==null?null:Selection.Selector);
                return new Reply(result.Show == null ? 204 : 200,result.Show,result.LiveStory);
            }
            catch (WebException e)
            {
                using (var response = e.Response as HttpWebResponse)
                    return new Reply(response == null ? -1 : (int)response.StatusCode);
            }
            catch (InvalidDataException) { return new Reply(422); }
            catch (IOException) { return new Reply(-1); }
            catch (Exception) { return new Reply(422); }
        }
        internal void Finish(Reply reply)
        {
            active = null;
            Observe(reply.Status,reply.Data,reply.Live);
        }
        internal void Stop()
        {
            stopped = true;
            Latest = null;
            if (active != null) active.Abort();
        }
    }
}
