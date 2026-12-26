using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.IO;
using System.Threading;
using System.Text;

namespace MadarGraphics
{
    internal interface IFrameSink : IDisposable
    {
        void Present(Bitmap frame);
        int Interval { get; }
        string Name { get; }
    }

    // Rendering, PNG compression and native sends are off the control thread. A new
    // scene supersedes any unsent one. No playback or queue commands come from sinks.
    internal sealed class FrameOutput : IDisposable
    {
        private sealed class Scene
        {
            public Action<Graphics,Rectangle,long> Draw;
            public long Start;
            public readonly Stopwatch Age = Stopwatch.StartNew();
        }
        private readonly Thread worker;
        private readonly Func<CancellationToken,IFrameSink> open;
        private readonly CancellationTokenSource cancel = new CancellationTokenSource();
        private readonly AutoResetEvent wake = new AutoResetEvent(false);
        private volatile Scene current;
        private volatile bool closing;
        internal volatile bool Failed;
        internal volatile string Failure;
        private volatile bool timedOut;
        internal bool TimedOut { get { return timedOut; } }
        internal volatile string Name = "جارٍ التجهيز";
        internal volatile string Address;
        internal volatile int Sent, Late;
        internal bool Ready { get { return !closing && !Failed && Sent > 0; } }

        internal FrameOutput(Func<CancellationToken,IFrameSink> create)
        {
            open = create;
            worker = new Thread(Pump) { IsBackground = true, Name = "Madar Graphics Output" };
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();
        }

        internal void Publish(Action<Graphics,Rectangle,long> draw, long ms)
        {
            if (closing || Failed) return;
            current = draw == null ? null : new Scene { Draw = draw, Start = ms };
            wake.Set();
        }

        private void Pump()
        {
            try
            {
                var token = cancel.Token;
                token.ThrowIfCancellationRequested();
                using (var sink = open(token))
                using (var image = new Bitmap(1920,1080,PixelFormat.Format32bppArgb))
                {
                    token.ThrowIfCancellationRequested();
                    Name = sink.Name;
                    var web = sink as BrowserOutput;
                    bool archive = sink is PngRecorder;
                    if (web != null) Address = web.Url;
                    var clock = Stopwatch.StartNew();
                    var rect = new Rectangle(Point.Empty,image.Size);
                    long next = 0;
                    while (!closing)
                    {
                        Scene snapshot = current;
                        if (archive && snapshot==null) { wake.WaitOne(); next=clock.ElapsedMilliseconds; continue; }
                        using (var canvas = Graphics.FromImage(image))
                        {
                            canvas.Clear(Color.Transparent);
                            if (snapshot != null) snapshot.Draw(canvas,rect,snapshot.Start + snapshot.Age.ElapsedMilliseconds);
                        }
                        if (snapshot != current || closing) continue;
                        sink.Present(image);
                        Sent++;
                        next += sink.Interval;
                        long wait = next - clock.ElapsedMilliseconds;
                        if (wait < 0) { Late++; next = clock.ElapsedMilliseconds; }
                        if (wake.WaitOne(web != null && snapshot == null ? Timeout.Infinite : (int)Math.Max(0,wait)))
                            next = clock.ElapsedMilliseconds;
                    }
                    // An opening cancelled before its first frame must never send
                    // a black frame. Only clear a source that already sent frames.
                    if (Sent > 0 && !TimedOut && !archive)
                    {
                        using (var canvas = Graphics.FromImage(image)) canvas.Clear(Color.Transparent);
                        sink.Present(image);
                    }
                }
            }
            catch (OperationCanceledException) { if (!closing) Failed = true; }
            catch (Exception error) { Failure=error.GetType().Name; Failed = true; }
            finally { Address = null; }
        }
        public void Dispose()
        {
            if (closing) return;
            closing = true;
            cancel.Cancel();
            current = null;
            wake.Set();
            if (worker.Join(1500)) { wake.Dispose(); cancel.Dispose(); }
            else Failed = timedOut = true;
        }
    }

    // One private read-only page on loopback, never a wildcard bind. The random
    // per-session path is required for the page, script and frame. No filesystem paths.
    internal sealed class BrowserOutput : IFrameSink
    {
        private readonly TcpListener listener = new TcpListener(IPAddress.Loopback,0);
        private readonly string path = "/" + Guid.NewGuid().ToString("N") + "/";
        private readonly string host;
        private volatile byte[] pixels;
        private volatile bool closing;
        private int inflight;
        internal string Url { get { return "http://" + host + path; } }
        public string Name { get { return "متصفح محلي شفاف"; } }
        public int Interval { get { return 80; } }
        private static readonly byte[] Page = Encoding.UTF8.GetBytes(
            "<!doctype html><meta charset=utf-8><title>Madar Graphics</title><style>body,html{margin:0;background:transparent;overflow:hidden}img{display:block;width:100vw;height:100vh;object-fit:contain}</style><img alt=''><script src='view.js'></script>");
        private static readonly byte[] Script = Encoding.UTF8.GetBytes(
            "const img=document.querySelector('img');let url='',last=0;function clear(){img.removeAttribute('src');URL.revokeObjectURL(url);url=''}"+
            "async function frame(){const c=new AbortController(),t=setTimeout(()=>c.abort(),1500);try{const r=await fetch('frame.png',{cache:'no-store',signal:c.signal});"+
            "if(!r.ok)throw Error();const next=URL.createObjectURL(await r.blob());img.src=next;URL.revokeObjectURL(url);url=next;last=Date.now()}"+
            "catch(e){clear()}finally{clearTimeout(t);setTimeout(frame,65)}}setInterval(()=>{if(Date.now()-last>1600)clear()},400);frame();");
        internal BrowserOutput()
        {
            listener.Start(8);
            host = "127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port;
            new Thread(Accept) { IsBackground = true }.Start();
        }
        public void Present(Bitmap image)
        {
            using (var stream = new MemoryStream())
            {
                image.Save(stream, ImageFormat.Png);
                pixels = stream.ToArray();
            }
        }
        private void Accept()
        {
            while (!closing)
            {
                try
                {
                    var peer = listener.AcceptTcpClient();
                    if (Interlocked.Increment(ref inflight) > 8) { peer.Close(); Interlocked.Decrement(ref inflight); continue; }
                    ThreadPool.QueueUserWorkItem(Serve,peer);
                }
                catch (SocketException) { if (!closing) Thread.Sleep(50); }
                catch (ObjectDisposedException) { return; }
            }
        }
        private void Serve(object state)
        {
            try
            {
                using (var peer = (TcpClient)state)
                using (var stream = peer.GetStream())
                {
                    peer.ReceiveTimeout = peer.SendTimeout = 1500;
                    var bytes = new byte[8192];
                    int count = 0;
                    string request = "";
                    var time = Stopwatch.StartNew();
                    while (count < bytes.Length && time.ElapsedMilliseconds < 1800)
                    {
                        int n = stream.Read(bytes,count,bytes.Length-count);
                        if (n == 0) return;
                        count += n;
                        request = Encoding.ASCII.GetString(bytes,0,count);
                        if (request.Contains("\r\n\r\n")) break;
                    }
                    if (!request.EndsWith("\r\n\r\n",StringComparison.Ordinal)) return;
                    var rows = request.Split(new[] { "\r\n" },StringSplitOptions.None);
                    int hosts = 0;
                    foreach (string row in rows)
                    {
                        if (row.StartsWith("Host:",StringComparison.OrdinalIgnoreCase))
                        {
                            if (row.Substring(5).Trim() != host) return;
                            hosts++;
                        }
                        if (row.StartsWith("Origin:",StringComparison.OrdinalIgnoreCase) && row.Substring(7).Trim() != "http://" + host) return;
                    }
                    if (hosts != 1 || closing) return;
                    string prefix = "GET " + path;
                    string type = "text/plain";
                    byte[] body = null;
                    if (rows[0] == prefix + " HTTP/1.1") { body = Page; type = "text/html"; }
                    if (rows[0] == prefix + "view.js HTTP/1.1") { body = Script; type = "application/javascript"; }
                    if (rows[0] == prefix + "frame.png HTTP/1.1") { body = pixels; type = "image/png"; }
                    string status = body == null ? "404 Not Found" : "200 OK";
                    body = body ?? new byte[0];
                    byte[] header = Encoding.ASCII.GetBytes("HTTP/1.1 " + status + "\r\nContent-Type: " + type +
                        "\r\nCache-Control: no-store\r\nConnection: close\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff" +
                        "\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src blob:; connect-src 'self'; script-src 'self'; frame-ancestors 'none'" +
                        "\r\nCross-Origin-Resource-Policy: same-origin\r\nContent-Length: " + body.Length + "\r\n\r\n");
                    stream.Write(header,0,header.Length);
                    stream.Write(body,0,body.Length);
                }
            }
            catch (IOException) {}
            catch (SocketException) {}
            catch (ObjectDisposedException) {}
            finally { Interlocked.Decrement(ref inflight); }
        }
        public void Dispose() { closing = true; listener.Stop(); pixels = null; }
    }
}
