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

    // Optional sender diagnostics. Only the thread owning the native handle
    // invokes this, never a UI callback, receiver or disposal callback.
    internal interface INdiFeedback
    {
        void ReadNdiStatus(out string sourceName,out int connections);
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
        internal volatile string Name = Ui.T("جارٍ التجهيز");
        internal volatile string Address;
        internal volatile int Sent, Late;
        private long lastFrame = Stopwatch.GetTimestamp();
        internal bool Ready { get { return !closing && !Failed && Sent > 0; } }
        // Only continuously clocked physical sinks call this check. A browser
        // or recorder is allowed to idle with no content. Pipe heartbeats and
        // inbound OGraf pixels are not proof that the driver is returning.
        internal bool CheckDeviceProgress()
        {
            if (closing || Failed) return false;
            int limitSeconds=Sent==0 ? 10 : 2;
            long stamp=Interlocked.Read(ref lastFrame);
            if (Stopwatch.GetTimestamp()-stamp < Stopwatch.Frequency*limitSeconds ||
                stamp!=Interlocked.Read(ref lastFrame)) return true;
            Failure="FrameStall";
            Failed=true;
            return false;
        }
        internal volatile string NdiSourceName;
        internal volatile int NdiConnections=-1;
        private int ndiRequested;
        internal bool NdiStatusPending { get { return Ready && Volatile.Read(ref ndiRequested)!=0; } }
        internal bool RequestNdiStatus()
        {
            return Ready && Address==null && Interlocked.CompareExchange(ref ndiRequested,1,0)==0;
        }
        internal void CompleteNdiStatus(string name,int count)
        {
            NdiSourceName=name ?? "";
            NdiConnections=count;
            Volatile.Write(ref ndiRequested,0);
        }
        private void ReadNdiStatus(IFrameSink sink)
        {
            var status=sink as INdiFeedback;
            string name=""; int count=-1;
            try { if (status!=null) status.ReadNdiStatus(out name,out count); }
            catch (Exception) { name=""; count=-1; } // optional diagnostics cannot disable output
            CompleteNdiStatus(name,count);
        }

        internal FrameOutput(Func<CancellationToken,IFrameSink> create)
        {
            open = create;
            worker = new Thread(Pump) { IsBackground = true, Name = "Madar Graphics Output" };
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();
        }

        // This constructor is a client for the classic device worker. Unlike the
        // in-process browser / recording sinks, it never renders or sends pixels.
        internal FrameOutput(Action<FrameOutput,CancellationToken,WaitHandle> relay)
        {
            worker = new Thread(new ThreadStart(delegate {
                try { relay(this,cancel.Token,wake); }
                catch (OperationCanceledException) { if (!closing) Failed=true; }
                catch (Exception error) { Failure=error.GetType().Name; Failed=true; }
            })) { IsBackground=true, Name="Madar output control" };
            worker.Start();
        }

        internal void Signal() { wake.Set(); }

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
                    bool presenting=false;
                    try
                    {
                        while (!closing && !Failed)
                        {
                            Scene snapshot = current;
                            if (archive && snapshot==null) { wake.WaitOne(); next=clock.ElapsedMilliseconds; continue; }
                            using (var canvas = Graphics.FromImage(image))
                            {
                                canvas.Clear(web == null ? Color.Transparent : Color.FromArgb(0));
                                if (snapshot != null) snapshot.Draw(canvas,rect,snapshot.Start + snapshot.Age.ElapsedMilliseconds);
                            }
                            if (snapshot != current || closing || Failed) continue;
                            presenting=true;
                            if (web == null) sink.Present(image);
                            else if (snapshot == null) web.Clear();
                            else web.Present(image, () => snapshot == current && !closing && !Failed);
                            presenting=false;
                            Interlocked.Exchange(ref lastFrame,Stopwatch.GetTimestamp());
                            Sent++;
                            if (closing || Failed) break;
                            if (NdiStatusPending) ReadNdiStatus(sink);
                            next += sink.Interval;
                            long wait = next - clock.ElapsedMilliseconds;
                            if (wait < 0) { Late++; next = clock.ElapsedMilliseconds; }
                            if (wake.WaitOne(web != null && snapshot == null ? Timeout.Infinite : (int)Math.Max(0,wait)))
                                next = clock.ElapsedMilliseconds;
                        }
                    }
                    finally
                    {
                        // Clear an established source even if drawing threw. Never
                        // retry a driver that threw in Present, stalled, or timed out.
                        if (Sent > 0 && !presenting && !Failed && !TimedOut && !archive)
                        {
                            using (var canvas = Graphics.FromImage(image)) canvas.Clear(Color.Transparent);
                            sink.Present(image);
                        }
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
        // A successful HTTP poll says nothing about the renderer. Expire its last
        // picture even when the loopback listener is still serving requests.
        private sealed class Picture
        {
            internal readonly Stopwatch Age = Stopwatch.StartNew();
            internal byte[] Png;
            internal Func<bool> Current;
        }
        private volatile Picture pixels;
        private readonly string source = Guid.NewGuid().ToString("N");
        private readonly byte[] page;
        private static readonly byte[] Blank = EmptyFrame();
        private volatile bool closing;
        private int inflight;
        internal string Url { get { return "http://" + host + path; } }
        public string Name { get { return Ui.T("متصفح محلي شفاف"); } }
        public int Interval { get { return 80; } }
        private static readonly byte[] Script = Encoding.UTF8.GetBytes(@"
const canvas=document.querySelector('canvas'), ctx=canvas.getContext('2d',{alpha:true});
const source=canvas.dataset.source;
let last=0, generation=0;
function clear(){ctx.clearRect(0,0,1920,1080);last=0}
async function frame(){
  const request=new AbortController(), timer=setTimeout(()=>request.abort(),1500);
  const start=performance.now(), current=generation;
  let image;
  try {
    const response=await fetch('frame.png',{cache:'no-store',mode:'same-origin',credentials:'omit',redirect:'error',signal:request.signal});
    if(response.status!==200 || response.headers.get('X-Madar-Source')!==source ||
       response.headers.get('Content-Type')!=='image/png')throw Error();
    const png=await response.blob(), head=new DataView(await png.slice(0,26).arrayBuffer());
    if(head.getUint32(0)!==0x89504e47 || head.getUint32(4)!==0x0d0a1a0a ||
       head.getUint32(8)!==13 || head.getUint32(12)!==0x49484452 ||
       head.getUint32(16)!==1920 || head.getUint32(20)!==1080 ||
       head.getUint8(24)!==8 || head.getUint8(25)!==6)throw Error();
    image=await createImageBitmap(png);
    if(request.signal.aborted || current!==generation || performance.now()-start>1500 ||
       image.width!==1920 || image.height!==1080)throw Error();
    ctx.globalCompositeOperation='copy';
    ctx.drawImage(image,0,0);
    last=performance.now();
  } catch {clear()}
  finally {if(image)image.close();clearTimeout(timer);setTimeout(frame,65)}
}
addEventListener('pagehide',()=>{generation++;clear()});
setInterval(()=>{if(last && performance.now()-last>1600)clear()},400);
frame();");
        internal BrowserOutput()
        {
            page = Encoding.UTF8.GetBytes(
                "<!doctype html><meta charset=utf-8><title>Madar Graphics</title>" +
                "<style>body,html{margin:0;background:transparent;overflow:hidden}canvas{display:block;width:100vw;height:100vh;object-fit:contain}</style>" +
                "<canvas width=1920 height=1080 data-source='" + source + "'></canvas><script src='view.js'></script>");
            listener.Start(8);
            host = "127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port;
            new Thread(Accept) { IsBackground = true }.Start();
        }
        private static byte[] EmptyFrame()
        {
            using (var blank = new Bitmap(1920,1080,PixelFormat.Format32bppArgb)) return Encode(blank);
        }
        private static byte[] Encode(Bitmap image)
        {
            using (var stream = new MemoryStream())
            {
                image.Save(stream, ImageFormat.Png);
                return stream.ToArray();
            }
        }
        public void Present(Bitmap image) { Present(image, null); }
        internal void Present(Bitmap image, Func<bool> current)
        {
            pixels = new Picture { Png = Encode(image), Current = current };
        }
        internal void Clear() { pixels = null; }
        private byte[] CurrentFrame()
        {
            var frame = pixels;
            return frame == null || frame.Age.ElapsedMilliseconds > 1600 ||
                (frame.Current != null && !frame.Current()) ? Blank : frame.Png;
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
                    if (rows[0] == prefix + " HTTP/1.1") { body = page; type = "text/html"; }
                    if (rows[0] == prefix + "view.js HTTP/1.1") { body = Script; type = "application/javascript"; }
                    if (rows[0] == prefix + "frame.png HTTP/1.1") { body = CurrentFrame(); type = "image/png"; }
                    string status = body == null ? "404 Not Found" : "200 OK";
                    body = body ?? new byte[0];
                    byte[] header = Encoding.ASCII.GetBytes("HTTP/1.1 " + status + "\r\nContent-Type: " + type +
                        "\r\nCache-Control: no-store\r\nConnection: close\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff" +
                        (type == "image/png" ? "\r\nX-Madar-Source: " + source : "") +
                        "\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; connect-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'" +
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
