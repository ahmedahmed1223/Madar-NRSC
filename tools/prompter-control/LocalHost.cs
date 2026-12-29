using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace MadarPrompter
{
    // No HTTP.sys registration, admin rights, wildcard listeners or filesystem routes.
    internal sealed class LocalHost : IDisposable
    {
        private readonly TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
        private readonly HashSet<TcpClient> peers = new HashSet<TcpClient>();
        private readonly Thread accept;
        private readonly Controller controller;
        private readonly DisplayPrefs display;
        internal readonly string PreferencesDirectory;
        internal string Language { get { return display.Language; } }
        internal bool SwitchLanguage() { return display.SetLanguage(Language == "ar" ? "en" : "ar") == 200; }
        private readonly string authority, prefix;
        private readonly byte[] html = Resource("index.html"), js = Resource("app.js"), css = Resource("app.css");
        private readonly byte[] icon = Resource("prompter.svg");
        private volatile bool closing;
        internal string Url { get { return "http://" + authority + prefix + "index.html?portable=1"; } }

        private static byte[] Resource(string name)
        {
            using (var file = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
            using (var copy = new MemoryStream())
            {
                if (file == null) throw new InvalidDataException(name);
                file.CopyTo(copy);
                return copy.ToArray();
            }
        }

        internal LocalHost(Controller state) : this(state, DisplayPrefs.DefaultDirectory) { }

        internal LocalHost(Controller state, string preferencesDirectory)
        {
            controller = state;
            PreferencesDirectory = preferencesDirectory;
            display = new DisplayPrefs(preferencesDirectory);
            byte[] token = new byte[24];
            using (var random = RandomNumberGenerator.Create()) random.GetBytes(token);
            prefix = "/" + BitConverter.ToString(token).Replace("-", "").ToLowerInvariant() + "/";
            listener.ExclusiveAddressUse = true;
            listener.Start(12);
            authority = "127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port.ToString(CultureInfo.InvariantCulture);
            accept = new Thread(Accept) { IsBackground = true };
            accept.Start();
        }

        private void Accept()
        {
            while (!closing)
            {
                try
                {
                    var client = listener.AcceptTcpClient();
                    lock (peers)
                    {
                        if (closing || peers.Count >= 12) { client.Close(); continue; }
                        peers.Add(client);
                    }
                    ThreadPool.QueueUserWorkItem(Serve, client);
                }
                catch (SocketException) { if (!closing) Thread.Sleep(50); }
                catch (ObjectDisposedException) { return; }
                catch (InvalidOperationException) { if (closing) return; throw; }
            }
        }

        private void Serve(object item)
        {
            var client = (TcpClient)item;
            try
            {
                using (client)
                {
                    client.ReceiveTimeout = client.SendTimeout = 1500;
                    using (var stream = client.GetStream())
                    {
                        byte[] body;
                        string contentType;
                        int code = ReadRequest(stream, out body, out contentType);
                        if (!closing) Reply(stream, code, body, contentType);
                    }
                }
            }
            catch (IOException) { }
            catch (SocketException) { }
            catch (ObjectDisposedException) { }
            catch (InvalidOperationException) { }
            catch (ArgumentException) { }
            catch (FormatException) { }
            catch (OverflowException) { }
            finally { lock (peers) peers.Remove(client); }
        }

        private int ReadRequest(NetworkStream stream, out byte[] body, out string mime)
        {
            body = null;
            mime = "text/plain";
            var start = Stopwatch.StartNew();
            var buffer = new byte[8192];
            int size = 0, end = -1;
            string header = "";
            while (size < buffer.Length && start.ElapsedMilliseconds < 2000)
            {
                int read = stream.Read(buffer, size, buffer.Length - size);
                if (read == 0) return 400;
                size += read;
                header = Encoding.ASCII.GetString(buffer, 0, size);
                end = header.IndexOf("\r\n\r\n", StringComparison.Ordinal);
                if (end >= 0) break;
            }
            if (end < 0) return 400;
            var lines = header.Substring(0, end).Split(new[] { "\r\n" }, StringSplitOptions.None);
            var request = lines[0].Split(' ');
            if (request.Length != 3 || request[2] != "HTTP/1.1") return 400;
            var fields = new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 1; i < lines.Length; i++)
            {
                int colon = lines[i].IndexOf(':');
                if (colon <= 0) return 400;
                string key = lines[i].Substring(0, colon);
                if (key.Trim() != key || fields.ContainsKey(key)) return 400;
                fields.Add(key, lines[i].Substring(colon + 1).Trim());
            }
            string host, origin;
            if (!fields.TryGetValue("Host", out host) || host != authority) return 403;
            if (fields.TryGetValue("Origin", out origin) && origin != "http://" + authority) return 403;
            if (!request[1].StartsWith(prefix, StringComparison.Ordinal)) return 404;
            if (fields.ContainsKey("Transfer-Encoding") || fields.ContainsKey("Expect")) return 400;
            var path = request[1].Substring(prefix.Length);
            if (request[0] == "GET")
            {
                switch (path.Split('?')[0])
                {
                    case "": case "index.html": body = html; mime = "text/html"; break;
                    case "app.js": body = js; mime = "application/javascript"; break;
                    case "app.css": body = css; mime = "text/css"; break;
                    case "display-prefs":
                        var prefs = display.Read();
                        body = Encoding.UTF8.GetBytes(prefs ?? "{}");
                        mime = "application/json";
                        return prefs == null ? 503 : 200;
                    case "prompter.svg": body = icon; mime = "image/svg+xml"; break;
                    default: return 404;
                }
                return 200;
            }
            if (request[0] != "POST" || (path != "control" && path != "open-madar" && path != "display-prefs" && path != "language")) return 404;
            if (origin == null) return 403;
            string type, length;
            if (!fields.TryGetValue("Content-Type", out type) ||
                !String.Equals(type.Split(';')[0].Trim(), "application/json", StringComparison.OrdinalIgnoreCase)) return 415;
            int count;
            if (!fields.TryGetValue("Content-Length", out length) ||
                !Int32.TryParse(length, NumberStyles.None, CultureInfo.InvariantCulture, out count) ||
                count < 1 || count > (path == "display-prefs" || path == "language" ? DisplayPrefs.MaxBytes : 16384)) return 400;
            var data = new byte[count];
            int offset = size - end - 4;
            if (offset > count) return 400;
            Buffer.BlockCopy(buffer, end + 4, data, 0, offset);
            while (offset < count)
            {
                if (start.ElapsedMilliseconds >= 2000) return 400;
                int read = stream.Read(data, offset, count - offset);
                if (read == 0) return 400;
                offset += read;
            }
            if (closing) return 409;
            string json = "{}";
            string payload = new UTF8Encoding(false, true).GetString(data);
            int status = path == "display-prefs" ? display.Save(controller, payload, out json) :
                path == "language" ? display.SaveLanguage(controller, payload) :
                path == "open-madar" ? controller.RequestPicker(payload) : controller.Poll(payload, out json);
            body = Encoding.UTF8.GetBytes(json);
            mime = "application/json";
            return status;
        }

        private void Reply(NetworkStream stream, int status, byte[] data, string mime)
        {
            data = data ?? new byte[0];
            var line = status == 200 ? "200 OK" : status == 403 ? "403 Forbidden" :
                status == 404 ? "404 Not Found" : status == 409 ? "409 Conflict" :
                status == 415 ? "415 Unsupported Media Type" : status == 503 ? "503 Service Unavailable" : "400 Bad Request";
            var head = Encoding.ASCII.GetBytes("HTTP/1.1 " + line + "\r\nContent-Type: " + mime +
                "; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nReferrer-Policy: same-origin" +
                "\r\nX-Prompter-Language: " + Language +
                "\r\nCross-Origin-Resource-Policy: same-origin\r\nX-Content-Type-Options: nosniff" +
                "\r\nContent-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
                "img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" +
                "\r\nContent-Length: " + data.Length.ToString(CultureInfo.InvariantCulture) + "\r\n\r\n");
            stream.Write(head, 0, head.Length);
            if (data.Length > 0) stream.Write(data, 0, data.Length);
        }

        public void Dispose()
        {
            lock (peers)
            {
                if (closing) return;
                closing = true;
                listener.Stop();
                foreach (var client in peers) client.Close();
            }
            accept.Join(1500);
        }
    }
}
