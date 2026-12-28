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

    // One native, in-memory session. No shared browser cookies, configurable URL or proxy through localhost.
    internal sealed class MadarClient : IDisposable
    {
        internal const string Origin = "https://aqwork.tech";
        private const string Api = Origin + "/api/v1/";
        private const int Limit = 6 * 1024 * 1024;
        private readonly Func<HttpWebRequest, byte[], Reply> send;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = Limit, RecursionLimit = 20 };
        private CookieContainer cookies = new CookieContainer();
        internal bool SignedIn { get; private set; }

        internal sealed class Reply
        {
            internal int Status;
            internal string Body;
        }

        internal MadarClient() : this(Send) { }
        internal MadarClient(Func<HttpWebRequest, byte[], Reply> transport) { send = transport; }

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
            Json data = null;
            if (result.Body != null && result.Body.Length <= Limit)
            {
                try { data = json.DeserializeObject(result.Body) as Json; }
                catch (ArgumentException) { }
                catch (InvalidOperationException) { }
            }
            string code = Value(data, "code") as string;
            if (result.Status != 200 || Object.Equals(Value(data, "success"), false))
            {
                if (path != "auth/login" && (result.Status == 401 || code == "PASSWORD_CHANGE_REQUIRED")) SignedIn = false;
                throw Failure(result.Status, code);
            }
            if (data == null) throw Invalid();
            return data;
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
            return cookies.GetCookies(new Uri(Api))["nrcs_sid"] != null;
        }

        internal void Login(string email, string password, string totp)
        {
            if (SignedIn) throw Invalid();
            if (HasSession()) Logout();
            try
            {
                var data = Request("auth/login", new { email = email.Trim(), password, totp = totp.Trim(), rememberMe = false });
                if (Object.Equals(Value(data, "mustChangePassword"), true)) throw Failure(403, "PASSWORD_CHANGE_REQUIRED");
                if (!Object.Equals(Value(data, "success"), true) || !HasSession()) throw Invalid();
                SignedIn = true;
            }
            finally { if (!SignedIn && HasSession()) Logout(); }
        }

        private string Filter(DateTime date, string kind)
        {
            if (!SignedIn || !HasSession()) { SignedIn = false; throw Failure(401, null); }
            if (kind != "bulletin" && kind != "episode") throw Invalid();
            return "?date=" + date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) + "&kind=" + kind;
        }

        internal CatalogEntry[] Catalog(DateTime date, string kind)
        {
            var data = Request("prompter/catalog" + Filter(date, kind));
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
            var data = Request("prompter/script" + Filter(date, kind) + "&id=" + Uri.EscapeDataString(id));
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
                items.Add(new { id = Field(row, "id", 256, true), title = Field(row, "title", 300), text });
            }
            // Only prompter fields cross the loopback boundary, never raw server envelopes.
            return new { version = 1, title = Field(data, "title", 300), active, items };
        }

        internal void Logout()
        {
            SignedIn = false;
            try { if (HasSession()) Request("auth/logout", new { }); }
            catch (Exception) { /* Local sign-out must still complete when offline. */ }
            finally { cookies = new CookieContainer(); }
        }
        public void Dispose() { Logout(); }
    }
}
