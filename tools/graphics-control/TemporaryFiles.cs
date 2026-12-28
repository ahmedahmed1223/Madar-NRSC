using System;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;

namespace MadarGraphics
{
    internal sealed class TemporaryFiles : IDisposable
    {
        private readonly Timer timer;
        private int busy;
        private const string ProfileName = @"\A[.]madar-(device|folder|layout|operator)-[0-9a-f]{32}[.]tmp\z";
        internal const string StageName = @"\A[.]madar-(playlist|stage)-[0-9a-f]{32}[.]tmp\z";
        private const string RecordingName = @"\A[0-9]{8}-[0-9]{6}-[0-9a-f]{10}\z";
        private const string FrameName = @"\A[0-9]{7}[.]png[.]part\z";

        internal TemporaryFiles(string profile)
        {
            timer=new Timer(delegate {
                if (Interlocked.Exchange(ref busy,1)!=0) return;
                try { Sweep(profile,DateTime.UtcNow); }
                finally { Interlocked.Exchange(ref busy,0); }
            },null,0,3600000);
        }
        public void Dispose() { timer.Dispose(); }
        internal static string NewName(string root,string purpose)
        {
            return Path.Combine(root,".madar-"+purpose+"-"+Guid.NewGuid().ToString("N")+".tmp");
        }
        private static int Clear(string folder,string mask,string owned,DateTime cutoff)
        {
            int cleared=0;
            try
            {
                folder=LocalLibrary.Folder(folder,false);
                foreach (string file in Directory.EnumerateFiles(folder,mask,SearchOption.TopDirectoryOnly))
                {
                    if (!Regex.IsMatch(Path.GetFileName(file),owned)) continue;
                    try
                    {
                        FileInfo info=new FileInfo(file);
                        if (!info.Exists || info.LastWriteTimeUtc>=cutoff ||
                            (info.Attributes & (FileAttributes.ReadOnly|FileAttributes.ReparsePoint))!=0) continue;
                        // An open writer denies this exclusive handle. Delete only
                        // the opened file, without a second lookup after closing.
                        using (new FileStream(file,FileMode.Open,FileAccess.ReadWrite,FileShare.None,4096,FileOptions.DeleteOnClose)) {}
                        cleared++;
                    }
                    catch (IOException) {}
                    catch (UnauthorizedAccessException) {}
                }
            }
            catch (Exception) { /* A removed volume is never replaced by a fallback directory. */ }
            return cleared;
        }
        internal static int Sweep(string profile,DateTime now)
        {
            int cleared=0;
            DateTime cutoff=now.AddDays(-1);
            try
            {
                string root=LocalLibrary.Folder(Path.GetDirectoryName(profile),false);
                cleared+=Clear(root,"*.tmp",ProfileName,cutoff);
                cleared+=Clear(Path.Combine(root,"CueRows"),"*.tmp",@"\A[.]madar-rows-[0-9a-f]{32}[.]tmp\z",cutoff);
                string local=Path.Combine(root,"Rundowns");
                cleared+=Clear(local,"*.tmp",StageName,cutoff);
                if (File.Exists(Path.Combine(root,"library-folder.txt")))
                {
                    try {
                        string custom=LocalLibrary.ReadFolder(profile);
                        if (!String.Equals(custom,local,StringComparison.OrdinalIgnoreCase))
                            cleared+=Clear(custom,"*.tmp",StageName,cutoff);
                    } catch (Exception) {}
                }
                string records=LocalLibrary.Folder(Path.Combine(root,"Recordings"),false);
                foreach (string folder in Directory.EnumerateDirectories(records))
                {
                    if (!Regex.IsMatch(Path.GetFileName(folder),RecordingName)) continue;
                    var marker=new FileInfo(Path.Combine(LocalLibrary.Folder(folder,false),"frames.csv"));
                    if (marker.Exists && (marker.Attributes & FileAttributes.ReparsePoint)==0 && marker.LastWriteTimeUtc<cutoff)
                        cleared+=Clear(folder,"*.part",FrameName,cutoff);
                }
            }
            catch (Exception) { /* Profile, library or recording directory not available. */ }
            return cleared;
        }
    }
}
