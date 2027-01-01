using System;
using System.IO;
using System.Linq;
using System.Windows.Forms;

namespace MadarStudioSetup
{
    internal static class Checks
    {
        private static void Assert(bool ok, string why)
        {
            if (!ok) throw new Exception(why);
        }
        private static void Reject(Action action)
        {
            try { action(); } catch (InstallFailure) { return; }
            throw new Exception("Expected rejection");
        }
        [STAThread]
        private static int Main(string[] args)
        {
            if (args.Length == 1 && args[0] == "--idle")
            {
                Console.ReadLine();
                return 0;
            }
            string temp = Path.Combine(Path.GetDirectoryName(typeof(Checks).Assembly.Location), "run-" + Guid.NewGuid().ToString("N"));
            try
            {
                if (args.Length == 1 && args[0] == "--verify-embedded")
                {
                    foreach (var baseline in Package.All)
                    {
                        var item = PackageCatalog.Default.Latest(baseline);
                        Console.WriteLine("Verified " + item.App + " " + item.ClientVersion + " / " + item.ServerBaseline);
                    }
                    return 0;
                }
                Application.EnableVisualStyles();
                using (var setup = new Setup { Opacity = 0, ShowInTaskbar = false })
                {
                    foreach (bool en in new[] { false, true })
                    {
                        setup.ChangeLanguage(en);
                        setup.PerformLayout();
                        Assert(setup.RightToLeftLayout != en && !setup.Visible, "unexpected setup direction or visibility");
                        var grid = setup.Controls[0].Controls[0];
                        Assert(grid.Controls.OfType<CheckBox>().Count() == 4, "app selection");
                        Assert(grid.Controls.OfType<ComboBox>().Any(c => c.Items.Count == 5), "missing management actions");
                        Assert(grid.Controls.OfType<TextBox>().Any(t => t.Text.Contains("Madar Studio")), "custom path");
                        Assert(grid.Controls.OfType<Button>().Any(b => b.Name == "CheckUpdates"), "no opt-in update check");
                        Assert(!grid.Controls.OfType<CheckBox>().Last().Checked, "network must be opt-in");
                        var actions = grid.Controls[grid.Controls.Count-1];
                        Assert(actions.Controls[0].Text == (en ? "Install selected" : "تثبيت المحدد"), "button translation");
                        foreach (var choice in grid.Controls.OfType<CheckBox>()) choice.Checked = false;
                        Assert(!actions.Controls[0].Enabled, "empty selection");
                        foreach (var choice in grid.Controls.OfType<CheckBox>().Take(3)) choice.Checked = true;
                        Assert(actions.Controls[0].Enabled, "disabled install action");
                    }
                }
                Console.WriteLine("PASS hidden Arabic and English setup");
                CatalogChecks.Run(temp);
                if (args.Length == 1 && args[0] == "--catalog-only") return 0;
                string offline = Path.Combine(temp, "Offline");
                Directory.CreateDirectory(offline);
                var install = new Install(offline, Path.Combine(temp, "Local"), Path.Combine(temp, "Menu"), false);
                foreach (string bad in new[] { "../out", @"x\..\out", "/absolute", @"\\share", "C:/bad", "x:ads", "AUX.txt", "trailing." })
                    Reject(() => Install.EntryPath(temp, bad));
                Assert(Install.ReleaseHost(new Uri(Package.Release)) &&
                    !Install.ReleaseHost(new Uri("https://github.com.example.org/")) &&
                    !Install.ReleaseHost(new Uri("http://github.com/")), "host policy");
                var prompt = Package.All[2];
                string local = Path.Combine(offline, prompt.Archive);
                Reject(() => install.Run(prompt));
                var tampered = File.ReadAllBytes(args[2]);
                tampered[500] ^= 1;
                File.WriteAllBytes(local, tampered);
                Reject(() => install.Run(prompt));
                Assert(!Directory.GetFileSystemEntries(install.Root).Any(), "tampered zip wrote files");
                File.Delete(local);
                for (int i=0; i<3; i++)
                    File.Copy(args[i], Path.Combine(offline, Package.All[i].Archive));
                install.Progress = n => { if (n >= 50) install.Cancel = true; };
                try { install.Run(prompt); throw new Exception("did not cancel"); }
                catch (OperationCanceledException) { }
                Assert(!Directory.GetFileSystemEntries(install.Root).Any(), "cancelled install left files");
                install.Cancel = false;
                install.Progress = delegate {};
                foreach (var package in Package.All)
                {
                    install.Run(package);
                    foreach (string program in package.Programs)
                    {
                        string root = Path.Combine(install.Root, package.App);
                        Assert(File.Exists(Path.Combine(root, program)) && Links.Check(install.Menu, root, program), program);
                        if (program == "MadarGraphics.exe" || program == "MadarPrompter.exe")
                            Assert(System.Diagnostics.FileVersionInfo.GetVersionInfo(Path.Combine(root, program)).ProductVersion == Package.Version,
                                "wrong desktop version " + program);
                        if (program == "MadarPlayout.exe")
                            Assert(File.Exists(Path.Combine(root, "tools", "MadarStudioSync.exe")), "studio clock missing");
                    }
                    Console.WriteLine("PASS verified offline ZIP + local shortcut " + package.App);
                }
                Assert(Directory.GetFiles(install.Menu, "*.lnk").Length == 4, "shortcut count");
                string shortcut = Path.Combine(install.Menu, Links.Name(prompt.Programs[0]));
                File.Delete(shortcut);
                install.Run(prompt);
                Assert(File.Exists(shortcut), "missing shortcut not restored");
                string other = Path.Combine(install.Menu, Links.Name(Package.All[0].Programs[0]));
                File.Delete(shortcut);
                File.Copy(other, shortcut);
                Reject(() => install.Run(prompt));
                Assert(File.ReadAllBytes(other).SequenceEqual(File.ReadAllBytes(shortcut)), "existing shortcut overwritten");
                File.Delete(shortcut);
                string app = Path.Combine(install.Root, prompt.App, prompt.Programs[0]);
                File.WriteAllText(app, "preserve");
                Reject(() => install.Run(prompt));
                Assert(File.ReadAllText(app) == "preserve", "overwritten existing executable");
                Console.WriteLine("PASS path, hosts, missing ZIP, wrong SHA, cancellation, repeat install, preservation");

                string custom = Path.Combine(temp, "ملفات التدريب المحلية");
                foreach (string bad in new[] { @"\\server\share", @"C:\", @"C:\temp\..\aaa", @"D:\AUX.txt", @"relative", @"C:\no. ", @"D:\a:file" })
                    Reject(() => Install.Location(bad));
                var managed = new Install(offline, custom, Path.Combine(temp, "Start"), false, true);
                managed.Run(prompt);
                string folder = Path.Combine(custom, prompt.App);
                string exe = Path.Combine(folder, prompt.Programs[0]);
                string playlist = Path.Combine(folder, "قائمة التدريب.json");
                File.WriteAllText(playlist, "synthetic");
                Assert(managed.Installed(prompt) == Package.Version, "missing version");
                // Use our own inert test binary, never a newsroom app or a real tray icon.
                string helper = Path.Combine(temp, prompt.Programs[0]);
                File.Copy(typeof(Checks).Assembly.Location, helper);
                using (var idle = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(helper, "--idle")
                    { CreateNoWindow = true, UseShellExecute = false, RedirectStandardInput = true }))
                {
                    try
                    {
                        Assert(managed.Active(helper) && !managed.Active(exe), "process path isolation");
                        managed.Manage(prompt, Operation.Repair);
                    }
                    finally { idle.StandardInput.Close(); Assert(idle.WaitForExit(5000), "idle fixture exit"); }
                }
                managed.Active = p => p == exe;
                foreach (var action in new[] { Operation.Update, Operation.Repair, Operation.Remove, Operation.Rollback })
                    Reject(() => managed.Manage(prompt, action));
                Assert(File.Exists(exe), "running app touched");
                managed.Active = p => p == Path.Combine(temp, "another", prompt.Programs[0]);
                Reject(() => managed.Manage(prompt, Operation.Update));
                string receipt = Path.Combine(folder, ".madar-package");
                var old = File.ReadAllLines(receipt);
                old[0] = "10.6.0";
                File.WriteAllLines(receipt, old);
                Reject(() => managed.Manage(prompt, Operation.Update));
                old[0] = Package.Version;
                File.WriteAllLines(receipt, old);
                Assert(managed.Installed(prompt) == Package.Version && File.ReadAllText(playlist) == "synthetic", "untrusted receipt");
                File.Delete(exe);
                managed.Register = (p, installed) => { if (installed) throw Install.Conflict(); };
                Reject(() => managed.Manage(prompt, Operation.Repair));
                Assert(!File.Exists(exe) && File.ReadAllText(playlist) == "synthetic", "failed swap rollback");
                managed.Register = delegate {};
                managed.Manage(prompt, Operation.Repair);
                Assert(File.Exists(exe) && File.ReadAllText(playlist) == "synthetic", "repair lost playlist");
                managed.Manage(prompt, Operation.Remove);
                Assert(!Directory.Exists(folder) && !File.Exists(Path.Combine(managed.Menu, Links.Name(prompt.Programs[0]))), "removal");
                managed.Manage(prompt, Operation.Rollback);
                Assert(File.Exists(exe) && File.ReadAllText(playlist) == "synthetic", "restore after removal");
                Assert(Links.Check(managed.Menu, folder, prompt.Programs[0]), "restore shortcut");
                File.WriteAllText(Path.Combine(folder, ".madar-package"), "unknown");
                Reject(() => managed.Manage(prompt, Operation.Remove));
                Assert(File.Exists(exe), "unmanaged directory moved");
                Console.WriteLine("PASS custom Arabic path, running guard, repair, rollback, removal and playlist preservation");
                var manifest = new {
                    schema = 1, platform = "windows-x64", repository = "ahmedahmed1223/Madar-NRSC",
                    packages = Package.All.Select(p => new {
                        app = p.App, version = Package.Version, serverBaseline = Package.Version,
                        release = "v" + Package.Version, url = Package.Release + p.Archive,
                        sha256 = p.Digest, size = p.Bytes, programs = p.Programs
                    }).ToArray()
                };
                string output = Path.Combine(Path.GetDirectoryName(temp), "..", "studio-packages.json");
                File.WriteAllText(output, new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(manifest));
                return 0;
            }
            catch (Exception error) { Console.Error.WriteLine(error); return 1; }
            finally { if (Directory.Exists(temp)) Directory.Delete(temp, true); }
        }
    }
}
