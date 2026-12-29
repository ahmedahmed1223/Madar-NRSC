using System;
using System.IO;
using System.Drawing;
using System.Net;
using System.Threading;
using System.Windows.Forms;

namespace MadarGraphics {
    internal static class CheckPortable {
        static void Require(bool value, [System.Runtime.CompilerServices.CallerLineNumber] int line = 0) {
            if (!value) throw new Exception("Unexpected player behavior at line " + line);
        }
        static void CheckPlaylist(Show sample,string data) {
            var list = new Playlist();
            string path = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N")+".madar.json");
            try {
                bool rejected = false;
                try { list.Add(Show.Parse(data)); } catch (InvalidDataException) { rejected = true; }
                Require(rejected);
                list.Add(sample);
                list.Save(path,"الأولى");
                list.Add(sample);
                list.Save(path,"الثانية");
                Require(Show.Read(path).Stories.Count == 2);
                Require(Show.Read(path+".previous.madar.json").Title == "الأولى");
                Require(!File.ReadAllText(path).Contains("packagePath"));
                list.Items.Clear();
                try { list.Save(path,"فارغة"); } catch (InvalidDataException) {}
                Require(Show.Read(path).Title == "الثانية");
            }
            finally {
                if (File.Exists(path)) File.Delete(path);
                if (File.Exists(path+".previous.madar.json")) File.Delete(path+".previous.madar.json");
            }
        }
        static void CheckOptional(string optional) {
            var sample = Show.Parse(optional);
            var cue = sample.Stories[0].Cues[0];
            Require(cue.Values.Count == 0);
            using (var bitmap = new Bitmap(1920,1080))
            using (var g = Graphics.FromImage(bitmap)) {
                Renderer.Draw(g,new Rectangle(Point.Empty,bitmap.Size),cue.Doc,cue.Values,1000);
                bool visible = false;
                for (int y=820; y<920 && !visible; y++)
                    for (int x=100; x<1700; x++) if (bitmap.GetPixel(x,y).A>0) { visible=true; break; }
                Require(visible);
            }
            Require(Show.Parse(optional.Replace("عمر","أب🌐")).Stories.Count == 1);
            foreach (string invalid in new [] { optional.Replace("false","true"), optional.Replace("عمر","ع"),
                optional.Replace("عمر","أبجد"), optional.Replace("عمر","🌐"), optional.Replace("عمر"," ع"),
                optional.Replace("\"key\":\"guest\"","\"key\":\"missing\"") }) {
                bool rejected = false;
                try { Show.Parse(invalid); } catch (InvalidDataException) { rejected = true; }
                Require(rejected);
            }
            Console.WriteLine("PASS optional field fallback rendered; required, unknown, short and long values rejected");
        }
        static void CheckMotion(string data) {
            string layer = "{\"kind\":\"shape\",\"id\":\"shape\",\"x\":0,\"y\":0,\"width\":100,\"height\":100," +
                "\"color\":\"#0088ff\",\"startMs\":0,\"endMs\":1000,\"exit\":\"fade\",\"exitMs\":200,\"opacity\":50," +
                "\"easing\":\"linear\",\"frames\":[{\"at\":50,\"x\":200,\"y\":0,\"opacity\":100}]},";
            string json = data.Replace("\"layers\":[","\"layers\":["+layer);
            var cue = Show.Parse(json).Stories[0].Cues[0];
            using (var bitmap = new Bitmap(1920,1080))
            using (var g = Graphics.FromImage(bitmap)) {
                var rect = new Rectangle(Point.Empty,bitmap.Size);
                Renderer.Draw(g,rect,cue.Doc,cue.Values,250);
                Require(bitmap.GetPixel(150,50).A == 191 && bitmap.GetPixel(50,50).A == 0);
                g.Clear(Color.Transparent);
                Renderer.Draw(g,rect,cue.Doc,cue.Values,900);
                Require(bitmap.GetPixel(250,50).A == 128);
            }
            foreach (string invalid in new [] {json.Replace("\"at\":50","\"at\":101"),json.Replace("\"exitMs\":200","\"exitMs\":1001"),
                json.Replace("\"opacity\":50","\"opacity\":101"), json.Replace("\"x\":200","\"x\":1900")}) {
                bool rejected = false;
                try { Show.Parse(invalid); } catch (InvalidDataException) { rejected=true; }
                Require(rejected);
            }
        }
        static void CheckTransparentLayer() {
            // Reuse a deliberately contaminated, premultiplied surface just
            // as the local output does. Do not instantiate or show a form.
            using (var bitmap = new Bitmap(80,40,System.Drawing.Imaging.PixelFormat.Format32bppPArgb)) {
                using (var g = Graphics.FromImage(bitmap)) g.Clear(Color.Magenta);
                LocalOutput.PaintLayer(bitmap, (g,b,t) => {
                    using (var ink = new SolidBrush(Color.FromArgb(128,0,255,255))) g.FillRectangle(ink,0,0,20,20);
                },0);
                var pixel = bitmap.GetPixel(10,10);
                Require(pixel.A == 128 && pixel.R == 0 && pixel.G >= 254 && pixel.B >= 254);
                Require(bitmap.GetPixel(60,30).ToArgb() == 0);
                LocalOutput.PaintLayer(bitmap, (g,b,t) => g.FillRectangle(Brushes.Red,50,20,20,20),1);
                Require(bitmap.GetPixel(10,10).ToArgb() == 0 && bitmap.GetPixel(60,30).ToArgb() == Color.Red.ToArgb());
                LocalOutput.PaintLayer(bitmap, (g,b,t) => {},2);
                for (int y=0; y<bitmap.Height; y++) for(int x=0; x<bitmap.Width; x++) Require(bitmap.GetPixel(x,y).ToArgb()==0);
            }
        }
        static void CheckBrowser(bool interactive) {
            CheckTransparentLayer();
            if (!interactive && IntPtr.Size == 8) Require(System.Runtime.InteropServices.Marshal.SizeOf(typeof(NdiOutput.Video)) == 72);
            using (var engine = new FrameOutput(token => new BrowserOutput()))
            using (var browser = new WebClient { Proxy = null }) {
                Require(SpinWait.SpinUntil(()=>engine.Ready,5000));
                string url = engine.Address;
                Require(url.StartsWith("http://127.0.0.1:") && browser.DownloadString(url).Contains("view.js"));
                bool rejected = false;
                try { browser.DownloadString(new Uri(new Uri(url),"/frame.png")); }
                catch (WebException e) { using (var resp=(HttpWebResponse)e.Response) rejected=resp.StatusCode==HttpStatusCode.NotFound; }
                Require(rejected);
                int count = engine.Sent;
                engine.Publish((g,rect,t) => g.FillRectangle(Brushes.Red,50,50,100,100),0);
                Require(SpinWait.SpinUntil(()=>engine.Sent>count,5000));
                using (var stream=new MemoryStream(browser.DownloadData(url+"frame.png")))
                using (var bitmap=new Bitmap(stream)) {
                    Require(bitmap.Width==1920 && bitmap.Height==1080 && bitmap.GetPixel(10,10).A==0 &&
                        bitmap.GetPixel(100,100).R==255 && bitmap.GetPixel(100,100).A==255);
                }
                if (interactive) {
                    Console.WriteLine(url);
                    Console.ReadLine();
                    using (var blocked = new ManualResetEvent(false))
                    using (var resume = new ManualResetEvent(false)) {
                        int stall = 0;
                        engine.Publish((g,rect,t) => {
                            if (Volatile.Read(ref stall) != 0) { blocked.Set(); resume.WaitOne(10000); }
                            using (var ink = new SolidBrush(Color.FromArgb(128,0,255,255)))
                                g.FillRectangle(ink,1600,800,100,100);
                        },0);
                        Console.ReadLine();
                        Volatile.Write(ref stall,1);
                        Require(blocked.WaitOne(5000));
                        Console.WriteLine("STALLED");
                        Console.ReadLine();
                        int beforeCut = engine.Sent;
                        engine.Publish(null,0);
                        resume.Set();
                        Require(SpinWait.SpinUntil(() => engine.Sent > beforeCut,5000));
                    }
                }
                engine.Publish(null,0);
                Require(SpinWait.SpinUntil(()=>{
                    using (var stream=new MemoryStream(browser.DownloadData(url+"frame.png")))
                    using (var bitmap=new Bitmap(stream)) return bitmap.GetPixel(100,100).A==0;
                },5000));
                if (interactive) {
                    Console.WriteLine("CLEARED");
                    Console.ReadLine();
                    engine.Publish((g,rect,t) => g.FillRectangle(Brushes.Red,50,50,100,100),0);
                    Console.ReadLine();
                    engine.Publish(null,0);
                    Console.ReadLine();
                    engine.Publish((g,rect,t) => g.FillRectangle(Brushes.Red,50,50,100,100),0);
                    Console.ReadLine();
                }
            }
        }
        static FollowSession CheckFollow(Show show, string data) {
            var origin = new Uri("https://madar.example.org:8443");
            string token = new string('c',64);
            string changed = new string('d',64);
            var updated = Show.Parse(data.Replace(show.Snapshot,changed).Replace("مريم","سارة"));
            Require(Transfer.Payload(token,null) == "{\"token\":\"" + token + "\"}");
            Require(Transfer.Payload(token,changed) == "{\"token\":\"" + token + "\",\"snapshot\":\"" + changed + "\"}");
            var request = Transfer.Request(origin, "follow");
            Require(request.Method == "POST" && !request.AllowAutoRedirect &&
                request.RequestUri.AbsoluteUri == "https://madar.example.org:8443/api/v1/graphics-control/follow");
            Require(request.Headers["X-NRCS-Client"] == "web" && request.ContentType == "application/json");
            var session = new FollowSession(origin, token, show);
            session.Observe(204,null);
            Require(session.CanStart && session.Snapshot == show.Snapshot && session.Pending == null);
            session.Observe(0,null);
            Require(session.Offline && session.CanStart && session.Current == show);
            session.Observe(409,null);
            Require(!session.CanStart && session.Snapshot == new string('0',64));
            session.Observe(503,null);
            Require(!session.CanStart && session.Offline);
            session.Observe(204,null);
            Require(!session.CanStart);
            session.Observe(200,show);
            Require(session.CanStart && !session.Offline);
            session.Observe(200,updated);
            session.Observe(204,null);
            Require(!session.CanStart && session.Pending == updated && session.Current == show && session.Snapshot == changed);
            session.Observe(409,null);
            Require(session.Pending == null && !session.Apply());
            session.Observe(200,Show.Parse(data.Replace(show.BulletinId,"other")));
            Require(!session.CanStart && !session.Apply());
            session.Observe(200,updated);
            session.Observe(0,null);
            Require(!session.Apply());
            session.Observe(204,null);
            Require(session.Apply() && session.CanStart && session.Current == updated && session.Pending == null);
            foreach (int code in new[] {403,404,410}) {
                var ended = new FollowSession(origin, token, show);
                ended.Observe(200,updated);
                ended.Observe(code,null);
                ended.Observe(200,updated); // delayed reply cannot revive a revoked grant
                Require(!ended.Following && !ended.CanStart && !ended.Apply() && ended.Current == show);
            }
            session.Observe(200,show);
            return session;
        }
        [STAThread] static void Main(string[] args) {
            if (args.Length==2 && args[0]=="--rows-reopen") {
                Application.EnableVisualStyles();
                ControlWindow.VerifyRowRestart(args[1]);
                return;
            }
            if (args.Length==1 && args[0]=="--classic-output") { Environment.ExitCode=ClassicProcessChecks.Child(); return; }
            if (args.Length==1 && args[0]=="--classic-process-test") { ClassicProcessChecks.Run(); return; }
            if (args.Length==2 && args[0]=="--classic-soak") { ClassicProcessChecks.Soak(args[1]); return; }
            if (args.Length==1 && args[0]=="--ograf-test") { OgrafChecks.Run(); return; }
            if (args.Length==1 && args[0]=="--browser-test") { CheckBrowser(true); return; }
            Uri server;
            string key;
            bool follow;
            string valid = "https://madar.example.org:8443/#madar-graphics=" + new string('b', 64);
            Require(TransferDialog.TryCode(valid, out server, out key, out follow) && !follow);
            Require(server.Port == 8443 && key.Length == 64 && server.Fragment == "");
            Require(TransferDialog.TryCode(valid.Replace("graphics=", "graphics-follow="), out server, out key, out follow)
                && follow && key == new string('b',64));
            foreach (var value in new[] {valid.Replace("https", "http"), valid+"0", valid.Substring(0,valid.Length-1),
                valid.Replace("madar.", "x@madar."), valid.Replace("/#", "/test#"), valid.Replace("/#", "/?code="),
                valid.Replace("graphics=", "graphics-follow-follow="), valid.Replace("madar.example.org","127.0.0.1")})
                Require(!TransferDialog.TryCode(value, out server, out key, out follow));
            Show show = Show.Read(args[0]);
            Require(show.Stories.Count == 1 && show.Stories[0].Cues.Count == 2);
            var items = show.Stories[0].Cues;
            Require(items[0].Doc == items[1].Doc && items[0].Values["guest"] != items[1].Values["guest"]);
            string data = File.ReadAllText(args[0]);
            CheckOptional(File.ReadAllText(Path.Combine(Path.GetDirectoryName(args[0]), "optional.madar.json")));
            CheckPlaylist(show,data);
            CheckMotion(data);
            CheckBrowser(false);
            Console.WriteLine("PASS standalone save/recover, motion, loopback-only transparent 1080p PNG, clear. No device initialized.");
            var session = CheckFollow(show, data);
            foreach (var value in new[] {data.Replace("REHEARSAL_ONLY","LIVE"), data.Replace("madar-template-v1","ograf"),
                data.Replace("\"layer\":3", "\"layer\":100"), data.Replace("\"key\":\"guest\"","\"key\":\"other\"")}) {
                bool rejected = false;
                try { Show.Parse(value); } catch (InvalidDataException) { rejected = true; }
                Require(rejected);
            }
            Application.EnableVisualStyles();
            ControlWindow.CheckCueRows(args[0]);
            ControlWindow.CheckStoredRows(args[0]);
            OgrafChecks.Run();
            ControlWindow.CheckLayouts();
            OperatorSettingsChecks.Run(args[0]);
            LanguageChecks.Run(args[0]);
            NamedPresetChecks.Run();
            ClassicProcessChecks.Run();
            SafetyChecks.Run(args[0]);
            DeviceChecks.Run(args[0]);
            LibraryChecks.Run(args[0]);
            LoopChecks.Run(args[0]);
            LayerChecks.Run(args[0]);
            PlaylistTabsChecks.Run(args[0]);
            PlaylistDropChecks.Run(args[0]);
            StudioFollowChecks.Run(args[0]);
            DesignerChecks.Run();
            ClipChecks.Run();
            ContinuityChecks.Run(args[0]);
            using (var dialog = new TransferDialog())
            using (var window = new ControlWindow()) {
                window.Opacity = 0;
                window.ShowInTaskbar = false;
                window.Show();
                window.LoadShow(show);
                Application.DoEvents();
                Require(window.Controls.Count > 0 && window.Controls[0].Width > 0);
                window.LoadShow(session.Current, session);
                Require(window.apply.Enabled && !window.take.Enabled && window.followBar.Visible);
                window.apply.PerformClick();
                Require(!window.apply.Enabled && window.take.Enabled && session.Current == show);
                session.Observe(410,null);
                window.LoadShow(show);
                Require(!window.followBar.Visible && window.take.Enabled);
                window.StartConfirmed(items, true);
                Require(window.RunningCount == 2 && !window.take.Enabled && window.stop.Enabled);
                window.next.PerformClick();
                Require(window.Selected == items[1] && window.RunningCount == 2);
                window.stop.PerformClick();
                Require(window.RunningCount == 0);
                var demo = Show.Read(Path.Combine(Path.GetDirectoryName(args[0]), "studio.madar.json"));
                window.Size = new Size(1440,920);
                window.LoadShow(demo);
                window.next.PerformClick();
                var first = window.Selected;
                window.StartConfirmed(new System.Collections.Generic.List<Cue> { first }, false);
                window.next.PerformClick();
                Require(window.RunningCount == 1 && window.Selected != first && window.take.Enabled);
                Application.DoEvents();
                if (args.Length > 1) using (var bitmap = new Bitmap(window.Width, window.Height)) {
                    window.DrawToBitmap(bitmap, new Rectangle(Point.Empty,bitmap.Size));
                    bitmap.Save(args[1], System.Drawing.Imaging.ImageFormat.Png);
                }
                window.StartConfirmed(new System.Collections.Generic.List<Cue> { window.Selected }, false);
                Require(window.RunningCount == 2 && !window.take.Enabled);
                window.remove.PerformClick();
                Require(window.RunningCount == 1 && window.take.Enabled);
                window.search.Text = "الطقس";
                Require(window.queue.Items.Count == 1 && window.RunningCount == 1);
                window.stop.PerformClick();
                Require(window.RunningCount == 0 && window.take.Enabled && !window.stop.Enabled);
            }
            Console.WriteLine("PASS pairing, follow, staged refresh, stale recovery, terminal rejection, local playback controls");
            Console.WriteLine("PASS separate preview/program, sequence, independent layers, OUT, search and stop all");
        }
    }
}
