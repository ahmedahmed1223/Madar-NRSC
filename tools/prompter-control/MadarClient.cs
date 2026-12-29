using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Cache;
using System.Text;
using System.Web.Script.Serialization;
using Json = System.Collections.Generic.Dictionary<string, object>;

namespace MadarPrompter
{
    internal sealed class MadarError : Exception
    {
        internal readonly string Code;
        internal MadarError(string code, string message) : base(message) { Code = code; }
    }

    internal sealed class CatalogEntry
    {
        internal string Id, Title, Time;
        public override string ToString() { return String.IsNullOrEmpty(Time) ? Title : Time + "   ·   " + Title; }
    }

    // One native, in-memory session bound to the destination confirmed in the picker.
    internal sealed class MadarClient : IDisposable
    {
        private readonly MadarServer server;
        private readonly object selection = new object();
        private string origin;
        private bool chosen, signingIn;
        internal string Origin { get { lock (selection) return origin ?? (origin = server.Read()); } }
        private string Api { get { return Origin + "/api/v1/"; } }
        internal bool RememberFailed { get; private set; }
        private const int Limit = 6 * 1024 * 1024;
        private readonly Func<HttpWebRequest, byte[], Reply> send;
        private readonly Func<string, string, string, string, string, byte[]> readDevice;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = Limit, RecursionLimit = 20 };
        private CookieContainer cookies = new CookieContainer();
        internal bool SignedIn { get; private set; }
        internal bool UsingDevice { get; private set; }

        internal sealed class Reply
        {
            internal int Status;
            internal string Body;
        }

        internal MadarClient() : this(Send, DisplayPrefs.DefaultDirectory, MadarStudioDevice.Read) { }
        internal MadarClient(Func<HttpWebRequest, byte[], Reply> transport, string directory = null,
            Func<string, string, string, string, string, byte[]> device = null)
        {
            send = transport;
            readDevice = device;
            server = new MadarServer(directory);
        }

        internal bool SelectServer(string address)
        {
            lock (selection)
            {
                string canonical;
                if (SignedIn || signingIn || !MadarServer.TryOrigin(address, out canonical)) return false;
                cookies = new CookieContainer();
                origin = canonical;
                chosen = true;
                RememberFailed = false;
                return true;
            }
        }

        internal bool ForgetServer()
        {
            lock (selection)
            {
                var initial = MadarServer.Initial();
                if (SignedIn || signingIn || !server.Save(initial)) return false;
                cookies = new CookieContainer();
                origin = initial;
                chosen = RememberFailed = false;
                return true;
            }
        }

        internal void DiscardSelection()
        {
            lock (selection)
            {
                if (SignedIn || signingIn || !chosen) return;
                cookies = new CookieContainer();
                origin = null;
                chosen = RememberFailed = false;
            }
        }

        private static Reply Send(HttpWebRequest request, byte[] payload)
        {
            HttpWebResponse result;
            try
            {
                if (payload != null)
                {
                    request.ContentLength = payload.Length;
                    using (var stream = request.GetRequestStream()) stream.Write(payload, 0, payload.Length);
                }
                result = (HttpWebResponse)request.GetResponse();
            }
            catch (WebException error)
            {
                result = error.Response as HttpWebResponse;
                if (result == null) throw;
            }
            using (result)
            {
                var reply = new Reply { Status = (int)result.StatusCode };
                if (!result.ContentType.StartsWith("application/json", StringComparison.OrdinalIgnoreCase)) return reply;
                if (result.ContentLength > Limit) throw Invalid();
                using (var stream = result.GetResponseStream())
                using (var output = new MemoryStream())
                {
                    byte[] buf = new byte[16384];
                    int count;
                    while ((count = stream.Read(buf, 0, buf.Length)) > 0)
                    {
                        if (output.Length + count > Limit) throw Invalid();
                        output.Write(buf, 0, count);
                    }
                    reply.Body = new UTF8Encoding(false, true).GetString(output.GetBuffer(), 0, (int)output.Length);
                    return reply;
                }
            }
        }

        private Json Request(string path, object body = null)
        {
            var request = (HttpWebRequest)WebRequest.Create(Api + path);
            request.CookieContainer = cookies;
            if (request.RequestUri.IsLoopback) request.Proxy = null;
            request.AllowAutoRedirect = false;
            request.UseDefaultCredentials = false;
            request.CachePolicy = new RequestCachePolicy(RequestCacheLevel.NoCacheNoStore);
            request.Timeout = request.ReadWriteTimeout = path == "auth/logout" ? 3000 : 15000;
            request.Method = body == null ? "GET" : "POST";
            request.UserAgent = "MadarPrompter/1.0";
            request.Accept = "application/json";
            request.Headers["X-NRCS-Client"] = "web";
            request.Headers["Origin"] = Origin;
            byte[] payload = null;
            if (body != null)
            {
                request.ContentType = "application/json; charset=utf-8";
                payload = Encoding.UTF8.GetBytes(json.Serialize(body));
            }
            Reply result;
            try { result = send(request, payload); }
            finally { if (payload != null) Array.Clear(payload, 0, payload.Length); }
            Json data = Decode(result.Body);
            string code = Value(data, "code") as string;
            if (result.Status != 200 || Object.Equals(Value(data, "success"), false))
            {
                if (path != "auth/login" && (result.Status == 401 || code == "PASSWORD_CHANGE_REQUIRED")) SignedIn = false;
                throw Failure(result.Status, code);
            }
            if (data == null) throw Invalid();
            return data;
        }

        private Json Decode(string body)
        {
            if (body == null || body.Length > Limit) return null;
            try { return json.DeserializeObject(body) as Json; }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
        }

        private static object Value(Json data, string key)
        {
            object value;
            return data != null && data.TryGetValue(key, out value) ? value : null;
        }

        private static string Field(Json data, string key, int max, bool required = false)
        {
            var value = Value(data, key) as string;
            if (value == null || value.Length > max || (required && String.IsNullOrWhiteSpace(value))) throw Invalid();
            return value;
        }

        private static MadarError Invalid() { return new MadarError("INVALID_DATA", "النسخة غير صالحة أو تجاوزت الحجم المسموح."); }
        private static MadarError Failure(int status, string code)
        {
            string message;
            switch (code)
            {
                case "TOTP_REQUIRED": message = "أدخل رمز التحقق من تطبيق المصادقة."; break;
                case "TOTP_INVALID": message = "الرمز غير صحيح أو مستخدم مسبقًا. أدخل رمزًا جديدًا."; break;
                case "TOTP_POLICY": message = "يتطلب الحساب إعداد التحقق بخطوتين. راجع مدير النظام."; break;
                case "TEMP_PASSWORD_EXPIRED": message = "انتهت صلاحية كلمة المرور المؤقتة. راجع مدير النظام."; break;
                case "PASSWORD_CHANGE_REQUIRED": message = "غيّر كلمة المرور في موقع مدار ثم سجّل الدخول مجددًا."; break;
                case "INVALID_CREDENTIALS": message = "البريد الإلكتروني أو كلمة المرور غير صحيحة."; break;
                case "INACTIVE": message = "هذا الحساب موقوف. راجع مدير النظام."; break;
                default:
                    message = status == 401 ? "انتهت الجلسة. سجّل الدخول مجددًا." :
                        status == 403 ? "لا يتيح حسابك قراءة هذه المادة." :
                        status == 404 ? "تعذّر العثور على المادة المطلوبة في مدار." :
                        status == 413 ? "يتجاوز النص حدود الملقّن. قسّمه إلى مواد أقصر." :
                        status == 423 ? "الحساب مقفل مؤقتًا. أعد المحاولة لاحقًا." :
                        status == 429 ? "تكررت المحاولات. انتظر قليلًا ثم أعد المحاولة." :
                        "تعذّر إكمال الطلب في مدار. أعد المحاولة لاحقًا.";
                    break;
            }
            return new MadarError(code, message);
        }

        private bool HasSession()
        {
            return cookies.Count != 0 && cookies.GetCookies(new Uri(Api))["nrcs_sid"] != null;
        }

        private void BeginLogin(string expectedOrigin)
        {
            lock (selection)
            {
                if (SignedIn || signingIn || (expectedOrigin != null && Origin != expectedOrigin)) throw Invalid();
                signingIn = true;
            }
        }

        private void AcceptLogin(bool device)
        {
            UsingDevice = device;
            SignedIn = true;
            RememberFailed = chosen && !server.Save(Origin);
            chosen = RememberFailed;
        }

        internal void Login(string email, string password, string totp, string expectedOrigin = null)
        {
            BeginLogin(expectedOrigin);
            try
            {
                if (HasSession()) Logout();
                var data = Request("auth/login", new { email = email.Trim(), password, totp = totp.Trim(), rememberMe = false });
                if (Object.Equals(Value(data, "mustChangePassword"), true)) throw Failure(403, "PASSWORD_CHANGE_REQUIRED");
                if (!Object.Equals(Value(data, "success"), true) || !HasSession()) throw Invalid();
                AcceptLogin(false);
            }
            finally
            {
                if (!SignedIn && HasSession()) Logout();
                lock (selection) signingIn = false;
            }
        }

        // The first catalog is itself the authorization check. No access token
        // or employee cookie is cached for subsequent device requests.
        internal CatalogEntry[] OpenStudio(string expectedOrigin, DateTime date, string kind)
        {
            if (String.IsNullOrEmpty(expectedOrigin) || readDevice == null) throw Invalid();
            BeginLogin(expectedOrigin);
            try
            {
                cookies = new CookieContainer();
                var rows = ParseCatalog(ReadCopy(date, kind, null, true));
                AcceptLogin(true);
                return rows;
            }
            finally { lock (selection) signingIn = false; }
        }

        private Json ReadCopy(DateTime date, string kind, string id, bool openDevice = false)
        {
            if (kind != "bulletin" && kind != "episode") throw Invalid();
            string day = date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            if (!openDevice && !SignedIn) throw Failure(401, null);
            if (openDevice || UsingDevice)
            {
                try
                {
                    byte[] bytes = readDevice(Origin, id == null ? "prompterCatalog" : "script", kind, day, id);
                    if (bytes == null || bytes.Length == 0 || bytes.Length > Limit) throw Invalid();
                    var data = Decode(new UTF8Encoding(false, true).GetString(bytes));
                    if (data == null || Object.Equals(Value(data, "success"), false)) throw Invalid();
                    return data;
                }
                catch (DecoderFallbackException) { throw Invalid(); }
                catch (MadarStudioDevice.Error error)
                {
                    if (error.Status == 401 || error.Status == 403)
                    {
                        SignedIn = UsingDevice = false;
                        throw new MadarError("DEVICE_DENIED", "تحقّق من الخادم وربط الجهاز في MadarGraphics.exe وموافقة المدير.");
                    }
                    if (error.Status == 409) throw new MadarError("DEVICE_CHANGED", "تغيّرت بيانات مدار. حدّث القائمة وأعد اختيار المادة.");
                    if (error.Status == 503) throw new MadarError("DEVICE_UNAVAILABLE", "تعذّر جلب بيانات الجهاز من مدار. تحقّق من الاتصال وأعد المحاولة.");
                    throw Failure(error.Status, null);
                }
            }
            if (!HasSession()) { SignedIn = false; throw Failure(401, null); }
            string filter = "?date=" + day + "&kind=" + kind;
            return Request(id == null ? "prompter/catalog" + filter : "prompter/script" + filter + "&id=" + Uri.EscapeDataString(id));
        }

        internal CatalogEntry[] Catalog(DateTime date, string kind)
        {
            return ParseCatalog(ReadCopy(date, kind, null));
        }

        private static CatalogEntry[] ParseCatalog(Json data)
        {
            var entries = Value(data, "items") as object[];
            if (entries == null) throw Invalid();
            var result = new List<CatalogEntry>();
            foreach (var item in entries)
            {
                var row = item as Json;
                result.Add(new CatalogEntry {
                    Id = Field(row, "id", 256, true), Title = Field(row, "title", 300),
                    Time = Value(row, "time") == null ? "" : Field(row, "time", 64)
                });
            }
            return result.ToArray();
        }

        internal object Script(DateTime date, string kind, string id)
        {
            if (String.IsNullOrWhiteSpace(id) || id.Length > 256) throw Invalid();
            var data = ReadCopy(date, kind, id);
            var entries = Value(data, "items") as object[];
            var active = Value(data, "active");
            if (!Object.Equals(Value(data, "version"), 1) || entries == null || entries.Length == 0 ||
                entries.Length > 500 || !(active is int) || (int)active < 0 || (int)active >= entries.Length) throw Invalid();
            var items = new List<object>();
            int total = 0;
            foreach (var item in entries)
            {
                var row = item as Json;
                string text = Field(row, "text", 40000);
                total += text.Length;
                if (total > 500000) throw Invalid();
                var copy = new Json {
                    { "id", Field(row, "id", 256, true) }, { "title", Field(row, "title", 300) }, { "text", text }
                };
                var cue = Value(row, "presenterNote") as string;
                if (!String.IsNullOrWhiteSpace(cue) && cue.Length <= 300 &&
                    !System.Text.RegularExpressions.Regex.IsMatch(cue,@"[\u0000-\u001f\u007f-\u009f\u2028\u2029]|<[^>]*>"))
                    copy["presenterNote"] = cue.Trim();
                items.Add(copy);
            }
            // Only prompter fields cross the loopback boundary, never raw server envelopes.
            return new { version = 1, title = Field(data, "title", 300), active, items };
        }

        internal void Logout()
        {
            SignedIn = UsingDevice = false;
            try { if (HasSession()) Request("auth/logout", new { }); }
            catch (Exception) { /* Local sign-out must still complete when offline. */ }
            finally { cookies = new CookieContainer(); }
        }
        public void Dispose() { Logout(); }
    }
}
