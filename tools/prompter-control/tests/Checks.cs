using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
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
        private static string Json(string client, int ack, bool? manual = null)
        {
            if (manual.HasValue)
                return new JavaScriptSerializer().Serialize(new { client, ack, title = "أخبار المساء", blank = false, playing = false, wpm = 165, manual });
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
        private static object Field(Form form, string name)
        {
            return form.GetType().GetField(name, BindingFlags.NonPublic | BindingFlags.Instance).GetValue(form);
        }
        private static void ClickAndWait(MadarPicker form, string field)
        {
            // Hidden forms have no Application.Run loop. Keep continuations on
            // the same UI thread while this harness pumps its own message loop.
            if (!(System.Threading.SynchronizationContext.Current is WindowsFormsSynchronizationContext))
                System.Threading.SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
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
        // Resolve MadarInstall.Source relative to a synthetic application root.
        // Never put a hint beside an installed executable or use a real profile.
        public sealed class InstallationProbe : MarshalByRefObject
        {
            public string Source() { return MadarInstall.Source; }
            public string Initial() { return MadarServer.Initial(); }
            public string Selected() { return new MadarServer(AppDomain.CurrentDomain.BaseDirectory).Read(); }
        }
        private static void TestInstallOrigin(string output)
        {
            string folder = Path.Combine(output, "install-" + Guid.NewGuid().ToString("N"));
            string file = Path.Combine(folder, "madar-origin.json");
            string prefs = Path.Combine(folder, "server.txt");
            Directory.CreateDirectory(folder);
            var domain = AppDomain.CreateDomain("install-test", null, new AppDomainSetup { ApplicationBase = folder });
            try
            {
                var probe = (InstallationProbe)domain.CreateInstanceFromAndUnwrap(
                    typeof(InstallationProbe).Assembly.Location, typeof(InstallationProbe).FullName);
                const string station = "https://newsroom.example.invalid:9443";
                const string valid = "{\"version\":1,\"origin\":\"" + station + "\"}";
                Expect(probe.Source() == null && probe.Initial() == MadarServer.Default, "absent installation hint");
                File.WriteAllText(file, valid);
                Expect(probe.Source() == station && probe.Initial() == station && probe.Selected() == station,
                    "portable installer HTTPS origin resolves beside the app and retains the port");
                Expect(!File.Exists(prefs) && File.ReadAllText(file) == valid, "reading the installation creates no login state");
                File.WriteAllText(prefs, "https://chosen.example.invalid");
                Expect(probe.Selected() == "https://chosen.example.invalid" && probe.Initial() == station,
                    "explicitly saved address takes precedence over a packaged hint");
                File.Delete(prefs);
                Expect(probe.Selected() == station, "forgetting a saved address restores the packaged station");
                using (new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.None))
                    Expect(probe.Initial() == MadarServer.Default, "unreadable hint has a safe fallback");
                File.WriteAllText(file, "{\r\n \"origin\": \"" + station + "\", \"version\": 1\r\n}");
                Expect(probe.Selected() == station, "installation keys may be reordered");
                foreach (var malformed in new[] { "", "{", "null", "[]", "{}", "{\"version\":1}",
                    "{\"origin\":\"https://alone.invalid\"}", "{\"version\":1,\"origin\":false}",
                    valid.Replace(":1,", ":2,"), valid.Replace(":1,", ":\"1\","),
                    valid.Replace("}", ",\"token\":\"private\"}"), valid + new string(' ',2049),
                    valid.Replace("\"version\"", "version"), valid.Replace("\"origin\"", "origin"),
                    valid.Replace("}", ",\"origin\":\"https://second.invalid\"}"),
                    valid.Replace("}", ",\"version\":1}"), valid.Replace(station, station + "/"),
                    valid.Replace("\"", "'"), valid + valid, valid + "\0" })
                {
                    File.WriteAllText(file, malformed);
                    Expect(probe.Source() == null && probe.Initial() == MadarServer.Default, "reject malformed, unsupported or oversized hint");
                }
                File.WriteAllBytes(file, new byte[] { 0xc3, 0x28 });
                Expect(probe.Source() == null && probe.Initial() == MadarServer.Default, "invalid UTF-8 is ignored");
                foreach (var unsafeOrigin in new[] { "http://outside.invalid", "https://u:p@host.invalid", station + "/api",
                    station + "?token=x", station + "#ticket", "file:///folder", "" })
                {
                    File.WriteAllText(file, valid.Replace(station, unsafeOrigin));
                    Expect(probe.Selected() == MadarServer.Default, "consumer revalidates installation origin");
                }
            }
            finally
            {
                AppDomain.Unload(domain);
                File.Delete(file);
                File.Delete(prefs);
                Directory.Delete(folder);
            }
        }
        private static void TestServerSelection(string output)
        {
            string canonical;
            foreach (string address in new[] { "https://madar.example.org/", "https://10.0.0.4:9443", "https://[2001:db8::2]",
                "http://localhost:3010", "http://127.0.0.1:3010/", "http://[::1]:3010" })
                Expect(MadarServer.TryOrigin(address, out canonical), "accept server " + address);
            foreach (string address in new[] { "", "https://", "http://madar.example.org", "http://10.0.0.4:3000",
                "http://127.0.0.1.example.org", "http://127.1", "http://0x7f000001", "http://127.0.0.2", "http://[::2]",
                "https://user:pass@host", "https://example.org/news", "https://example.org//", "https://example.org/..",
                "https://host\\path", "https://host?key=private", "https://host/#token", "https://host:0", "https://host:65536",
                "https://host\r\nHeader", "https://host%2fpath", "https://bad..example.org", "file:///folder" })
                Expect(!MadarServer.TryOrigin(address, out canonical), "reject unsafe server " + address);
            Expect(MadarServer.TryOrigin("HTTPS://MADAR.EXAMPLE.ORG:443/", out canonical) && canonical=="https://madar.example.org",
                "canonical origin only");
            string directory = Path.Combine(output, "server-" + Guid.NewGuid().ToString("N"));
            string file = Path.Combine(directory, "server.txt");
            var controller = new Controller(() => 0);
            const string trusted = "https://newsroom.example.invalid:9443";
            const string local = "http://127.0.0.1:3401";
            string expected = trusted;
            int attempts = 0, requests = 0;
            CookieContainer previous = null;
            Func<HttpWebRequest, byte[], MadarClient.Reply> fake = (request, body) => {
                requests++;
                Expect(request.RequestUri.GetLeftPart(UriPartial.Authority) == expected && request.Headers["Origin"] == expected &&
                    !request.AllowAutoRedirect && !request.UseDefaultCredentials, "credentials bound to explicit origin only");
                if (expected == local) Expect(request.Proxy == null, "no proxy to loopback");
                if (request.RequestUri.AbsolutePath == "/api/v1/auth/login")
                {
                    attempts++;
                    Expect(request.CookieContainer.Count == 0, "no cookies carried into a new login");
                    if (attempts == 1) return new MadarClient.Reply { Status = 401, Body = "{\"code\":\"TOTP_REQUIRED\"}" };
                    if (attempts == 2) return new MadarClient.Reply { Status = 302, Body = "{\"success\":true}" };
                    Expect(previous != request.CookieContainer, "server switch discards previous cookie jar");
                    previous = request.CookieContainer;
                    request.CookieContainer.Add(request.RequestUri, new Cookie("nrcs_sid", "test_cookie", "/") { Secure = expected != local });
                }
                return new MadarClient.Reply { Status = 200, Body = "{\"success\":true,\"items\":[]}" };
            };
            using (var client = new MadarClient(fake, directory))
            using (var picker = new MadarPicker(client, controller, 0))
            {
                IntPtr handle = picker.Handle;
                var email = (TextBox)Field(picker, "email");
                var password = (TextBox)Field(picker, "password");
                var code = (TextBox)Field(picker, "code");
                var server = (TextBox)Field(picker, "serverAddress");
                var mode = (ComboBox)Field(picker, "serverMode");
                Action enter = () => { email.Text = "test@example.invalid"; password.Text = "private"; code.Text = "123456"; };
                enter();
                ClickAndWait(picker, "changeServer");
                Expect(email.Text == "" && password.Text == "" && code.Text == "", "changing destination clears private fields");
                server.Text = local;
                ClickAndWait(picker, "applyServer");
                Expect(client.Origin == MadarServer.Default && !((Button)Field(picker, "signIn")).Enabled && requests == 0,
                    "HTTP not accepted in HTTPS mode");
                ClickAndWait(picker, "cancelServer");
                Expect(client.Origin == MadarServer.Default, "cancel leaves the original destination");
                enter();
                Expect(client.SelectServer(trusted), "simulate a changed destination before submitting");
                ClickAndWait(picker, "signIn");
                Expect(requests == 0 && email.Text == "" && password.Text == "" && code.Text == "",
                    "stale form cannot send credentials to a new destination");
                Reject(() => client.Login("test@example.invalid", "private", "123456", MadarServer.Default), "INVALID_DATA");
                Expect(requests == 0, "client binds a queued login to the displayed origin");
                ClickAndWait(picker, "changeServer");
                server.Text = trusted + "/";
                ClickAndWait(picker, "applyServer");
                Expect(client.Origin == trusted && !File.Exists(file) && requests == 0, "selection alone never connects or persists");
                enter();
                ClickAndWait(picker, "signIn");
                Expect(!client.SignedIn && password.Text != "" && !File.Exists(file), "two-factor challenge must not remember a host");
                ClickAndWait(picker, "changeServer");
                Expect(email.Text == "" && password.Text == "" && code.Text == "", "server switch clears retained two-factor password");
                mode.SelectedIndex = 1;
                server.Text = local;
                ClickAndWait(picker, "applyServer");
                expected = local;
                ClickAndWait(picker, "signIn");
                Expect(attempts == 1, "no replay of old credentials");
                enter();
                ClickAndWait(picker, "signIn");
                Expect(!client.SignedIn && !File.Exists(file), "redirects never persist a different destination");
                enter();
                ClickAndWait(picker, "signIn");
                Expect(client.SignedIn && File.ReadAllText(file) == local, "only the selected server is persisted");
                Expect(((TextBox)Field(picker, "destination")).Text == local &&
                    ((TextBox)Field(picker, "destination")).ReadOnly, "show the destination in the signed-in catalog");
                Expect(!client.SelectServer(trusted) && !client.ForgetServer() && client.Origin == local &&
                    !((Button)Field(picker, "changeServer")).Enabled, "cannot change hosts while signed in");
                ClickAndWait(picker, "logout");
                Expect(!client.SignedIn, "sign out uses the original endpoint");
            }
            using (var client = new MadarClient(fake, directory))
            {
                Expect(client.Origin == local && !client.SignedIn, "restore just the last approved server");
                using (var picker = new MadarPicker(client, controller, 0))
                {
                    IntPtr handle = picker.Handle;
                    ClickAndWait(picker, "changeServer");
                    ((ComboBox)Field(picker, "serverMode")).SelectedIndex = 0;
                    ((TextBox)Field(picker, "serverAddress")).Text = trusted;
                    ClickAndWait(picker, "applyServer");
                    Expect(client.Origin == trusted, "server selected in this dialog");
                    picker.Close();
                }
                Expect(client.Origin == local && File.ReadAllText(file) == local, "closing discards an unconfirmed login destination");
                Expect(client.SelectServer(trusted) && File.ReadAllText(file) == local, "change is provisional");
                expected = trusted;
                client.Login("reader@example.invalid","fake","123456");
                Expect(File.ReadAllText(file) == trusted && Directory.GetFiles(directory).Length == 1, "replace old address after success");
                using (var picker = new MadarPicker(client, controller, 0))
                {
                    IntPtr handle = picker.Handle;
                    picker.Close();
                }
                Expect(client.SignedIn && client.Origin == trusted, "closing the picker keeps a successful session");
                client.Logout();
                using (var picker = new MadarPicker(client, controller, 0))
                {
                    IntPtr handle = picker.Handle;
                    ClickAndWait(picker, "changeServer");
                    ClickAndWait(picker, "forgetServer");
                    Expect(client.Origin == MadarServer.Default && !File.Exists(file), "forget server returns to default");
                }
            }
            File.WriteAllText(file, "https://unexpected.example.invalid/?token=test");
            using (var client = new MadarClient(fake, directory))
                Expect(client.Origin == MadarServer.Default && !client.SignedIn, "invalid address on disk ignored");
            File.Delete(file);
            Directory.Delete(directory);
        }
        private static void TestStudioOrigin(string output)
        {
            string folder = Path.Combine(output, "studio-transport-" + Guid.NewGuid().ToString("N"));
            string path = Path.Combine(folder, "synthetic.dpapi");
            var station = new TcpListener(IPAddress.Loopback, 0);
            var other = new TcpListener(IPAddress.Loopback, 0);
            Directory.CreateDirectory(folder);
            try
            {
                station.Start();
                other.Start();
                string origin = "http://" + station.LocalEndpoint;
                string different = "http://" + other.LocalEndpoint;
                string token = new string('b', 64);
                Action<string> pair = secret => {
                    var data = Encoding.UTF8.GetBytes("1\n" + origin + "/\n" + secret);
                    File.WriteAllBytes(path, ProtectedData.Protect(data, Encoding.UTF8.GetBytes("Madar.Graphics.Device.v1"),
                        DataProtectionScope.CurrentUser));
                };
                pair(token);
                foreach (string scenario in new[] { "wrong-origin", "catalog", "redirect", "changed" })
                {
                    string action = scenario == "catalog" ? "prompterCatalog" : "script";
                    string requestedOrigin = scenario == "wrong-origin" ? different : origin;
                    const string response = "{\"items\":[]}";
                    var read = Task.Run(() => {
                        string digest;
                        try
                        {
                            var bytes = MadarStudioDevice.Fetch(path, requestedOrigin, action, "bulletin", "2026-12-27",
                                action == "script" ? "news-7" : null, 0, out digest);
                            return digest == null && Encoding.UTF8.GetString(bytes) == response ? 200 : -1;
                        }
                        catch (MadarStudioDevice.Error e) { return e.Status; }
                    });
                    Expect(System.Threading.SpinWait.SpinUntil(() => read.IsCompleted || station.Pending() || other.Pending(), 5000),
                        "local studio request did not arrive");
                    Expect(!other.Pending(), "never send a device request to an alternate port");
                    if (scenario == "wrong-origin")
                    {
                        Expect(!station.Pending() && read.IsCompleted && read.Result == 403, "origin mismatch rejected before contact");
                        continue;
                    }
                    Expect(station.Pending(), "matching synthetic profile uses the paired port");
                    using (var client = station.AcceptTcpClient())
                    using (var stream = client.GetStream())
                    using (var reader = new StreamReader(stream, Encoding.ASCII))
                    {
                        client.ReceiveTimeout = client.SendTimeout = 3000;
                        string route = action == "script" ? "script" : "catalog";
                        Expect(reader.ReadLine() == "GET /api/v1/graphics-control/devices/studio/prompter/" + route +
                            "?kind=bulletin&date=2026-12-27" + (action == "script" ? "&id=news-7" : "") + " HTTP/1.1",
                            "device service uses only the selected prompter route");
                        string header;
                        bool authorized = false;
                        while (!String.IsNullOrEmpty(header = reader.ReadLine()))
                        {
                            if (header == "Authorization: MadarDevice " + token) authorized = true;
                            Expect(!header.StartsWith("Cookie:", StringComparison.OrdinalIgnoreCase), "no staff cookie for a device");
                        }
                        Expect(authorized, "paired synthetic device authenticates on the exact origin");
                        if (scenario == "changed") pair(new string('c', 64));
                        string status = scenario == "redirect" ? "302 Found\r\nLocation: " + different + "/other" : "200 OK";
                        var wire = Encoding.ASCII.GetBytes("HTTP/1.1 " + status + "\r\nContent-Type: application/json\r\nContent-Length: " +
                            response.Length + "\r\nConnection: close\r\n\r\n" + response);
                        stream.Write(wire, 0, wire.Length);
                    }
                    Expect(read.Wait(5000) && !other.Pending() && !station.Pending(), "no redirects and no retries");
                    Expect(read.Result == (scenario == "catalog" ? 200 : scenario == "changed" ? 403 : 503),
                        "only a matching device may accept a complete reply " + scenario);
                }
            }
            finally
            {
                station.Stop();
                other.Stop();
                File.Delete(path);
                Directory.Delete(folder);
            }
        }
        private static void TestStudioDevice(string output)
        {
            const string origin = "https://studio.example.invalid:8443";
            const string title = "نشرة الجهاز";
            const string catalog = "{\"items\":[{\"id\":\"device-news\",\"title\":\"نشرة الجهاز\",\"time\":\"17:00\"}]}";
            const string copy = "{\"version\":1,\"title\":\"نشرة الجهاز\",\"active\":0,\"token\":\"private-field\"," +
                "\"items\":[{\"id\":\"item\",\"title\":\"فقرة\",\"text\":\"النص المعتمد\",\"private\":\"private-field\"}]}";
            string dir = Path.Combine(output, "studio-" + Guid.NewGuid().ToString("N"));
            string file = Path.Combine(dir, "server.txt");
            int status = 403, employeeRequests = 0, reads = 0;
            string last = "";
            Func<HttpWebRequest, byte[], MadarClient.Reply> employee = (request, body) => {
                employeeRequests++;
                if (request.RequestUri.AbsolutePath == "/api/v1/auth/login")
                    request.CookieContainer.Add(request.RequestUri, new Cookie("nrcs_sid", "synthetic", "/") { Secure = true });
                return new MadarClient.Reply { Status = 200, Body = "{\"success\":true,\"items\":[]}" };
            };
            Func<string,string,string,string,string,byte[]> studio = (server, action, kind, day, id) => {
                reads++;
                last = String.Join("|", server, action, kind, day, id ?? "-");
                if (status == -1) return new byte[] { 0xc3, 0x28 };
                if (status == -2) return Encoding.UTF8.GetBytes("{\"items\":false}");
                if (status != 200) throw new MadarStudioDevice.Error(status);
                return Encoding.UTF8.GetBytes(action == "prompterCatalog" ? catalog : copy);
            };
            var state = new Controller(() => 0L);
            string response;
            state.Poll(Json("reader", 0, false).Replace("أخبار المساء", ""), out response);
            var dayOfShow = new DateTime(2026, 11, 23);
            try
            {
                using (var api = new MadarClient(employee, dir, studio))
                {
                    Expect(api.SelectServer(origin), "select an isolated device endpoint");
                    Reject(() => api.OpenStudio("https://other.invalid", dayOfShow, "bulletin"), "INVALID_DATA");
                    Expect(reads == 0 && employeeRequests == 0, "unconfirmed origin cannot start device access");
                    using (var picker = new MadarPicker(api, state, state.Read().Generation))
                    {
                        IntPtr handle = picker.Handle;
                        var list = (ListBox)Field(picker, "list");
                        var message = (Label)Field(picker, "message");
                        var login = (Panel)Field(picker, "login");
                        var button = (Button)Field(picker, "studio");
                        Expect(!picker.Visible && button.Text == "حساب جهاز الاستوديو" && login.ClientRectangle.Contains(button.Bounds) &&
                            !button.Bounds.IntersectsWith(((Button)Field(picker, "signIn")).Bounds), "separate employee and studio actions");
                        ((DateTimePicker)Field(picker, "date")).Value = dayOfShow;
                        ((TextBox)Field(picker, "password")).Text = "private-employee-input";
                        ClickAndWait(picker, "studio");
                        Expect(!api.SignedIn && !api.UsingDevice && !File.Exists(file) && reads == 1 && employeeRequests == 0 &&
                            message.Text.Contains("MadarGraphics.exe") && ((TextBox)Field(picker, "password")).Text == "",
                            "missing or unapproved pairing never uses staff credentials");
                        foreach (int invalid in new[] { 503, -1, -2 })
                        {
                            status = invalid;
                            ClickAndWait(picker, "studio");
                            Expect(!api.SignedIn && !api.UsingDevice && !File.Exists(file) && list.Items.Count == 0,
                                "network or invalid catalog cannot establish a device session");
                        }
                        status = 200;
                        int before = reads;
                        ClickAndWait(picker, "studio");
                        Expect(api.SignedIn && api.UsingDevice && employeeRequests == 0 && reads == before + 1 &&
                            last == origin + "|prompterCatalog|bulletin|2026-11-23|-" &&
                            list.Items.Count == 1 && ((CatalogEntry)list.Items[0]).Title == title && list.SelectedIndex == -1 &&
                            ((Label)Field(picker, "heading")).Text.Contains("حساب جهاز الاستوديو"),
                            "explicit studio access reads exactly one authorized catalog");
                        Expect(File.ReadAllText(file) == origin && Directory.GetFiles(dir).Length == 1 && !api.SelectServer("https://other.invalid"),
                            "device login saves only the confirmed address and binds the session to it");
                        status = 409;
                        list.SelectedIndex = 0;
                        ClickAndWait(picker, "load");
                        Expect(api.SignedIn && list.Items.Count == 0 && !((Button)Field(picker, "load")).Enabled &&
                            message.Text.Contains("تغيّرت") && state.LinkedBulletin(state.Read().Generation) == null,
                            "changed device data invalidates a stale selection");
                        status = 200;
                        ClickAndWait(picker, "refresh");
                        list.SelectedIndex = 0;
                        ClickAndWait(picker, "load");
                        Expect(last == origin + "|script|bulletin|2026-11-23|device-news" && employeeRequests == 0,
                            "the chosen device title loads without an employee session");
                    }
                    state.Poll(Json("reader", 0, false), out response);
                    Expect(response.Contains("النص المعتمد") && !response.Contains("private-field") && !response.Contains(origin),
                        "the same approved-copy projection strips device metadata");
                    var token = SelectionToken(response);
                    state.Poll(LinkedJson(1, token), out response);
                    api.Catalog(dayOfShow, "episode");
                    Expect(last == origin + "|prompterCatalog|episode|2026-11-23|-", "device catalog honors episode filter");
                    api.Script(dayOfShow, "episode", "episode-1");
                    Expect(last == origin + "|script|episode|2026-11-23|episode-1", "device episode request honors selected ID");
                    status = 503;
                    Reject(() => api.Script(dayOfShow, "bulletin", "device-news"), "DEVICE_UNAVAILABLE");
                    Expect(api.SignedIn && api.UsingDevice, "a transient studio connection error leaves retry available");
                    status = 401;
                    using (var picker = new MadarPicker(api, state, state.Read().Generation))
                    {
                        IntPtr handle = picker.Handle;
                        ClickAndWait(picker, "refresh");
                        Expect(!api.SignedIn && !api.UsingDevice && state.LinkedBulletin(state.Read().Generation) == null &&
                            state.Read().Playing && employeeRequests == 0, "revocation removes the link without interrupting the current read");
                    }
                    status = 200;
                    api.OpenStudio(origin, dayOfShow, "bulletin");
                    api.Logout();
                    Expect(!api.SignedIn && !api.UsingDevice && employeeRequests == 0, "device logout is local only");
                    int authorizedReads = reads;
                    Reject(() => api.Catalog(dayOfShow, "bulletin"), null);
                    api.Login("staff@example.invalid", "fake", "");
                    Expect(!api.UsingDevice && api.Catalog(dayOfShow, "bulletin").Length == 0 && employeeRequests == 2 &&
                        reads == authorizedReads, "staff login cannot inherit or silently reuse the device grant");
                }
            }
            finally
            {
                if (Directory.Exists(dir)) { File.Delete(file); Directory.Delete(dir); }
            }
        }
        private static void TestPicker()
        {
            var state = new Controller(() => 0L);
            string response;
            string empty = Json("reader", 0).Replace("أخبار المساء", "").Replace("\"playing\":true", "\"playing\":false");
            state.Poll(empty, out response);
            int attempts = 0, scripts = 0, catalogs = 0;
            string filter = "", selection = "";
            MadarClient.Reply catalogOverride = null;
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
                        if (catalogOverride != null) return catalogOverride;
                        result.Body = filter.Contains("kind=episode") ? "{\"items\":[{\"id\":\"test\",\"title\":\"حلقة\",\"time\":\"09:00\"}]}" :
                            "{\"items\":[{\"id\":\"a\",\"title\":\"نشرة خاصة\",\"time\":\"\"}," +
                            "{\"id\":\"b\",\"title\":\"أخْبَار الصّباح\",\"time\":\"09:00\"}," +
                            "{\"id\":\"c\",\"title\":\"نشرة المساء\",\"time\":\"19:30\"}]}";
                        break;
                    case "/api/v1/prompter/script":
                        scripts++;
                        selection = request.RequestUri.Query;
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
                Expect(catalogs == 1 && scripts == 0 && list.Items.Count == 3 && list.SelectedIndex == -1 &&
                    !((Button)Field(picker, "load")).Enabled, "login never auto-selects or loads");
                var query = (TextBox)Field(picker, "search");
                var schedule = (ComboBox)Field(picker, "schedule");
                var summary = (Label)Field(picker, "summary");
                var day = (DateTimePicker)Field(picker, "date");
                string today = DateTime.Today.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
                Expect(summary.Text.Contains(today) && summary.Text.Contains("نشرات") && list.GetItemText(list.Items[0]).Contains("دون موعد"),
                    "catalog states the date, kind and missing broadcast times");
                list.SelectedIndex = 2;
                Expect(((Label)Field(picker, "message")).Text.Contains("نشرة المساء"), "selection names the target");
                query.Text = "اخبار الصباح";
                Expect(list.Items.Count == 1 && ((CatalogEntry)list.Items[0]).Id == "b" && list.SelectedIndex == -1 &&
                    !((Button)Field(picker, "load")).Enabled, "Arabic search ignores vowels and clears stale selections");
                query.Text = "١٩:٣٠";
                Expect(list.Items.Count == 1 && ((CatalogEntry)list.Items[0]).Id == "c" &&
                    summary.Text.Contains("1 من 3"), "search accepts Arabic digits for broadcast time");
                schedule.SelectedIndex = 2;
                Expect(list.Items.Count == 0 && !((Button)Field(picker, "load")).Enabled &&
                    ((Label)Field(picker, "message")).Text.Contains("تطابق"), "no matching row cannot load");
                ClickAndWait(picker, "clearFilters");
                Expect(query.Text == "" && schedule.SelectedIndex == 0 && list.Items.Count == 3, "clear just the local filters");
                schedule.SelectedIndex = 1;
                Expect(list.Items.Count == 2, "only scheduled shows");
                schedule.SelectedIndex = 2;
                Expect(list.Items.Count == 1 && ((CatalogEntry)list.Items[0]).Id == "a" && catalogs == 1 && scripts == 0,
                    "local filters never fetch copies or expose search terms");
                day.Value = DateTime.Today.AddDays(-1);
                Expect(list.Items.Count == 0 && schedule.SelectedIndex == 0 && summary.Text == "", "day change invalidates previous day");
                ClickAndWait(picker, "today");
                Expect(day.Value.Date == DateTime.Today && catalogs == 2 && filter == "?date=" + today + "&kind=bulletin" &&
                    list.Items.Count == 3 && list.SelectedIndex == -1 && scripts == 0, "today explicitly refreshes only the catalog");
                list.SelectedIndex = 0;
                ((ComboBox)Field(picker, "kind")).SelectedIndex = 1;
                day.Value = new DateTime(2026, 12, 27);
                Expect(list.Items.Count == 0 && !((Button)Field(picker, "load")).Enabled, "new filters clear previous selection");
                ClickAndWait(picker, "refresh");
                Expect(filter == "?date=2026-12-27&kind=episode" && summary.Text.Contains("حلقات") &&
                    summary.Text.Contains("2026-12-27") && scripts == 0, "date and kind feed catalog");
                list.SelectedIndex = 0;
                ClickAndWait(picker, "load");
                state.Poll(empty, out response);
                Expect(scripts == 1 && response.Contains("نص تجريبي"), "selected native copy reaches active controller");
                state.Poll(Json("reader", 1), out response);
                Expect(state.LinkedBulletin(state.Read().Generation) == null, "an episode cannot be updated as a bulletin");
                using (var dismissed = new MadarPicker(api, state, state.Read().Generation))
                {
                    handle = dismissed.Handle;
                    ClickAndWait(dismissed, "refresh");
                    var available = (ListBox)Field(dismissed, "list");
                    var open = (Button)Field(dismissed, "load");
                    var status = (Label)Field(dismissed, "message");
                    ((TextBox)Field(dismissed, "search")).Text = "المسـاء";
                    available.SelectedIndex = 0;
                    catalogOverride = new MadarClient.Reply { Status = 200, Body = "{\"items\":[]}" };
                    ClickAndWait(dismissed, "refresh");
                    Expect(available.Items.Count == 0 && !open.Enabled && status.Text.Contains("متاحة للقراءة"),
                        "empty catalog distinguished from no filter match");
                    catalogOverride = null;
                    ClickAndWait(dismissed, "refresh");
                    Expect(available.Items.Count == 1 && ((CatalogEntry)available.Items[0]).Id == "c" && !open.Enabled,
                        "refresh keeps local query and requires a new selection");
                    available.SelectedIndex = 0;
                    catalogOverride = new MadarClient.Reply { Status = 403, Body = "{\"code\":\"FORBIDDEN\"}" };
                    ClickAndWait(dismissed, "refresh");
                    Expect(available.Items.Count == 0 && !open.Enabled && status.Text.Contains("حسابك"),
                        "failed refresh cannot reuse stale selection");
                    catalogOverride = null;
                    ClickAndWait(dismissed, "refresh");
                    available.SelectedIndex = 0;
                    ClickAndWait(dismissed, "closePicker");
                }
                state.Poll(Json("reader", 1), out response);
                Expect(response == "{\"commands\":[]}" && scripts == 1 && api.SignedIn && state.Read().Playing &&
                    state.Read().Title == "أخبار المساء", "cancel selection keeps active read, script and session intact");
                var idle = new Controller(() => 0L);
                idle.Poll(Json("reader", 0, false).Replace("أخبار المساء", ""), out response);
                using (var filtered = new MadarPicker(api, idle, idle.Read().Generation))
                {
                    handle = filtered.Handle;
                    ClickAndWait(filtered, "today");
                    ((TextBox)Field(filtered, "search")).Text = "المساء";
                    ((ListBox)Field(filtered, "list")).SelectedIndex = 0;
                    ClickAndWait(filtered, "load");
                    Expect(scripts == 2 && selection == "?date=" + today + "&kind=bulletin&id=c",
                        "filtered selection uses the specific show ID, never the visible index");
                }
                TestLinkedBulletin(api, idle);
            }
        }
        private static string SelectionToken(string response)
        {
            var payload = new JavaScriptSerializer().Deserialize<Dictionary<string, Dictionary<string, object>[]>>(response);
            var commands = payload["commands"];
            Expect(commands.Length == 1 && (string)commands[0]["action"] == "load", "single selected bulletin import");
            string token = (string)commands[0]["selection"];
            Expect(token != null && token.Length == 32, "load includes an opaque selection token");
            return token;
        }
        private static string LinkedJson(int ack, string selection)
        {
            return new JavaScriptSerializer().Serialize(new { client = "reader", ack, title = "نشرة المساء",
                blank = false, playing = true, wpm = 165, manual = false, selection });
        }
        private static void TestLinkedBulletin(MadarClient api, Controller state)
        {
            long generation = state.Read().Generation;
            string response;
            state.Poll(Json("reader", 0, false), out response);
            string token = SelectionToken(response);
            Expect(state.LinkedBulletin(generation) == null, "pending load cannot offer an early refresh");
            Expect(!state.EnqueueRefresh(new object(), generation, token), "do not update before the reader acknowledges the load");
            Expect(state.Poll(LinkedJson(1, "invalid"), out response) == 400, "reject malformed selection");
            Expect(state.Poll(LinkedJson(1, token), out response) == 200 && response == "{\"commands\":[]}",
                "acknowledge imported bulletin");
            var linked = state.LinkedBulletin(generation);
            Expect(linked != null && linked.Token == token && linked.Id == "c" && linked.Date == DateTime.Today,
                "link remembers the selected date and exact filtered show ID");
            var script = new { version = 1, title = "نشرة المساء", active = 0,
                items = new[] { new { id = "1", title = "فقرة", text = "نص محدّث" } } };
            using (var picker = new MadarPicker(api, state, generation))
            {
                IntPtr handle = picker.Handle;
                picker.Deliver(script, () => false, DateTime.Today, "bulletin", "declined");
                Expect(state.LinkedBulletin(generation).Token == token && state.LinkedBulletin(generation).Id == "c",
                    "declined replacement preserves the original link");
                Expect(!state.EnqueueRefresh(script, generation, Guid.NewGuid().ToString("N")) &&
                    !state.EnqueueRefresh(script, generation + 1, token), "refresh needs this page and this selection");
                Expect(state.EnqueueRefresh(script, generation, token), "queue update for the active bulletin only");
                state.Poll(LinkedJson(1, token), out response);
                Expect(response.Contains("\"action\":\"refreshUpcoming\"") && response.Contains("نص محدّث") && response.Contains(token),
                    "send a refresh without replacing playback");
                state.Poll(LinkedJson(2, token), out response);
                Expect(state.LinkedBulletin(generation).Token == token && response == "{\"commands\":[]}", "ack keeps same link");
                ClickAndWait(picker, "logout");
                Expect(!api.SignedIn && state.LinkedBulletin(generation) == null && !state.EnqueueRefresh(script, generation, token),
                    "logout invalidates the old link");
                state.Poll(LinkedJson(2, token), out response);
                Expect(response == "{\"commands\":[]}" && state.Read().Playing && state.LinkedBulletin(generation) == null,
                    "stale poll cannot restore the link or clear the active read");
            }
        }
        private static void TestRefreshButton(string prefsDirectory, bool device = false)
        {
            const string caption = "تحديث الأخبار التالية";
            const string script = "{\"version\":1,\"title\":\"نشرة\",\"active\":0,\"items\":[{\"id\":\"n1\",\"title\":\"خبر\",\"text\":\"النص التالي\"}]}";
            var state = new Controller(() => 0L);
            string response, requestPath = null;
            int reads = 0, replyStatus = 200;
            using (var release = new System.Threading.ManualResetEventSlim(false))
            using (var host = new LocalHost(state, prefsDirectory))
            using (var form = new ControlWindow(host, state))
            {
                // This private instance normally owns its client for the form's lifetime.
                // Replace it before login. The simulated transport cannot call a server.
                var field = typeof(ControlWindow).GetField("client", BindingFlags.NonPublic | BindingFlags.Instance);
                var fake = new MadarClient((request, body) => {
                    if (request.RequestUri.AbsolutePath == "/api/v1/auth/login")
                    {
                        request.CookieContainer.Add(request.RequestUri, new Cookie("nrcs_sid", "test", "/") { Secure = true });
                        return new MadarClient.Reply { Status = 200, Body = "{\"success\":true}" };
                    }
                    if (request.RequestUri.AbsolutePath == "/api/v1/auth/logout") return new MadarClient.Reply { Status = 200, Body = "{}" };
                    reads++;
                    requestPath = request.Method + " " + request.RequestUri.PathAndQuery;
                    if (!release.Wait(3000)) throw new TimeoutException();
                    return new MadarClient.Reply { Status = replyStatus, Body = replyStatus == 200 ? script : "{}" };
                }, null, (origin, action, kind, date, id) => {
                    if (action == "prompterCatalog") return Encoding.UTF8.GetBytes("{\"items\":[]}");
                    reads++;
                    requestPath = String.Join("|", action, kind, date, id);
                    if (!release.Wait(3000)) throw new TimeoutException();
                    if (replyStatus != 200) throw new MadarStudioDevice.Error(replyStatus);
                    return Encoding.UTF8.GetBytes(script);
                });
                ((MadarClient)field.GetValue(form)).Dispose();
                field.SetValue(form, fake);
                var button = (Button)form.Controls["refreshUpcoming"];
                Expect(!form.Visible && !button.Enabled && button.Text == caption && button.AccessibleName == caption,
                    "upcoming refresh is visible in the layout but disabled when disconnected");
                state.Poll(Json("reader", 0, false), out response);
                var generation = state.Read().Generation;
                if (device) fake.OpenStudio(fake.Origin, DateTime.Today, "bulletin");
                else fake.Login("reader@example.invalid", "synthetic", "");
                form.Sync();
                Expect(!button.Enabled && reads == 0, "no refresh or automatic download without a bulletin");
                state.EnqueueMadarScript(new { version = 1 }, generation, new DateTime(2026, 11, 29), "bulletin", "evening");
                state.Poll(Json("reader", 0, false), out response);
                string token = SelectionToken(response);
                state.Poll(LinkedJson(1, token), out response);
                form.Sync();
                Expect(button.Enabled && button.Text == caption && reads == 0, "linked reader can explicitly request new copy");
                var busy = typeof(ControlWindow).GetField("checking", BindingFlags.NonPublic | BindingFlags.Instance);
                Action clickRefresh = () => {
                    release.Reset();
                    Click(form, "refreshUpcoming");
                    bool pending = !button.Enabled && !form.Controls["madar"].Enabled && button.Text.Contains("جارٍ") &&
                        button.AccessibleName == button.Text;
                    release.Set();
                    var wait = System.Diagnostics.Stopwatch.StartNew();
                    while ((bool)busy.GetValue(form) && wait.ElapsedMilliseconds < 5000)
                    {
                        Application.DoEvents();
                        System.Threading.Thread.Sleep(5);
                    }
                    Expect(pending && !(bool)busy.GetValue(form), "refresh disables duplicate requests and reports progress");
                };
                clickRefresh();
                string expected = device ? "script|bulletin|2026-11-29|evening" : "GET /api/v1/prompter/script?date=2026-11-29&kind=bulletin&id=evening";
                Expect(reads == 1 && requestPath == expected &&
                    button.Enabled && button.Text == caption, "button uses the selected date and bulletin rather than today's list");
                state.Poll(LinkedJson(1, token), out response);
                Expect(response.Contains("\"action\":\"refreshUpcoming\"") && response.Contains("النص التالي") &&
                    !response.Contains("\"action\":\"load\"") && !response.Contains("synthetic"), "update only upcoming copy");
                state.Poll(LinkedJson(2, token), out response);
                replyStatus = 503;
                clickRefresh();
                state.Poll(LinkedJson(2, token), out response);
                Expect(reads == 2 && button.Enabled && button.Text.Contains("إعادة المحاولة") && response == "{\"commands\":[]}" &&
                    state.Read().Playing, "temporary failure offers retry and does not stop the current read");
                replyStatus = 401;
                clickRefresh();
                Expect(reads == 3 && !button.Enabled && button.Text.Contains("انتهت الجلسة") && state.LinkedBulletin(generation) == null &&
                    state.Read().Playing && !form.Visible, "expired session removes the link and keeps reading");
            }
        }
        private static void TestLinkLoss()
        {
            var script = new { version = 1, title = "نشرة", active = 0,
                items = new[] { new { id = "1", title = "فقرة", text = "نسخة محلية" } } };
            foreach (var reason in new[] { "unlinked", "switched", "page", "expired" })
            {
                long now = 0;
                var state = new Controller(() => now);
                string response;
                state.Poll(Json("reader", 0, false), out response);
                long generation = state.Read().Generation;
                Expect(state.EnqueueMadarScript(script, generation, DateTime.Today, "bulletin", "private-show"),
                    "link fixture " + reason);
                state.Poll(Json("reader", 0, false), out response);
                string token = SelectionToken(response);
                Expect(!response.Contains("private-show"), "the native catalog ID does not cross to the page");
                if (reason == "unlinked")
                {
                    state.Poll(Json("reader", 1, false), out response);
                    Expect(response == "{\"commands\":[]}", "a reader without a selection can still acknowledge the load");
                }
                else
                {
                    state.Poll(LinkedJson(1, token), out response);
                    Expect(state.Enqueue("pause", generation) && state.EnqueueRefresh(script, generation, token) &&
                        !state.EnqueueRefresh(script, generation, token), "keep presenter commands and only one update in flight");
                    if (reason == "switched")
                    {
                        state.Poll(LinkedJson(1, Guid.NewGuid().ToString("N")), out response);
                        Expect(response.Contains("\"pause\"") && !response.Contains("refreshUpcoming"),
                            "a local selection change discards only pending linked commands");
                    }
                    else if (reason == "page")
                    {
                        state.Poll(Json("other", 0, false), out response);
                        Expect(state.LinkedBulletin(state.Read().Generation) == null && response == "{\"commands\":[]}",
                            "switching the reader page never inherits the old bulletin");
                    }
                    else now += 3000;
                }
                Expect(state.LinkedBulletin(generation) == null && !state.EnqueueRefresh(script, generation, token),
                    "an obsolete link cannot send updates after " + reason);
            }
        }
        private static void TestDelayedScriptReceipt(string folder)
        {
            long now = 0;
            var state = new Controller(() => now);
            using (var host = new LocalHost(state, folder))
            using (var form = new ControlWindow(host, state))
            {
                string response;
                // Older clients without motion support still use load and ack.
                state.Poll(Json("reader", 0), out response);
                var generation = state.Read().Generation;
                form.Sync();
                Expect(state.EnqueueScript(new { version = 1 }, generation), "queue a second script");
                Expect(!state.Enqueue("next", generation), "stale click cannot skip the new script's first story");
                state.Poll(Json("reader", 0), out response);
                var sent = response;
                form.Sync();
                Expect(!form.Controls["play"].Enabled && !form.Controls["next"].Enabled,
                    "do not target the replacement while waiting for its acknowledgement");
                Expect(state.Poll(Json("reader", 0), out response) == 200 && response == sent,
                    "lost incoming acknowledgement never duplicates replacement commands");
                state.Poll(Json("reader", 1), out response);
                form.Sync();
                Expect(form.Controls["next"].Enabled, "acknowledgement restores transport even for an identical title");
                state.EnqueueScript(new { version = 1 }, generation);
                state.Poll(Json("reader", 1), out response);
                state.Poll(Json("reader", 2), out response);
                Click(form, "next");
                Expect(state.Poll(Json("reader", 2), out response) == 200 && response == "{\"commands\":[]}",
                    "old native window action ignored between acknowledgement and next refresh");
                form.Sync();
                Click(form, "next");
                state.Poll(Json("reader", 2), out response);
                Expect(response.Contains("\"action\":\"next\""), "fresh click accepted");
                state.Poll(Json("reader", 3), out response);
                var cached = state.Read();
                now += 1900;
                Expect(state.Poll(Json("reader", 3), out response) == 200 && Object.ReferenceEquals(cached,state.Read()),
                    "identical heartbeats refresh the lease without invalidating the native window");
                now += 1000;
                Expect(state.Read().Connected, "cached status did not suppress heartbeat");
                state.Poll(Json("reader", 3).Replace("165","160"), out response);
                Expect(state.Read().Wpm == 160 && !Object.ReferenceEquals(cached,state.Read()), "a real change refreshes the window");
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
                reply.Body = json.Serialize(new {version=1,title="نشرة",active=0,items=new object[] {
                    new {id="one",title="أول",text="نص",presenterNote="اقرأ ببطء",directorNotes="private",notes="private"},
                    new {id="two",title="ثان",text="نص",presenterNote=new string('ن',300)},
                    new {id="three",title="ثالث",text="نص",presenterNote=new string('ن',301)},
                    new {id="four",title="رابع",text="نص",presenterNote=new { text="private" }},
                    new {id="five",title="خامس",text="نص",presenterNote="<b>private</b>"},
                    new {id="six",title="سادس",text="نص",presenterNote="private\nprivate"}
                }});
                var safeCopy = json.Serialize(api.Script(date,"episode","a"));
                Expect(safeCopy.Contains("اقرأ ببطء") && safeCopy.Contains(new string('ن',300)) &&
                    !safeCopy.Contains("private") && !safeCopy.Contains(new string('ن',301)) &&
                    safeCopy.Split(new[]{"presenterNote"},StringSplitOptions.None).Length == 3,
                    "only explicit valid presenter notes cross the native listener");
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
        private static void TestDisplayPrefs(string directory)
        {
            long clock = 0;
            var state = new Controller(delegate { return clock; });
            string file = Path.Combine(directory, "display-prefs.json");
            const string values = "{\"size\":180,\"marker\":20,\"width\":92,\"lineGap\":130,\"font\":0,\"guide\":1,\"ink\":2," +
                "\"mirror\":true,\"vertical\":false,\"advance\":true,\"manual\":false,\"bold\":true,\"wpm\":240}";
            string saved;
            using (var host = new LocalHost(state, directory))
            {
                var uri = new Uri(host.Url);
                string path = new Uri(uri, "./display-prefs").AbsolutePath;
                string headers = "Host: " + uri.Authority + "\r\n";
                string origin = "Origin: http://" + uri.Authority + "\r\n";
                const string type = "Content-Type: application/json\r\n";
                Func<string, string> post = body => Request(uri, "POST", path, headers + origin + type, body);
                Func<string, string> prefs = json => post("{\"client\":\"active\",\"prefs\":" + json + "}");
                Func<string> get = () => Request(uri, "GET", path, headers);
                Expect(Status(get(), 200) && Body(get()) == "{}" && !File.Exists(file), "no display defaults written on open");
                Expect(Status(Request(uri, "GET", path, headers + "Origin: null\r\n"), 403), "no foreign display reads");
                Expect(Status(Request(uri, "POST", path, headers + type, "{}"), 403), "Origin required on display save");
                Expect(Status(Request(uri, "POST", path, headers + "Origin: null\r\n" + type, "{}"), 403), "no foreign writes");
                Expect(Status(Request(uri, "POST", path, headers + origin, "{}"), 415), "display prefs require JSON");
                Expect(Status(prefs(values), 409) && !File.Exists(file), "unconnected tab cannot save");
                string response;
                Expect(state.Poll(Json("active", 0), out response) == 200, "active display tab");
                Expect(Status(post("{\"client\":\"other\",\"prefs\":" + values + "}"), 409), "other tab cannot save");
                Expect(Status(prefs("{\"size\":24,\"marker\":65,\"width\":55,\"lineGap\":210,\"wpm\":60,\"manual\":true,\"advance\":false}"), 200), "accept boundary settings");
                Expect(Body(get()).Contains("\"manual\":true") && Body(get()).Contains("\"advance\":false"), "manual and advance are independent");
                var result = prefs(values);
                saved = Body(result);
                Expect(Status(result, 200) && saved == values && saved == Body(get()), "display preferences round trip");
                Expect(File.ReadAllText(file) == values, "only display settings saved, no client, token or script");
                foreach (string invalid in new[] { "null", "[]", "{\"size\":23}", "{\"size\":181}", "{\"size\":24.5}", "{\"size\":\"60\"}",
                    "{\"marker\":19}", "{\"marker\":66}", "{\"width\":54}", "{\"width\":93}", "{\"lineGap\":129}", "{\"lineGap\":211}",
                    "{\"font\":-1}", "{\"guide\":3}", "{\"ink\":false}", "{\"manual\":1}", "{\"advance\":null}", "{\"mirror\":\"false\"}",
                    "{\"wpm\":59}", "{\"wpm\":241}", "{\"script\":\"private\"}", "{\"size\":60,\"title\":\"private\"}", "{\"key\":\"secret\"}" })
                    Expect(Status(prefs(invalid), 400), "invalid display setting " + invalid);
                Expect(Status(post("{\"client\":\"active\",\"prefs\":{},\"title\":\"private\"}"), 400), "no extra private fields");
                Expect(Status(post(new string(' ', 2050)), 400), "bounded display payload");
                Expect(Body(get()) == saved, "invalid requests leave settings intact");
                // The first ownership check succeeds. The second is after the
                // 2100 ms lease expires while the new file is being prepared.
                long delayed = 0;
                var expiring = new Controller(delegate { return delayed += 1500; });
                Expect(expiring.Poll(Json("timed", 0), out response) == 200, "temporary owner");
                Expect(new DisplayPrefs(directory).Save(expiring, "{\"client\":\"timed\",\"prefs\":{\"size\":36}}", out response) == 409,
                    "do not publish expired display save");
                Expect(Body(get()) == saved && Directory.GetFiles(directory).Length == 1, "preserve old settings and discard staged file");
                Func<string,string> language = json => Request(uri, "POST", new Uri(uri,"./language").AbsolutePath, headers + origin + type, json);
                Expect(Status(language("{\"client\":\"other\",\"language\":\"en\"}"),409),"foreign language change rejected");
                Expect(Status(language("{\"client\":\"active\",\"language\":\"xx\"}"),400),"unknown language rejected");
                Expect(Status(language("{\"client\":\"active\",\"language\":\"en\",\"text\":\"private\"}"),400),"language excludes content");
                Expect(Status(language("{\"client\":\"active\",\"language\":\"en\"}"),200) &&
                    new DisplayPrefs(directory).Language == "en", "English survives new listener");
                Expect(host.SwitchLanguage() && new DisplayPrefs(directory).Language == "ar","native language toggle");
                string profile = "{\"name\":\"Studio\",\"startup\":true,\"prefs\":" + values.Replace("{","{\"focus\":true,") + "}";
                Expect(Status(prefs("{\"layouts\":[" + profile.Replace("\"focus\":true","\"script\":\"private\"") + "]}"),400),"no script in a layout");
                Expect(Status(prefs("{\"layouts\":[" + profile + "," + profile + "]}"),400),"no duplicate defaults");
                Expect(Status(prefs("{\"layouts\":[" + profile + "]}"),200),"accept named layout");
                Expect(Status(prefs(values),409) && Body(get()).Contains("Studio"),"an incomplete write cannot discard an existing layout");
                Expect(Status(prefs("{\"layouts\":[]}"),200) && Status(prefs(values),200),"explicitly clear layouts and restore current settings");
                using (var held = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.None))
                    Expect(Status(get(),503) && Status(prefs("{}"),503),"unreadable settings block both reading and writing");
                Expect(Body(get()) == saved,"a temporarily locked file remains intact");
                state.Poll(Json("new", 0), out response);
                Expect(Status(prefs(values), 409), "retired tab cannot save");
                clock += 3000;
                Expect(Status(post("{\"client\":\"new\",\"prefs\":" + values + "}"), 409), "expired tab cannot save");
            }
            using (var reopened = new LocalHost(state, directory))
            {
                var uri = new Uri(reopened.Url);
                string path = new Uri(uri, "./display-prefs").AbsolutePath;
                Func<string> read = () => Body(Request(uri, "GET", path, "Host: " + uri.Authority + "\r\n"));
                Expect(read() == saved, "display settings survive new listener and token");
                string response;
                Expect(state.Poll(Json("new",0),out response)==200, "active client for damaged settings");
                Func<string> write = () => Request(uri,"POST",path,"Host: " + uri.Authority + "\r\nOrigin: http://" + uri.Authority +
                    "\r\nContent-Type: application/json\r\n", "{\"client\":\"new\",\"prefs\":" + values + "}");
                foreach (string corrupt in new[] { "", "{", "{\"script\":\"secret\"}", "{\"font\":700}", "{\"layouts\":[{}]}", new string(' ', DisplayPrefs.MaxBytes) + "{}" })
                {
                    File.WriteAllText(file, corrupt);
                    Expect(Status(Request(uri,"GET",path,"Host: " + uri.Authority + "\r\n"),503) && read() == "{}", "corrupt or private saved data not served");
                    Expect(Status(write(),503) && File.ReadAllText(file) == corrupt, "invalid file cannot be overwritten");
                }
                File.WriteAllBytes(file, new byte[] { 0xc3, 0x28 });
                Expect(read() == "{}" && Status(write(),503) && File.ReadAllBytes(file)[0] == 0xc3, "invalid UTF-8 cannot be overwritten");
            }
            // A regular test file cannot contain the settings folder. Simulate a
            // read-only profile without touching ACLs or the real user profile.
            using (var unavailable = new LocalHost(state, file))
            {
                var uri = new Uri(unavailable.Url);
                string path = new Uri(uri, "./display-prefs").AbsolutePath;
                string headers = "Host: " + uri.Authority + "\r\nOrigin: http://" + uri.Authority + "\r\nContent-Type: application/json\r\n";
                string response;
                Expect(state.Poll(Json("new", 0), out response) == 200, "reconnect after expiry");
                var result = Request(uri, "POST", path, headers, "{\"client\":\"new\",\"prefs\":" + values + "}");
                Expect(Status(result, 503) && Body(result) == "{}", "failed storage is reported");
                Expect(Body(Request(uri, "GET", path, headers)) == "{}" && state.Read().Connected, "unavailable storage does not disconnect controller");
            }
            File.Delete(file);
            File.Delete(Path.Combine(directory, "ui-language.txt"));
            Directory.Delete(directory);
        }
        private static void CheckLayout(ControlWindow window, string path)
        {
            using (var image = new Bitmap(window.ClientSize.Width, window.ClientSize.Height))
            {
                using (Graphics g = Graphics.FromImage(image))
                {
                    g.Clear(window.BackColor);
                    foreach (Control item in window.Controls)
                    {
                        Expect(window.ClientRectangle.Contains(item.Bounds), "control bounds: " + item.Text);
                        if (!(item is CommandButton)) continue;
                        var size = TextRenderer.MeasureText(g, item.Text, item.Font, Size.Empty,
                            TextFormatFlags.NoPadding | TextFormatFlags.SingleLine | TextFormatFlags.RightToLeft);
                        int icon = (int)(17 * g.DpiX / 96);
                        Expect(size.Width + icon + 3 * (icon / 3) <= item.Width && size.Height <= item.Height,
                            "clipped button label: " + item.Text);
                    }
                }
                foreach (Control item in window.Controls) item.DrawToBitmap(image, item.Bounds);
                image.Save(path);
            }
        }
        private static void TestStudioFollow(string folder)
        {
            string prefs = Path.Combine(folder,"sync-"+Guid.NewGuid().ToString("N"));
            Expect(StudioOptions.Read(prefs) == "", "studio disabled on first use");
            foreach (string bad in new[] { " ", "http://example", @"..\studio", @"\studio", @"C:\..\folder",
                @"\\.\C:\studio", @"\\?\UNC\a\b", @"\\noShare", @"\\user@server\folder", "Z:\\share\n" })
                Expect(!StudioOptions.ValidPath(bad) && !StudioOptions.Write(prefs,bad),"reject malformed studio path");
            Expect(StudioOptions.ValidPath(@"\\newsroom\share\بروفة") && StudioOptions.ValidPath(@"Z:\News"),
                "UNC and mapped drives accepted without touching the network");
            Expect(StudioOptions.Write(prefs,StudioOptions.Local) && StudioOptions.Read(prefs)==StudioOptions.Local,"save local mode");
            Expect(StudioOptions.Write(prefs,prefs) && StudioOptions.Read(prefs)==prefs,"save existing studio folder");
            var state = new Controller(()=>0);
            using (var host = new LocalHost(state,prefs))
            using (var window = new ControlWindow(host,state))
            {
                string reply;
                var follow = (CheckBox)window.Controls["followStudio"];
                Expect(follow.Enabled && !follow.Checked && window.Controls["studioSource"].Enabled,
                    "restoring a folder never auto-enables tracking");
                string poll = Json("studio",0,false);
                Expect(state.Poll(poll,out reply)==200 && reply=="{\"commands\":[]}","off keeps legacy wire contract");
                follow.Checked = true;
                Expect(!window.Controls["studioSource"].Enabled && state.Poll(poll,out reply)==200 &&
                    reply.Contains("\"studio\":null") && !reply.Contains(prefs),"enabled but offline, path private");
                Expect(state.Poll(poll.TrimEnd('}')+",\"studio\":\"start\"}",out reply)==400,"status cannot carry a command");
                follow.Checked = false;
                Expect(state.Poll(poll,out reply)==200 && reply=="{\"commands\":[]}","operator opt-out immediate");
            }
            File.WriteAllText(Path.Combine(prefs,"studio-folder.txt"),@"\\server");
            Expect(StudioOptions.Read(prefs)=="","corrupt saved path ignored");
        }

        private static void TestMotion(string folder, string prefs)
        {
            long time = 0;
            var state = new Controller(() => time);
            using (var host = new LocalHost(state, prefs))
            using (var form = new ControlWindow(host, state))
            {
                string response;
                const string empty = "{\"commands\":[]}";
                const string id = "motion";
                var automatic = Json(id, 0, false);
                Expect(state.Poll(automatic.Replace("\"manual\":false", "\"manual\":\"false\""), out response) == 400, "strict manual boolean");
                Expect(state.Poll(automatic.Replace("manual", "other"), out response) == 400, "reject unknown seventh field");
                Expect(state.Poll(Json(id, 0), out response) == 200, "legacy status");
                form.Sync();
                Expect(form.Controls["mode"] != null && form.Controls["fontUp"] != null, "reading mode and font controls");
                Expect(!form.Controls["mode"].Enabled && !form.Controls["fontUp"].Enabled, "legacy clients lack extended controls");
                Expect(state.Poll(automatic, out response) == 200 && response == empty, "manual-capable client starts paused");
                form.Sync();
                Func<string[],string> dropped = paths => ControlWindow.DropPath(new DataObject(DataFormats.FileDrop,paths));
                Expect(form.AllowDrop && dropped(new[]{@"C:\test\story.TXT"}) != null, "native plain text drop");
                Expect(dropped(new[]{@"C:\test\نشرة.prompter.json"}) != null, "native script drop");
                Expect(dropped(new[]{@"C:\test\video.mp4"}) == null, "no video drops");
                Expect(dropped(new[]{@"C:\test\a.txt",@"C:\test\b.json"}) == null, "one script per review");
                Expect(dropped(new[]{@"\\server\test\story.txt"}) == null, "no remote file drops");
                Expect(!state.EnqueueReview("story.txt",new byte[1],state.Read().Generation+1),"stale review generation blocked");
                CheckLayout(form, Path.Combine(folder, "automatic.png"));
                Expect(host.SwitchLanguage(), "set English");
                form.Sync();
                Expect(form.RightToLeft == RightToLeft.No && form.Controls["next"].Text == "Next" &&
                    form.Controls["play"].Text == "Play" && ((Label)Field(form,"title")).Text == "أخبار المساء",
                    "English controls preserve Arabic editorial text");
                CheckLayout(form, Path.Combine(folder,"english.png"));
                using (var client = new MadarClient((request, body) => { throw new Exception("Unexpected connection"); }, prefs))
                using (var picker = new MadarPicker(client, state, state.Read().Generation,true))
                {
                    Expect(!picker.Visible && picker.Text == "Open from Madar" && picker.RightToLeft == RightToLeft.No,"English picker");
                    Expect(((Button)Field(picker,"signIn")).Text=="Staff sign-in","English sign-in");
                }
                Expect(host.SwitchLanguage(),"restore Arabic");
                form.Sync();
                long generation = state.Read().Generation;
                Expect(!state.Enqueue("lineUp", generation), "no line key in auto");
                Click(form, "mode");
                Expect(!state.Enqueue("manual", generation) && !state.Enqueue("play", generation), "no repeat or stale play while changing mode");
                Expect(state.Poll(automatic, out response) == 200 &&
                    response == "{\"commands\":[{\"id\":1,\"action\":\"manual\"}]}", "absolute manual command");
                string pending = response;
                Expect(state.Poll(automatic, out response) == 200 && response == pending, "retry with same id");
                Expect(state.Poll(Json(id, 1, true).Replace("165","60"), out response) == 200 && response == empty, "manual acknowledgement");
                form.Sync();
                CheckLayout(form, Path.Combine(folder, "manual.png"));
                Expect(!state.Enqueue("play", generation) && !state.Enqueue("faster", generation), "manual has no playback or speed commands");
                foreach (string key in new[] { "play", "slower", "faster", "fontUp", "fontDown" }) Click(form, key);
                Expect(state.Poll(Json(id, 1, true), out response) == 200 && response ==
                    "{\"commands\":[{\"id\":2,\"action\":\"lineDown\"},{\"id\":3,\"action\":\"lineUp\"},{\"id\":4,\"action\":\"lineDown\"}," +
                    "{\"id\":5,\"action\":\"fontUp\"},{\"id\":6,\"action\":\"fontDown\"}]}", "manual stepping and font commands in order");
                Expect(state.Poll(Json(id, 6, true).Replace("\"blank\":false", "\"blank\":true"), out response) == 200, "blank in manual");
                form.Sync();
                Expect(!form.Controls["play"].Enabled && !form.Controls["slower"].Enabled && !form.Controls["faster"].Enabled, "blank disables line keys");
                Click(form, "mode");
                Expect(state.Poll(Json(id, 6, true), out response) == 200 &&
                    response == "{\"commands\":[{\"id\":7,\"action\":\"auto\"}]}", "return to auto never appends play");
                Expect(state.Poll(Json(id, 7, false), out response) == 200 && response == empty, "no replay after acknowledgement");
                form.Sync();
                Click(form, "play");
                Expect(state.Poll(Json(id, 7, false), out response) == 200 &&
                    response == "{\"commands\":[{\"id\":8,\"action\":\"play\"}]}", "explicit auto play");
                Expect(state.Poll(Json(id, 8, false), out response) == 200 && state.Enqueue("manual", generation), "manual before disconnect");
                time += 3000;
                Expect(state.Poll(Json(id, 8, false), out response) == 200 && response == empty, "expired switch discarded");
            }
        }
        [STAThread]
        private static void Main(string[] args)
        {
            long clock = 0;
            var state = new Controller(delegate { return clock; });
            string prefsDirectory = Path.Combine(args[1], "display-" + Guid.NewGuid().ToString("N"));
            var host = new LocalHost(state, prefsDirectory);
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
                foreach (string item in new[] { "index.html", "app.js", "app.css", "prompter.svg" })
                {
                    var response = Request(uri, "GET", path + item + (item == "index.html" ? uri.Query : ""), headers);
                    Expect(Status(response, 200), "embedded asset " + item);
                    if (item == "prompter.svg") Expect(response.Contains("Content-Type: image/svg+xml"), "browser icon MIME");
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
            using (var reopened = new LocalHost(new Controller(delegate { return clock; }), prefsDirectory))
            {
                var next = new Uri(reopened.Url);
                Expect(next.AbsolutePath != uri.AbsolutePath, "secret rotates on reopen");
                Expect(Status(Request(next, "GET", path, "Host: " + next.Authority + "\r\n"), 404), "old URL blocked");
            }
            TestDelayedScriptReceipt(prefsDirectory);
            TestMotion(args[1], prefsDirectory);
            TestStudioFollow(args[1]);
            File.Delete(Path.Combine(prefsDirectory, "ui-language.txt"));
            TestDisplayPrefs(prefsDirectory);
            TestMadar();
            TestPicker();
            TestLinkLoss();
            TestInstallOrigin(args[1]);
            TestRefreshButton(prefsDirectory);
            TestRefreshButton(prefsDirectory, true);
            TestServerSelection(args[1]);
            TestStudioDevice(args[1]);
            TestStudioOrigin(args[1]);
            Console.WriteLine("PASS " + checks + " local prompter checks");
        }
    }
}
