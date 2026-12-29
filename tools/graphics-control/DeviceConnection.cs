using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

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
            get { return MadarStudioDevice.ProfilePath; }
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
            string[] pieces = MadarStudioDevice.ReadProfile(path);
            if (pieces == null) return null;
            Uri parsed;
            if (!TryOrigin(pieces[1],out parsed)) throw new InvalidDataException();
            return new DeviceProfile(parsed,pieces[2],pieces[0] == "1");
        }

        internal Transfer Sync(HttpWebRequest request,string snapshot,string state,string selector=null)
        {
            if (request.RequestUri != new Uri(Origin,"/api/v1/graphics-control/devices/sync")) throw new InvalidOperationException();
            return Transfer.Fetch(request,token,snapshot,state,selector);
        }
    }

    // Anonymous, operator-initiated readiness only. No reference to a stored
    // profile, sync state, device credentials, playlist or output controller.
    internal sealed class ServerProbe
    {
        internal enum Result { Ready, Unavailable, Redirect, Unexpected, Certificate, Network }
        private readonly HttpWebRequest request;
        internal ServerProbe(Uri address)
        {
            Uri origin;
            if (address==null || !DeviceProfile.TryOrigin(address.OriginalString,out origin)) throw new InvalidDataException();
            ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;
            request=(HttpWebRequest)WebRequest.Create(new Uri(origin,"/api/ready"));
            request.Method="GET";
            request.AllowAutoRedirect=false;
            request.UseDefaultCredentials=false;
            request.CookieContainer=null;
            request.KeepAlive=false;
            request.Timeout=request.ReadWriteTimeout=5000;
            request.CachePolicy=new System.Net.Cache.RequestCachePolicy(System.Net.Cache.RequestCacheLevel.NoCacheNoStore);
            if (origin.IsLoopback) request.Proxy=null;
        }
        internal void Cancel() { request.Abort(); }
        internal Result Check()
        {
            try
            {
                using (var timeout=new System.Threading.Timer(_=>Cancel(),null,6500,-1))
                {
                    HttpWebResponse response;
                    try { response=(HttpWebResponse)request.GetResponse(); }
                    catch (WebException error)
                    {
                        response=error.Response as HttpWebResponse;
                        if (response==null) return error.Status==WebExceptionStatus.TrustFailure ||
                            error.Status==WebExceptionStatus.SecureChannelFailure ? Result.Certificate : Result.Network;
                    }
                    using (response) return Parse(response);
                }
            }
            catch (IOException) { return Result.Network; }
            catch (Exception) { return Result.Unexpected; }
        }
        private static Result Parse(HttpWebResponse response)
        {
            int code=(int)response.StatusCode;
            if (code>=300 && code<400) return Result.Redirect;
            if ((code!=200 && code!=503) || response.ContentLength>4096 ||
                !String.Equals(response.ContentType.Split(';')[0].Trim(),"application/json",StringComparison.OrdinalIgnoreCase))
                return Result.Unexpected;
            byte[] bytes=new byte[4097];
            int length=0, n;
            using (var input=response.GetResponseStream())
                while ((n=input.Read(bytes,length,bytes.Length-length))!=0)
                    if ((length+=n)>4096) return Result.Unexpected;
            var json=new UTF8Encoding(false,true).GetString(bytes,0,length);
            var body=new JavaScriptSerializer { RecursionLimit=4 }.DeserializeObject(json) as Dictionary<string,object>;
            object status, database;
            if (body==null || !body.TryGetValue("status",out status) || !body.TryGetValue("database",out database) ||
                !(database is bool)) return Result.Unexpected;
            if (code==200 && status as string=="ready" && (bool)database) return Result.Ready;
            return code==503 && status as string=="unavailable" && !(bool)database ? Result.Unavailable : Result.Unexpected;
        }
        internal static string Explain(Result state)
        {
            switch(state)
            {
                case Result.Ready: return Ui.T("الخادم جاهز. راجع ربط الجهاز بالمحطة وصلاحياته في مدار.");
                case Result.Unavailable: return Ui.T("وصلنا إلى الخادم وهو غير جاهز حاليًا. أعد الفحص لاحقًا.");
                case Result.Redirect: return Ui.T("أعاد الخادم التوجيه. أدخل العنوان الأساسي النهائي مباشرة.");
                case Result.Certificate: return Ui.T("تعذّر تأمين الاتصال. راجع شهادة الخادم واسمه مع مسؤول الشبكة.");
                case Result.Network: return Ui.T("تعذّر الوصول إلى الخادم. راجع الشبكة والعنوان والمنفذ.");
                default: return Ui.T("لم يصل ردّ جاهزية صالح من مدار. تحقّق من العنوان.");
            }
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
        internal DateTime? LastConfirmed { get; private set; }
        internal int Denials { get; private set; }
        internal bool Connected { get { return !stopped && Profile.Enabled && (Status == 200 || Status == 204); } }
        internal bool Offline { get { return !stopped && Profile.Enabled && (Status == -1 || Status >= 500 || Status == 429); } }
        internal bool Busy { get { return active != null; } }
        internal string Describe(string current,DateTime now)
        {
            if (!Profile.Enabled || stopped) return Ui.T("المزامنة معطّلة. بعد تسجيل البصمة فعّل المزامنة واحفظ الإعدادات.");
            if (Offline) current=Ui.T("الجهاز بلا اتصال. تعذّر تأكيد القائمة الحالية. استخدم نسخة محلية عند الحاجة.");
            if (!LastConfirmed.HasValue) return current;
            if (Connected && now-LastConfirmed.Value>TimeSpan.FromSeconds(30))
                current=Ui.T("قراءة المزامنة قديمة. أعد المزامنة قبل الاعتماد عليها.");
            return current+Ui.T("\r\nآخر تأكيد للقائمة ")+LastConfirmed.Value.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss");
        }
        internal string Message
        {
            get
            {
                if (!Profile.Enabled || stopped) return Ui.T("اتصال مدار معطّل على هذا الجهاز.");
                if (Status == 403) return Ui.T("الجهاز غير مسجّل أو لا يملك صلاحية الوصول. راجع إعداداته في مدار.");
                if (Selection!=null && (Status==409 || Status==404)) return Ui.T("القائمة المختارة لم تعد متاحة. اختر قائمة أخرى من مدار.");
                if (Status == 409) return Ui.T("متصل بمدار · بانتظار نشرة معتمدة لهذا الجهاز.");
                if (Connected) return Ui.T("متصل بمدار · ") + Latest.Title;
                if (Status == 0) return Ui.T("جارٍ الاتصال بمدار…");
                return (Offline ? Ui.T("الاتصال متعذّر") : Ui.T("تعذّر التحقق من ردّ مدار")) + Ui.T(" · إعادة المحاولة بعد ") + Delay/1000 + Ui.T(" ث");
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
            if (Connected) LastConfirmed=DateTime.UtcNow;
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
