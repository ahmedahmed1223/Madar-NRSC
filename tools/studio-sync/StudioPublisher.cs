using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace MadarStudioSync
{
    // Standalone, single-owner clock. SMB might block for minutes on a failed
    // share: all IO, including ownership, stays outside the Playout process.
    internal static class StudioPublisher
    {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool MoveFileEx(string existing, string replacement, int flags);

        // A monitoring client (or an indexer) can briefly hold the destination
        // without FILE_SHARE_DELETE. Keep the previous complete tick readable.
        static bool Publish(string temp, string file)
        {
            for (int attempt = 0; ; ++attempt)
            {
                if (MoveFileEx(temp, file, 1)) return true;
                int error = Marshal.GetLastWin32Error();
                if (attempt >= 12 || (error != 5 && error != 32 && error != 33)) return false;
                Thread.Sleep(25);
            }
        }

        static int Main(string[] args)
        {
            try
            {
                Console.InputEncoding = new UTF8Encoding(false, true);
                Console.OutputEncoding = new UTF8Encoding(false);
                if (args.Length != 1) return 2;
                string directory;
                if (args[0] == "--local")
                {
                    directory = StudioFollower.LocalDirectory;
                    Directory.CreateDirectory(directory);
                }
                else if (args[0] == "--network")
                {
                    directory = Console.ReadLine();
                    if (String.IsNullOrWhiteSpace(directory) || !Path.IsPathRooted(directory) ||
                        directory.StartsWith(@"\\?\") || directory.StartsWith(@"\\.\") || !Directory.Exists(directory)) return 2;
                }
                else return 2;
                string file = Path.Combine(directory, StudioFrame.FileName);
                FileStream lease;
                try { lease = new FileStream(file + ".lock", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
                catch (IOException e)
                {
                    int win32 = e.HResult & 65535;
                    if (win32 == 32 || win32 == 33) { Console.WriteLine("busy"); return 3; }
                    throw;
                }
                using (lease)
                {
                    Console.WriteLine("ready");
                    var serializer = new JavaScriptSerializer();
                    string session = Guid.NewGuid().ToString("N");
                    long beat = 0;
                    string line;
                    while ((line = Console.ReadLine()) != null)
                    {
                        var clock = StudioFrame.Parse(line);
                        if (clock == null) return 4;
                        clock.Session = session;
                        clock.Beat = ++beat;
                        // Recheck the lease even when the server reconnects after a link failure.
                        // Never overwrite bytes if a lock file already exists.
                        lease.Flush(true);
                        string temp = file + "." + session + ".tmp";
                        using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        using (var writer = new StreamWriter(stream, new UTF8Encoding(false)))
                            writer.Write(serializer.Serialize(clock));
                        if (!Publish(temp, file))
                        {
                            File.Delete(temp);
                            return 5;
                        }
                        Console.WriteLine("ok");
                    }
                }
                return 0;
            }
            catch (Exception) { return 1; }
        }
    }
}
