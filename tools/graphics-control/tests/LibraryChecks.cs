using System;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace MadarGraphics
{
    internal static class LibraryChecks
    {
        private static void Require(bool ok, string message) { if (!ok) throw new Exception(message); }
        private static void Reject(Action action)
        {
            try { action(); }
            catch (IOException) { return; }
            catch (InvalidDataException) { return; }
            catch (InvalidOperationException) { return; }
            throw new Exception("A forbidden library operation was accepted.");
        }

#if LIBRARY_ONLY
        [STAThread] static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Run(args[0]);
        }
#endif
        private static void VerifyCleanup(string root,string device,string library,string saved)
        {
            DateTime now=DateTime.UtcNow;
            Func<string,string> aged = path => {
                File.WriteAllText(path,"fixture");
                File.SetLastWriteTimeUtc(path,now.AddDays(-2));
                return path;
            };
            string old=aged(TemporaryFiles.NewName(root,"device"));
            string locked=aged(TemporaryFiles.NewName(root,"folder"));
            string abandoned=aged(TemporaryFiles.NewName(library,"stage"));
            string unknown=aged(Path.Combine(root,Guid.NewGuid().ToString("N")+".tmp"));
            string recent=TemporaryFiles.NewName(library,"playlist");
            File.WriteAllText(recent,"fresh");
            string session=Directory.CreateDirectory(Path.Combine(root,"Recordings","20260322-132105-abcdef6543")).FullName;
            string frame=aged(Path.Combine(session,"0000042.png"));
            string pending=aged(frame+".part");
            aged(Path.Combine(session,"frames.csv"));
            using (new FileStream(locked,FileMode.Open,FileAccess.ReadWrite,FileShare.None))
                Require(TemporaryFiles.Sweep(device,now)==3,"Expected three abandoned stages.");
            Require(!File.Exists(old) && !File.Exists(abandoned) && !File.Exists(pending) &&
                File.Exists(saved) && File.Exists(frame) && File.Exists(locked) && File.Exists(unknown) && File.Exists(recent),
                "Cleanup removed a protected file or left an abandoned stage.");
            File.Delete(recent);
            File.Delete(locked);
            File.Delete(unknown);
            Console.WriteLine("PASS temporary-file cleanup: owned names, locked and fresh files, library and recorded frames preserved");
        }
        internal static void Run(string sample)
        {
            string parent = Path.GetFullPath(Path.GetTempPath());
            string root = Path.Combine(parent, "ml-" + Path.GetRandomFileName());
            Require(!Directory.Exists(root), "Unexpected test profile collision.");
            Directory.CreateDirectory(root);
            try
            {
                string device = Path.Combine(root,"isolated.device");
                Require(LocalLibrary.ReadFolder(null) == null && LocalLibrary.DefaultFolder(null) == null, "Null test profile must not touch the library.");
                string original = LocalLibrary.ReadFolder(device);
                Require(original == Path.Combine(root,"Rundowns") && Directory.Exists(original), "Default library not created in test profile.");
                string folder = Directory.CreateDirectory(Path.Combine(root,"مكتبتي")).FullName;
                LocalLibrary.Remember(device,folder);
                Require(LocalLibrary.ReadFolder(device) == folder && !File.Exists(device), "Changed device settings while storing library path.");
                Reject(() => LocalLibrary.Remember(device,@"\\server\share\news"));
                Reject(() => LocalLibrary.Remember(device,"relative"));
                Reject(() => LocalLibrary.Remember(device,folder + ":metadata"));
                var source = Show.Parse(File.ReadAllText(sample,Encoding.UTF8));
                string snapshot = source.Snapshot;
                source.Title = "القدس: نشرة / المساء؟ * <اختبار> \"أ\" \u202E " + new String('ع',300);
                DateTime local = new DateTime(2026,6,15,10,11,12);
                Func<bool> allow = () => true;
                string first = LocalLibrary.Save(folder,source,local,null,allow);
                VerifyCleanup(root,device,folder,first);
                string bytes = File.ReadAllText(first,Encoding.UTF8);
                string second = LocalLibrary.Save(folder,source,local,null,allow);
                string name = Path.GetFileName(first);
                Require(first != second && File.ReadAllText(first,Encoding.UTF8) == bytes &&
                    Path.GetFileName(second).EndsWith(" (2).madar.json"), "Repeated save replaced the existing file.");
                Require(name.StartsWith("2026-06-15_10-11-12 - القدس") && name.IndexOfAny(Path.GetInvalidFileNameChars()) < 0 &&
                    name.IndexOf('\u202E') < 0 && first.Length < 260, "Unsafe generated name.");
                var standalone = LocalLibrary.Open(folder,name);
                Require(standalone.FromFile && standalone.Title == source.Title && standalone.Snapshot != snapshot &&
                    standalone.BulletinId != source.BulletinId && !bytes.Contains(snapshot) && !bytes.Contains("packagePath") &&
                    !bytes.Contains("packageSha256") && !bytes.Contains("/api/"), "A remote identity survived serialization.");
                Require(standalone.Stories.Count == 1 && standalone.Stories[0].Cues.Count == 2 &&
                    standalone.Stories[0].Cues[0].Values["guest"] == "مريم" &&
                    standalone.Stories[0].Cues[1].Start == 3000 && standalone.Stories[0].Cues[1].Layer == 3,
                    "Lost the ordered cues, field values or timing.");
                string custom = LocalLibrary.Save(folder,standalone,local,"بروفة العمل.madar.json",allow);
                Require(Path.GetFileName(custom) == "بروفة العمل.madar.json", "Incorrect custom filename.");
                string before = File.ReadAllText(custom);
                Reject(() => LocalLibrary.Save(folder,source,local,"بروفة العمل",allow));
                Require(File.ReadAllText(custom) == before, "Save as must not overwrite.");
                foreach (var blocked in new[] { " ", "..", "NUL", "con.json", "AUX", "COM1", @"..\other", "dir/file", "bad:name", "a\u202Eb" })
                    Reject(() => LocalLibrary.Save(folder,source,local,blocked,allow));
                Reject(() => LocalLibrary.Open(folder,@"..\other.madar.json"));
                Reject(() => LocalLibrary.Save(folder,source,local,null,() => false));
                int checks = 0;
                Reject(() => LocalLibrary.Save(folder,source,local,null,() => ++checks == 1));
                Require(Directory.GetFiles(folder).Length == 3, "Blocked save left temporary or extra files.");
                File.SetLastWriteTimeUtc(custom,DateTime.UtcNow.AddMinutes(2));
                File.WriteAllText(Path.Combine(folder,"other.json"),"{}");
                Require(LocalLibrary.ListFiles(folder).Count == 3 && LocalLibrary.ListFiles(folder)[0].FullName == custom, "Library filter/order failed.");
                File.WriteAllText(Path.Combine(folder,"bad.madar.json"),"{}");
                bool refused = false;
                try { LocalLibrary.Open(folder,"bad.madar.json"); } catch { refused = true; }
                Require(refused,"Opened an invalid package.");
                LocalLibrary.Remember(device,original);
                Require(LocalLibrary.ReadFolder(device) == original && File.Exists(custom), "Reset must not move or delete files.");
                using (var window = new ControlWindow(device))
                {
                    window.ShowInTaskbar = false;
                    window.Opacity = 0;
                    window.Show();
                    window.LoadShow(standalone);
                    Application.DoEvents();
                    window.CheckLibraryPanel();
                }
                Console.WriteLine("PASS local library: isolated profile, collision-safe saves, refusal, standalone read and offline dialog.");
            }
            finally
            {
                var info = new DirectoryInfo(root);
                if (info.Exists && info.Parent.FullName == new DirectoryInfo(parent).FullName.TrimEnd(Path.DirectorySeparatorChar) &&
                    info.Name.StartsWith("ml-", StringComparison.Ordinal) && (info.Attributes & FileAttributes.ReparsePoint) == 0)
                    info.Delete(true);
            }
        }
    }

    public sealed partial class ControlWindow
    {
        internal void CheckLibraryPanel()
        {
            ExerciseDialog(LibraryPanel,delegate(OperatorDialog panel) {
                panel.Opacity = 0;
                var save = (Button)FindControl(panel,c => c is Button && c.Text == "حفظ نسخة مؤرّخة");
                var list = (ListBox)FindControl(panel,c => c.AccessibleName == "ملفات النشرات");
                var filter = (TextBox)FindControl(panel,c => c.AccessibleName == "بحث في ملفات النشرات");
                var load = (Button)FindControl(panel,c => c is Button && c.Text == "فتح المحدد بلا اتصال");
                SafetyChecks.Assert(save.Enabled && !load.Enabled,"Incorrect initial library actions.");
                save.PerformClick();
                SafetyChecks.Assert(list.Items.Count == 1 && load.Enabled,"Saved file missing from the library.");
                filter.Text = "does-not-match";
                SafetyChecks.Assert(list.Items.Count == 0 && !load.Enabled,"A filtered-out row remained available.");
                filter.Text = "القدس";
                SafetyChecks.Assert(list.Items.Count == 1,"Arabic file search failed.");
                var prior = loaded;
                load.PerformClick();
                SafetyChecks.Assert(loaded != prior && loaded.FromFile && Selected != null && RunningCount == 0 && !physical,
                    "Opening a local file should replace the preview without activating any output.");
            });
        }
    }
}
