using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace MadarStudioSync
{
    // A broadcast clock contains identifiers only. No text, paths or operator commands.
    internal sealed class StudioFrame
    {
        public string Session { get; set; }
        public string ShowId { get; set; }
        public string StoryId { get; set; }
        public string State { get; set; }
        public string NextId { get; set; }
        public long Sequence { get; set; }
        public long Take { get; set; }
        public long Beat { get; set; }
        public double Position { get; set; }

        internal const string FileName = "MadarStudio.clock.json";
        internal const int MaxBytes = 4096;
        private static bool Identifier(string id) { return id != null && Regex.IsMatch(id, @"\A[a-zA-Z0-9_.:-]{1,128}\z"); }
        internal bool Valid()
        {
            bool linked = State == "playing" || State == "paused" || State == "held";
            return Session != null && Regex.IsMatch(Session, @"\A[a-f0-9]{32}\z") &&
                Sequence > 0 && Take >= 0 && Beat > 0 && Position >= 0 && Position <= 86400 &&
                (NextId == "" || Identifier(NextId)) &&
                (linked ? Take > 0 && Identifier(ShowId) && Identifier(StoryId) :
                    State == "idle" && StoryId == "" && (ShowId == "" || Identifier(ShowId)));
        }

        internal static StudioFrame Parse(string data)
        {
            if (String.IsNullOrEmpty(data) || data.Length > MaxBytes) return null;
            var item = new JavaScriptSerializer { MaxJsonLength = MaxBytes, RecursionLimit = 3 }.Deserialize<StudioFrame>(data);
            return item != null && item.Valid() ? item : null;
        }
    }

    // Require a progressing heartbeat. A stale file cannot start a session, even
    // when the studio PCs disagree about wall-clock time. No network IO on UI.
    internal sealed class StudioFollower : IDisposable
    {
        internal static string LocalDirectory
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MadarStudioSync"); }
        }

        readonly object gate = new object();
        readonly Stopwatch clock = Stopwatch.StartNew();
        readonly Timer timer;
        string path;
        StudioFrame last, current;
        long received;
        int generation, reading;
        bool disposed;

        internal StudioFollower() { timer = new Timer(Poll, null, Timeout.Infinite, Timeout.Infinite); }

        internal void Configure(string directory)
        {
            lock (gate)
            {
                if (disposed) return;
                generation++;
                last = current = null;
                path = String.IsNullOrWhiteSpace(directory) ? null : Path.Combine(directory, StudioFrame.FileName);
                timer.Change(path == null ? Timeout.Infinite : 0, 100);
            }
        }

        internal StudioFrame Latest
        {
            get
            {
                lock (gate)
                {
                    if (clock.ElapsedMilliseconds - received > 1600) current = last = null;
                    return current;
                }
            }
        }

        static StudioFrame Read(string file)
        {
            using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                if (stream.Length < 2 || stream.Length > StudioFrame.MaxBytes) return null;
                var bytes = new byte[(int)stream.Length];
                for (int at = 0; at < bytes.Length; )
                {
                    int count = stream.Read(bytes, at, bytes.Length - at);
                    if (count <= 0) return null;
                    at += count;
                }
                return StudioFrame.Parse(new UTF8Encoding(false, true).GetString(bytes));
            }
        }

        void Poll(object ignored)
        {
            if (Interlocked.Exchange(ref reading, 1) != 0) return;
            try
            {
                int version;
                string file;
                lock (gate) { version = generation; file = path; }
                if (file == null) return;
                StudioFrame next;
                long started = clock.ElapsedMilliseconds;
                try { next = Read(file); }
                catch (Exception) { next = null; }
                lock (gate)
                {
                    if (version != generation || disposed) return;
                    long now = clock.ElapsedMilliseconds;
                    if (next == null || now - started > 1000) { last = current = null; return; }
                    if (last == null || next.Session != last.Session || now - received > 1600)
                    {
                        last = next;
                        current = null;
                        received = now;
                        return;
                    }
                    if (next.Beat <= last.Beat || next.Sequence < last.Sequence || next.Take < last.Take) return;
                    if (next.Take == last.Take && last.State != "idle" && next.State != "idle" &&
                        (last.StoryId != next.StoryId || last.ShowId != next.ShowId)) return;
                    received = now;
                    last = current = next;
                }
            }
            finally { Interlocked.Exchange(ref reading, 0); }
        }

        public void Dispose()
        {
            lock (gate) { disposed = true; path = null; last = current = null; timer.Dispose(); }
        }
    }
}
