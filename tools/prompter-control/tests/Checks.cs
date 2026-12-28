using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Web.Script.Serialization;
using System.Drawing;
using System.Windows.Forms;

namespace MadarPrompter
{
    // Run with tests/check.ps1. No Application.Run, tray or browser is launched.
    internal static class Checks
    {
        private static int checks;
        private static void Expect(bool condition, string description)
        {
            if (!condition) throw new Exception(description);
            checks++;
        }
        private static string Json(string client, int ack)
        {
            return new JavaScriptSerializer().Serialize(new { client, ack, title = "أخبار المساء", blank = false, playing = true, wpm = 165 });
        }
        private static string Request(Uri uri, string method, string path, string headers, string body = "")
        {
            byte[] bytes = Encoding.UTF8.GetBytes(method + " " + path + " HTTP/1.1\r\n" + headers +
                "Content-Length: " + Encoding.UTF8.GetByteCount(body) + "\r\nConnection: close\r\n\r\n" + body);
            using (var client = new TcpClient())
            {
                client.Connect(IPAddress.Loopback, uri.Port);
                client.ReceiveTimeout = 3000;
                using (var stream = client.GetStream())
                {
                    stream.Write(bytes, 0, bytes.Length);
                    using (var reader = new StreamReader(stream, Encoding.UTF8)) return reader.ReadToEnd();
                }
            }
        }
        private static bool Status(string response, int status)
        {
            return response.StartsWith("HTTP/1.1 " + status + " ", StringComparison.Ordinal);
        }
        private static string Body(string response)
        {
            return response.Substring(response.IndexOf("\r\n\r\n", StringComparison.Ordinal) + 4);
        }
        private static void Click(Form form, string key)
        {
            var button = (Button)form.Controls[key];
            Expect(button.Enabled, "enabled action " + key);
            // PerformClick ignores invisible buttons. Raise their genuine Click
            // event directly so the OS desktop and default browser stay untouched.
            typeof(Button).GetMethod("OnClick", BindingFlags.Instance | BindingFlags.NonPublic)
                .Invoke(button, new object[] { EventArgs.Empty });
        }
        private static void Reject(Action command, string code)
        {
            try { command(); throw new Exception("accepted invalid reply " + code); }
            catch (MadarError e) { Expect(e.Code == code, "rejection for " + code); }
        }
        private static object Field(MadarPicker form, string name)
        {
            return typeof(MadarPicker).GetField(name, BindingFlags.NonPublic | BindingFlags.Instance).GetValue(form);
        }
        private static void ClickAndWait(MadarPicker form, string field)
        {
            var button = (Button)Field(form, field);
            Expect(button.Enabled && !form.Visible, "hidden enabled button " + field);
            typeof(Button).GetMethod("OnClick", BindingFlags.Instance | BindingFlags.NonPublic)
                .Invoke(button, new object[] { EventArgs.Empty });
            var watch = System.Diagnostics.Stopwatch.StartNew();
            while (!form.IsDisposed && (bool)Field(form, "busy") && watch.ElapsedMilliseconds < 5000)
            {
                Application.DoEvents();
                System.Threading.Thread.Sleep(5);
            }
            Expect(!(bool)Field(form, "busy"), "native dialog finishes request");
        }
        private static void TestPicker()
        {
            var state = new Controller(() => 0L);
            string response;
            string empty = Json("reader", 0).Replace("أخبار المساء", "").Replace("\"playing\":true", "\"playing\":false");
            state.Poll(empty, out response);
            int attempts = 0, scripts = 0, catalogs = 0;
            string filter = "";
            Func<HttpWebRequest, byte[], MadarClient.Reply> fake = (request, payload) => {
                var result = new MadarClient.Reply { Status = 200, Body = "{\"success\":true}" };
                switch (request.RequestUri.AbsolutePath)
                {
                    case "/api/v1/auth/login":
                        if (++attempts == 1) { result.Status = 401; result.Body = "{\"code\":\"TOTP_REQUIRED\"}"; }
                        else request.CookieContainer.Add(request.RequestUri, new Cookie("nrcs_sid", "synthetic", "/") { Secure = true });
                        break;
                    case "/api/v1/prompter/catalog":
                        catalogs++;
                        filter = request.RequestUri.Query;
                        result.Body = "{\"items\":[{\"id\":\"test\",\"title\":\"نشرة اختبار\",\"time\":\"09:00\"}]}";
                        break;
                    case "/api/v1/prompter/script":
                        scripts++;
                        result.Body = "{\"version\":1,\"title\":\"حلقة\",\"active\":0,\"items\":[{\"id\":\"1\",\"title\":\"فقرة\",\"text\":\"نص تجريبي\"}]}";
                        break;
                }
                return result;
            };
            using (var api = new MadarClient(fake))
            using (var picker = new MadarPicker(api, state, state.Read().Generation))
            {
                IntPtr handle = picker.Handle;
                var email = (TextBox)Field(picker, "email");
                var password = (TextBox)Field(picker, "password");
                var code = (TextBox)Field(picker, "code");
                var list = (ListBox)Field(picker, "list");
                Expect(password.UseSystemPasswordChar && code.UseSystemPasswordChar, "masked fields");
                email.Text = "reader@example.invalid"; password.Text = "synthetic";
                ClickAndWait(picker, "signIn");
                Expect(!api.SignedIn && password.Text.Length > 0 && ((Label)Field(picker, "message")).Text.Contains("رمز التحقق"),
                    "second step on required TOTP");
                code.Text = "111111";
                ClickAndWait(picker, "signIn");
                Expect(api.SignedIn && email.Text == "" && password.Text == "" && code.Text == "", "private fields cleared");
                Expect(catalogs == 1 && scripts == 0 && list.Items.Count == 1 && list.SelectedIndex == -1 &&
                    !((Button)Field(picker, "load")).Enabled, "login never auto-selects or loads");
                list.SelectedIndex = 0;
                ((ComboBox)Field(picker, "kind")).SelectedIndex = 1;
                ((DateTimePicker)Field(picker, "date")).Value = new DateTime(2026, 12, 27);
                Expect(list.Items.Count == 0 && !((Button)Field(picker, "load")).Enabled, "new filters clear previous selection");
                ClickAndWait(picker, "refresh");
                Expect(filter == "?date=2026-12-27&kind=episode" && scripts == 0, "date and kind feed catalog");
                list.SelectedIndex = 0;
                ClickAndWait(picker, "load");
                state.Poll(empty, out response);
                Expect(scripts == 1 && response.Contains("نص تجريبي"), "selected native copy reaches active controller");
            }
        }
        private static void TestMadar()
        {
            var expected = "/auth/login";
            var json = new JavaScriptSerializer { MaxJsonLength = 6 * 1024 * 1024 };
            var reply = new MadarClient.Reply();
            CookieContainer jar = null;
            bool setCookie = false;
            int logout = 0, calls = 0;
            string otp = "";
            Func<HttpWebRequest, byte[], MadarClient.Reply> fake = (request, payload) => {
                calls++;
                var path = request.RequestUri.PathAndQuery;
                Expect(request.RequestUri.GetLeftPart(UriPartial.Authority) == "https://aqwork.tech" &&
                    !request.AllowAutoRedirect && !request.UseDefaultCredentials &&
                    request.CachePolicy.Level == System.Net.Cache.RequestCacheLevel.NoCacheNoStore &&
                    request.Headers["X-NRCS-Client"] == "web", "fixed private HTTPS client");
                if (path == "/api/v1/auth/logout")
                {
                    logout++;
                    Expect(request.Method == "POST" && request.CookieContainer == jar, "private logout");
                    return new MadarClient.Reply { Status = 200, Body = "{\"success\":true}" };
                }
                Expect(path == "/api/v1" + expected, "unexpected request " + path);
                if (expected == "/auth/login")
                {
                    Expect(request.Method == "POST" && Encoding.UTF8.GetString(payload) ==
                        json.Serialize(new { email = "demo@example.invalid", password = "demo", totp = otp, rememberMe = false }),
                        "login shape with one-time code and no remember");
                    if (setCookie)
                    {
                        Expect(jar != request.CookieContainer, "new private container for each session");
                        jar = request.CookieContainer;
                        jar.Add(request.RequestUri, new Cookie("nrcs_sid", "synthetic", "/") { Secure = true, HttpOnly = true });
                    }
                }
                else Expect(jar == request.CookieContainer && request.Method == "GET" && payload == null, "read-only copy");
                return reply;
            };
            long now = 0;
            var controller = new Controller(() => now);
            string response;
            controller.Poll(Json("tab", 0), out response);
            var target = controller.Read().Generation;
            var date = new DateTime(2026, 12, 27);
            using (var api = new MadarClient(fake))
            {
                using (var picker = new MadarPicker(api, controller, target))
                    Expect(!picker.Visible && calls == 0, "no sign-in without operator");
                Action login = () => api.Login("demo@example.invalid", "demo", otp);
                Reject(() => api.Catalog(date, "episode"), null);
                Expect(calls == 0, "no anonymous catalog");
                foreach (string code in new[] { "INVALID_CREDENTIALS", "TOTP_REQUIRED", "TOTP_INVALID", "TOTP_POLICY",
                    "TEMP_PASSWORD_EXPIRED", "INACTIVE", "LOCKED" })
                {
                    reply.Status = code == "LOCKED" ? 423 : 401;
                    reply.Body = json.Serialize(new { success = false, code });
                    Reject(login, code);
                }
                otp = "111111";
                reply.Body = "{\"success\":true,\"mustChangePassword\":false}";
                reply.Status = 302;
                Reject(login, null);
                reply.Status = 200;
                Reject(login, "INVALID_DATA");
                setCookie = true;
                reply.Body = "{\"success\":true,\"mustChangePassword\":true}";
                Reject(login, "PASSWORD_CHANGE_REQUIRED");
                Expect(!api.SignedIn && logout == 1, "must-change session discarded");
                reply.Body = "{\"success\":true,\"mustChangePassword\":false}";
                login();
                Expect(api.SignedIn, "synthetic session");
                expected = "/prompter/catalog?date=2026-12-27&kind=bulletin";
                reply.Body = "{\"items\":[{\"id\":\"a\",\"title\":\"نشرة المساء\",\"time\":\"19:00\"}]}";
                var catalog = api.Catalog(date, "bulletin");
                Expect(catalog.Length == 1 && catalog[0].ToString().Contains("نشرة المساء"), "Arabic catalog");
                expected = "/prompter/catalog?date=2026-12-27&kind=episode";
                reply.Status = 403; reply.Body = "{\"code\":\"FORBIDDEN\"}";
                Reject(() => api.Catalog(date, "episode"), "FORBIDDEN");
                reply.Status = 200; reply.Body = "{\"items\":[]}";
                Expect(api.Catalog(date, "episode").Length == 0 && api.SignedIn, "empty filtered catalog");
                expected = "/prompter/script?date=2026-12-27&kind=episode&id=a";
                reply.Body = "{\"items\":[]}";
                Reject(() => api.Script(date, "episode", "a"), "INVALID_DATA");
                var items = new object[500];
                for (int i = 0; i < items.Length; i++)
                    items[i] = new { id = "s" + i, title = "الفقرة " + i, text = new string('ع', 1000), privateField = "secret" };
                reply.Body = json.Serialize(new { version = 1, title = "نشرة", active = 0, items, privateField = "secret" });
                var script = api.Script(date, "episode", "a");
                using (var picker = new MadarPicker(api, controller, target))
                {
                    int confirmations = 0;
                    picker.Deliver(script, () => { confirmations++; return false; });
                    controller.Poll(Json("tab", 0), out response);
                    Expect(confirmations == 1 && response == "{\"commands\":[]}", "declined replacement keeps prior script");
                    picker.Deliver(script, () => { confirmations++; return true; });
                    controller.Poll(Json("tab", 0), out response);
                    Expect(confirmations == 2 && response.Length > 500000 && !response.Contains("secret") &&
                        response.Contains("\"action\":\"load\"") && response.Contains("الفقرة 499"), "500k clean Arabic copy");
                    controller.Poll(Json("tab", 1), out response);
                    Expect(response == "{\"commands\":[]}", "ack releases copy");
                    picker.Deliver(script, () => { controller.Poll(Json("new", 0), out response); return true; });
                    controller.Poll(Json("new", 0), out response);
                    Expect(response == "{\"commands\":[]}", "handoff during confirmation blocks transfer");
                }
                items[0] = new { id = "s0", title = "نص", text = new string('ع', 1001) };
                reply.Body = json.Serialize(new { version = 1, title = "نشرة", active = 0, items });
                Reject(() => api.Script(date, "episode", "a"), "INVALID_DATA");
                controller.EnqueueScript(script, controller.Read().Generation);
                now += 3000;
                controller.Poll(Json("new", 0), out response);
                Expect(response == "{\"commands\":[]}", "loss releases pending script");
                reply.Status = 401; reply.Body = "{\"code\":\"UNAUTHENTICATED\"}";
                Reject(() => api.Script(date, "episode", "a"), "UNAUTHENTICATED");
                Expect(!api.SignedIn, "expired session");
            }
            Expect(logout == 2, "sign-out on exit");
        }
        [STAThread]
        private static void Main(string[] args)
        {
            long clock = 0;
            var state = new Controller(delegate { return clock; });
            var host = new LocalHost(state);
            var uri = new Uri(host.Url);
            const string a = "test-client-a", b = "test-client-b";
            string path = new Uri(uri, "./").AbsolutePath;
            string headers = "Host: " + uri.Authority + "\r\n";
            string origin = "Origin: http://" + uri.Authority + "\r\n";
            const string type = "Content-Type: application/json; charset=UTF-8\r\n";
            Func<string, string> post = body => Request(uri, "POST", path + "control", headers + origin + type, body);
            Func<string, string> picker = body => Request(uri, "POST", path + "open-madar", headers + origin + type, body);
            try
            {
                Expect(uri.Host == "127.0.0.1" && path.Length >= 34 && uri.Query == "?portable=1", "ephemeral local address and secret");
                foreach (string item in new[] { "index.html", "app.js", "app.css" })
                {
                    var response = Request(uri, "GET", path + item + (item == "index.html" ? uri.Query : ""), headers);
                    Expect(Status(response, 200), "embedded asset " + item);
                    Expect(Body(response) == File.ReadAllText(Path.Combine(args[0], item)), "exact UTF-8 " + item);
                    Expect(response.Contains("Cache-Control: no-store") && response.Contains("frame-ancestors 'none'"), "local policy");
                }
                Expect(Status(Request(uri, "GET", path + "?portable=1&display=1", headers), 200), "display URL");
                Expect(Status(Request(uri, "GET", "/", headers), 404), "no root listing");
                Expect(Status(Request(uri, "GET", path + "../app.js", headers), 404), "strict asset names");
                Expect(Status(Request(uri, "GET", path, "Host: localhost\r\n"), 403), "only assigned host");
                Expect(Status(Request(uri, "POST", path + "control", headers + type, Json(a, 0)), 403), "missing Origin");
                Expect(Status(Request(uri, "POST", path + "control", headers + "Origin: null\r\n" + type, Json(a, 0)), 403), "wrong Origin");
                Expect(Status(Request(uri, "POST", path + "control", headers + origin, Json(a, 0)), 415), "only JSON");
                Expect(Status(post("{"), 400) && Status(post("{}"), 400), "incomplete status");
                Expect(Status(post(Json(a, 0).Replace("165", "false")), 400), "invalid speed");
                Expect(!state.Read().Connected && !state.Enqueue("next", 0), "offline buttons");
                Expect(Status(picker("{\"client\":\"test-client-a\"}"), 409), "picker requires live tab");
                Expect(Status(Request(uri, "POST", path + "open-madar", headers + type, "{}"), 403), "picker requires same origin");
                Expect(Body(post(Json(a, 0))) == "{\"commands\":[]}", "initial response");
                Expect(Status(picker("{\"client\":\"test-client-b\"}"), 409), "another tab cannot request access");
                Expect(Status(picker("{\"client\":\"test-client-a\",\"email\":\"invalid\"}"), 400), "no credentials on loopback");
                Expect(Status(picker("{\"client\":\"test-client-a\"}"), 200), "active tab can request native picker");
                var active = state.Read();
                Expect(active.Connected && active.Title == "أخبار المساء" && active.Playing && !active.Blank && active.Wpm == 165, "display state");
                Expect(!state.Enqueue("unknown", active.Generation) && state.Enqueue("next", active.Generation) &&
                    state.Enqueue("pause", active.Generation), "only supported actions");
                string pending = Body(post(Json(a, 0)));
                Expect(pending == "{\"commands\":[{\"id\":1,\"action\":\"next\"},{\"id\":2,\"action\":\"pause\"}]}", "ordered commands only");
                Expect(Body(post(Json(a, 0))) == pending, "retry unacknowledged commands");
                Expect(Body(post(Json(a, 1))) == "{\"commands\":[{\"id\":2,\"action\":\"pause\"}]}", "partial acknowledgment");
                Expect(Status(post(Json(a, 9999)), 400), "reject future acknowledgments");
                Expect(Body(post(Json(b, 0))) == "{\"commands\":[]}", "replacement resets queue");
                Expect(Status(post(Json(a, 0)), 409), "retired tab cannot reclaim");
                Expect(!state.Enqueue("next", active.Generation), "no stale window input");
                Expect(state.Enqueue("prev", state.Read().Generation) && Body(post(Json(b, 0))).Contains("\"id\":3"), "monotonic IDs across clients");
                clock += 3000;
                Expect(!state.Read().Connected && state.Read().Title == "" && !state.Enqueue("play", 0), "expired status cleared");
                Expect(Body(post(Json(b, 0))) == "{\"commands\":[]}", "no replay after loss");
                Expect(Status(post(Json(a, 0)), 409), "retired client stays retired");
                using (var form = new ControlWindow(host, state))
                using (var image = new Bitmap(form.ClientSize.Width, form.ClientSize.Height))
                {
                    form.Sync();
                    Expect(!form.Visible, "hidden form test");
                    // Windows omits children of invisible forms in DrawToBitmap.
                    using (Graphics g = Graphics.FromImage(image)) g.Clear(form.BackColor);
                    foreach (Control child in form.Controls)
                    {
                        Expect(form.ClientRectangle.Contains(child.Bounds), "control clipped: " + child.Text);
                        child.DrawToBitmap(image, child.Bounds);
                    }
                    image.Save(Path.Combine(args[1], "window.png"));
                    foreach (var key in new[] { "play", "prev", "next", "restart", "slower", "faster", "black" })
                        Click(form, key);
                    var actions = Body(post(Json(b, 0)));
                    foreach (var expected in new[] { "pause", "prev", "next", "restart", "slower", "faster", "black" })
                        Expect(actions.Contains("\"action\":\"" + expected + "\""), "wired " + expected);
                    var paused = Json(b, 10).Replace("\"blank\":false", "\"blank\":true")
                        .Replace("\"playing\":true", "\"playing\":false");
                    Expect(Body(post(paused)) == "{\"commands\":[]}", "acknowledged all buttons");
                    form.Sync();
                    Expect(!form.Controls["play"].Enabled, "no play while blank");
                    Click(form, "black");
                    Expect(Body(post(paused)) == "{\"commands\":[{\"id\":11,\"action\":\"show\"}]}", "unblank follows web state");
                    var ready = Json(b, 11).Replace("\"playing\":true", "\"playing\":false");
                    Expect(Body(post(ready)) == "{\"commands\":[]}", "acknowledge unblank");
                    form.Sync();
                    Click(form, "play");
                    Expect(Body(post(ready)) == "{\"commands\":[{\"id\":12,\"action\":\"play\"}]}", "play after unblank");
                    Expect(Status(post(Json(b, 12).Replace("أخبار المساء", "")), 200), "web connected without a script");
                    form.Sync();
                    Expect(!form.Controls["play"].Enabled && !form.Controls["next"].Enabled, "no action before import");
                    Expect(form.Controls["madar"].Enabled, "can connect to Madar before local file import");
                    IntPtr handle = form.Handle;
                    form.Close();
                    Expect(!form.IsDisposed && !form.Visible && form.IsHandleCreated, "X hides to tray");
                    Expect(Status(post(Json(b, 12)), 200) && state.Read().Playing, "reading continues after X");
                    clock += 3000;
                    form.Sync();
                    Expect(!form.Controls["play"].Enabled && !form.Controls["black"].Enabled, "offline controls disabled");
                    Expect(!form.Controls["madar"].Enabled, "picker disabled while disconnected");
                    Expect(form.Controls["web"].Enabled, "can reopen browser while disconnected");
                    Click(form, "quit");
                    Expect(form.IsDisposed, "only explicit exit closes window");
                }
            }
            finally { host.Dispose(); host.Dispose(); }
            try { Request(uri, "GET", path, headers); throw new Exception("listener still active"); }
            catch (SocketException) { checks++; }
            using (var reopened = new LocalHost(new Controller(delegate { return clock; })))
            {
                var next = new Uri(reopened.Url);
                Expect(next.AbsolutePath != uri.AbsolutePath, "secret rotates on reopen");
                Expect(Status(Request(next, "GET", path, "Host: " + next.Authority + "\r\n"), 404), "old URL blocked");
            }
            TestMadar();
            TestPicker();
            Console.WriteLine("PASS " + checks + " local prompter checks");
        }
    }
}
