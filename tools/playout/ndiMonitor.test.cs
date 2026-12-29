// Standalone rehearsal probe. Compile with Framework64 csc /platform:x64
// /r:System.Drawing.dll /r:System.Web.Extensions.dll /out:ndiMonitor.exe ndiMonitor.test.cs
// --self-test never loads NDI. Only --receive SECONDS (1..240) opens the receiver.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace MadarPlayout
{
    internal static class NdiMonitor
    {
        const string Label = "Madar TEST 105", Group = "MadarTEST105";
        const string Stamp = "yyyyMMdd-HHmmss-fff'Z'";
        static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
        static volatile bool stopping;

        // Use the v2 capture ABI for both frames, matching desktopNdi.cs.
        [StructLayout(LayoutKind.Sequential)] struct Receiver {
            public IntPtr Name, Url;
            public int Format, Bandwidth;
            public byte Fields;
            public IntPtr ReceiverName;
        }
        [StructLayout(LayoutKind.Sequential)] struct Video {
            public int Width, Height, Format, Numerator, Denominator;
            public float Aspect;
            public int Scan;
            public long Timecode;
            public IntPtr Pixels;
            public int Stride;
            public IntPtr Metadata;
            public long Timestamp;
        }
        [StructLayout(LayoutKind.Sequential)] struct Audio {
            public int Rate, Channels, Samples;
            public long Timecode;
            public IntPtr Data;
            public int Stride;
            public IntPtr Metadata;
            public long Timestamp;
        }
        [StructLayout(LayoutKind.Sequential)] struct Performance { public long Video, Audio, Metadata; }
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr LoadLibraryEx(string path, IntPtr file, int flags);
        [DllImport("kernel32.dll", ExactSpelling=true)] static extern IntPtr GetProcAddress(IntPtr library, string name);
        [DllImport("kernel32.dll")] static extern bool FreeLibrary(IntPtr library);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate byte Init();
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void Shutdown();
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr Create(ref Receiver config);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void Destroy(IntPtr rx);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Capture(IntPtr rx, ref Video v, ref Audio a, IntPtr meta, uint ms);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void FreeVideo(IntPtr rx, ref Video v);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void FreeAudio(IntPtr rx, ref Audio a);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void Counters(IntPtr rx, ref Performance total, ref Performance dropped);

        static T Bind<T>(IntPtr dll, string symbol) where T:class {
            var ptr = GetProcAddress(dll, "NDIlib_" + symbol);
            if (ptr == IntPtr.Zero) throw new EntryPointNotFoundException(symbol);
            return (T)(object)Marshal.GetDelegateForFunctionPointer(ptr, typeof(T));
        }

        // Construct the only permitted source locally. No finder, URL, fallback or command-line name.
        static string Source() {
            string host = Environment.MachineName;
            if (String.IsNullOrEmpty(host) || Array.Exists(host.ToCharArray(), c => c > 127 ||
                    (!Char.IsLetterOrDigit(c) && c != '-' && c != '_')))
                throw new InvalidOperationException("Unsupported local NDI host name");
            return host + " (" + Label + ")";
        }

        sealed class Cadence
        {
            public int Count, ArrivalGaps, NonIncreasingTimecodes;
            public long FirstMs = -1, LastMs = -1, MaxArrivalGapMs;
            long timecode;
            double duration;
            public long Record(long ms, long tc, double durationMs) {
                long gap = Count == 0 ? 0 : ms - LastMs;
                if (Count == 0) FirstMs = ms;
                // Arrival stalls are observations, distinct from SDK-reported queue drops.
                if (gap > Math.Max(100, duration * 2.5)) ArrivalGaps++;
                if (tc > 0 && tc < long.MaxValue && timecode > 0 && timecode < long.MaxValue && tc <= timecode)
                    NonIncreasingTimecodes++;
                timecode = tc;
                duration = durationMs;
                MaxArrivalGapMs = Math.Max(MaxArrivalGapMs, gap);
                Count++;
                LastMs = ms;
                return gap;
            }
        }

        sealed class Measurements
        {
            public readonly Cadence Picture = new Cadence(), Sound = new Cadence();
            public Performance SdkTotal, SdkDrops;
            public int Width, Height, SampleRate, Channels, Snapshots, SilentBlocks;
            public long SamplesPerChannel;
            public double Fps, PeakLeft, PeakRight, LongestSilenceMs;
            public double? ObservedFps {
                get { return Picture.LastMs > Picture.FirstMs ?
                    (Picture.Count - 1) * 1000.0 / (Picture.LastMs - Picture.FirstMs) : (double?)null; }
            }
            // Difference of received media durations. This cannot measure content lip sync.
            public double? AudioMinusVideoMs {
                get { return SampleRate == 0 || Fps == 0 ? (double?)null :
                    SamplesPerChannel * 1000.0 / SampleRate - Picture.Count * 1000.0 / Fps; }
            }
            readonly float[] plane = new float[48000];
            readonly TextWriter log;
            readonly string folder;
            long nextSnapshot;
            double silenceMs;
            public Measurements(TextWriter log, string folder) {
                this.log = log;
                this.folder = folder;
                log.WriteLine("utc,elapsedMs,kind,ordinal,gapMs,timecode100ns,timestamp100ns,width,height,fps,hz,channels,samples,peakLeftNdi,peakRightNdi,audioMinusVideoMs,snapshot");
            }
            public void Image(Video frame, long ms, DateTime utc) {
                if (frame.Width != 1920 || frame.Height != 1080 || frame.Stride != 7680 ||
                    frame.Pixels == IntPtr.Zero || frame.Scan != 1 || frame.Denominator <= 0 ||
                    frame.Numerator != 25L * frame.Denominator ||
                    (frame.Format != 0x41524742 && frame.Format != 0x58524742))
                    throw new InvalidDataException("Unexpected video format, expected BGRX/BGRA 1080p25");
                Width = frame.Width;
                Height = frame.Height;
                Fps = (double)frame.Numerator / frame.Denominator;
                long gap = Picture.Record(ms, frame.Timecode, 1000 / Fps);
                string file = "";
                if (ms >= nextSnapshot) {
                    file = utc.ToString(Stamp) + "-v" + Picture.Count.ToString("D5") + ".jpg";
                    using (var original = new Bitmap(Width, Height, frame.Stride, PixelFormat.Format32bppRgb, frame.Pixels))
                        original.Save(Path.Combine(folder, file), ImageFormat.Jpeg);
                    Snapshots++;
                    nextSnapshot = ms + 1000;
                }
                log.WriteLine("{0:O},{1},video,{2},{3},{4},{5},{6},{7},{8},,,,,,{9:F3},{10}",
                    utc, ms, Picture.Count, gap, frame.Timecode, frame.Timestamp, Width, Height, Fps, AudioMinusVideoMs, file);
            }
            double Peak(IntPtr data, int length) {
                Marshal.Copy(data, plane, 0, length);
                double peak = 0;
                for (int i = 0; i < length; i++) peak = Math.Max(peak, Math.Abs(plane[i]));
                if (Double.IsNaN(peak) || Double.IsInfinity(peak)) throw new InvalidDataException("Invalid audio samples");
                return peak;
            }
            public void Block(Audio frame, long ms, DateTime utc) {
                if (frame.Data == IntPtr.Zero || frame.Rate != 48000 || frame.Channels != 2 ||
                    frame.Samples <= 0 || frame.Samples > plane.Length ||
                    frame.Stride < frame.Samples * sizeof(float) || frame.Stride > plane.Length * sizeof(float))
                    throw new InvalidDataException("Unexpected audio format, expected planar 48 kHz stereo");
                double left = Peak(frame.Data, frame.Samples);
                double right = Peak(IntPtr.Add(frame.Data, frame.Stride), frame.Samples);
                PeakLeft = Math.Max(PeakLeft, left);
                PeakRight = Math.Max(PeakRight, right);
                SampleRate = frame.Rate;
                Channels = frame.Channels;
                SamplesPerChannel += frame.Samples;
                double duration = frame.Samples * 1000.0 / frame.Rate;
                long gap = Sound.Record(ms, frame.Timecode, duration);
                if (left == 0 && right == 0) {
                    SilentBlocks++;
                    silenceMs += duration;
                    LongestSilenceMs = Math.Max(LongestSilenceMs, silenceMs);
                } else silenceMs = 0;
                log.WriteLine("{0:O},{1},audio,{2},{3},{4},{5},,,,{6},{7},{8},{9:F7},{10:F7},{11:F3},",
                    utc, ms, Sound.Count, gap, frame.Timecode, frame.Timestamp, SampleRate, Channels,
                    frame.Samples, left, right, AudioMinusVideoMs);
            }
        }

        static void Receive(string folder, Measurements stats, Stopwatch clock, int seconds) {
            string path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                @"NDI\NDI 6 Tools\Runtime\Processing.NDI.Lib.x64.dll");
            if (!Path.IsPathRooted(path) || path.StartsWith(@"\\") || !File.Exists(path))
                throw new FileNotFoundException("NDI 6 Tools x64 runtime missing");
            var config = new { ndi = new { groups = new { recv = Group }, multicast = new { recv = new { enable = false } } } };
            File.WriteAllText(Path.Combine(folder, "ndi-config.v1.json"), Json.Serialize(config), new UTF8Encoding(false));
            Environment.SetEnvironmentVariable("NDI_CONFIG_DIR", folder, EnvironmentVariableTarget.Process);
            var dll = LoadLibraryEx(path, IntPtr.Zero, 0x100 | 0x800);
            if (dll == IntPtr.Zero) throw new DllNotFoundException("Cannot load NDI 6 Tools x64 runtime");
            IntPtr name = IntPtr.Zero, rx = IntPtr.Zero;
            Destroy destroy = null;
            Shutdown shutdown = null;
            try {
                var close = Bind<Shutdown>(dll, "destroy");
                var create = Bind<Create>(dll, "recv_create_v3");
                destroy = Bind<Destroy>(dll, "recv_destroy");
                var capture = Bind<Capture>(dll, "recv_capture_v2");
                var freeVideo = Bind<FreeVideo>(dll, "recv_free_video_v2");
                var freeAudio = Bind<FreeAudio>(dll, "recv_free_audio_v2");
                var performance = Bind<Counters>(dll, "recv_get_performance");
                if (Bind<Init>(dll, "initialize")() == 0) throw new InvalidOperationException("NDI initialization failed");
                shutdown = close;
                name = Marshal.StringToHGlobalAnsi(Source());
                var settings = new Receiver { Name = name, Bandwidth = 100 };
                rx = create(ref settings);
                if (rx == IntPtr.Zero) throw new InvalidOperationException("Receiver unavailable");
                Console.WriteLine("Waiting for " + Source());
                string stop = Path.Combine(folder, "stop.request");
                long deadline = Math.Min(seconds * 1000, 239000);
                while (!stopping && !File.Exists(stop)) {
                    long remaining = deadline - clock.ElapsedMilliseconds;
                    if (remaining <= 0) break;
                    var v = new Video();
                    var a = new Audio();
                    int kind = capture(rx, ref v, ref a, IntPtr.Zero, (uint)Math.Min(remaining, 80));
                    if (kind == 1) {
                        try { stats.Image(v, clock.ElapsedMilliseconds, DateTime.UtcNow); }
                        finally { freeVideo(rx, ref v); }
                    } else if (kind == 2) {
                        try { stats.Block(a, clock.ElapsedMilliseconds, DateTime.UtcNow); }
                        finally { freeAudio(rx, ref a); }
                    } else if (kind == 4) throw new IOException("NDI receiver error");
                }
                performance(rx, ref stats.SdkTotal, ref stats.SdkDrops);
            } finally {
                if (rx != IntPtr.Zero) destroy(rx);
                if (name != IntPtr.Zero) Marshal.FreeHGlobal(name);
                if (shutdown != null) shutdown();
                FreeLibrary(dll);
            }
        }

        static void SelfTest(Measurements stats, string folder) {
            var pixels = new byte[1920 * 1080 * 4];
            var pcm = new float[3840];
            var image = GCHandle.Alloc(pixels, GCHandleType.Pinned);
            var sound = GCHandle.Alloc(pcm, GCHandleType.Pinned);
            try {
                for (int i = 2; i < pixels.Length; i += 4) pixels[i] = 245;
                var v = new Video { Width=1920, Height=1080, Format=0x58524742, Scan=1, Stride=7680,
                    Numerator=25, Denominator=1, Pixels=image.AddrOfPinnedObject() };
                var a = new Audio { Rate=48000, Channels=2, Samples=1920, Stride=7680, Data=sound.AddrOfPinnedObject() };
                DateTime start = DateTime.UtcNow;
                for (int i = 0; i < 30; i++) {
                    long ms = i * 40 + (i >= 12 ? 120 : 0);
                    pcm[0] = i > 1 ? -0.25f : 0;
                    pcm[3839] = i > 1 ? 0.5f : 0;
                    v.Timecode = a.Timecode = (i + 1) * 400000L;
                    stats.Image(v, ms, start.AddMilliseconds(ms));
                    stats.Block(a, ms, start.AddMilliseconds(ms));
                }
                if (stats.Snapshots != 2 || stats.Picture.ArrivalGaps != 1 || stats.Sound.MaxArrivalGapMs != 160 ||
                    stats.PeakLeft != .25 || stats.PeakRight != .5 || stats.LongestSilenceMs != 80 ||
                    stats.AudioMinusVideoMs != 0 || stats.SamplesPerChannel != 57600)
                    throw new Exception("Synthetic statistics mismatch");
                using (var jpg = new Bitmap(Directory.GetFiles(folder, "*.jpg")[0]))
                    if (jpg.Width != 1920 || jpg.Height != 1080 || jpg.GetPixel(100, 100).R < 230)
                        throw new Exception("Synthetic JPEG mismatch");
                a.Stride = 2;
                try { stats.Block(a, 1400, start); throw new Exception("Invalid audio accepted"); }
                catch (InvalidDataException) {}
                v.Pixels = IntPtr.Zero;
                try { stats.Image(v, 1400, start); throw new Exception("Invalid video accepted"); }
                catch (InvalidDataException) {}
            } finally { sound.Free(); image.Free(); }
        }

        static int Main(string[] args) {
            Thread.CurrentThread.CurrentCulture = CultureInfo.InvariantCulture;
            bool test = args.Length == 1 && args[0] == "--self-test";
            int seconds = 0;
            if (!test && (args.Length != 2 || args[0] != "--receive" ||
                !Int32.TryParse(args[1], out seconds) || seconds < 1 || seconds > 240)) {
                Console.Error.WriteLine("Usage: ndiMonitor.exe --self-test | --receive SECONDS (1..240)");
                return 2;
            }
            if (!Environment.Is64BitProcess || Marshal.SizeOf(typeof(Receiver)) != 40 ||
                Marshal.SizeOf(typeof(Video)) != 72 || Marshal.SizeOf(typeof(Audio)) != 56) return 3;
            Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e) { e.Cancel = true; stopping = true; };
            using (var watchdog = new Timer(delegate { Environment.Exit(124); }, null, 240000, Timeout.Infinite))
            try {
                var clock = Stopwatch.StartNew();
                DateTime start = DateTime.UtcNow;
                string folder = Path.Combine(AppDomain.CurrentDomain.BaseDirectory,
                    (test ? "synthetic-" : "receive-") + start.ToString(Stamp) + "-" + Process.GetCurrentProcess().Id);
                Directory.CreateDirectory(folder);
                Console.WriteLine(folder);
                using (var log = new StreamWriter(Path.Combine(folder, "metrics.csv"))) {
                    log.AutoFlush = true;
                    var stats = new Measurements(log, folder);
                    string error = null;
                    try {
                        if (test) SelfTest(stats, folder);
                        else Receive(folder, stats, clock, seconds);
                    } catch (Exception e) { error = e.Message; }
                    bool both = stats.Picture.Count != 0 && stats.Sound.Count != 0;
                    string summary = Json.Serialize(new {
                        mode = test ? "synthetic" : "receive", source = test ? null : Source(),
                        startedUtc = start.ToString("O"), endedUtc = DateTime.UtcNow.ToString("O"),
                        elapsedMs = clock.ElapsedMilliseconds, error, both, stats
                    });
                    File.WriteAllText(Path.Combine(folder, "summary.json"), summary);
                    Console.WriteLine(summary);
                    return error != null ? 3 : both ? 0 : 4;
                }
            } catch (Exception e) { Console.Error.WriteLine(e.Message); return 3; }
        }
    }
}
