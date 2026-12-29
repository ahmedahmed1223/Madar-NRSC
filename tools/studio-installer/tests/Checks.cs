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
            string temp = Path.Combine(Path.GetDirectoryName(typeof(Checks).Assembly.Location), "run-" + Guid.NewGuid().ToString("N"));
            try
            {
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
                        var actions = grid.Controls[grid.Controls.Count-1];
                        Assert(actions.Controls[0].Text == (en ? "Install selected" : "تثبيت المحدد"), "button translation");
                        foreach (var choice in grid.Controls.OfType<CheckBox>()) choice.Checked = false;
                        Assert(!actions.Controls[0].Enabled, "empty selection");
                        foreach (var choice in grid.Controls.OfType<CheckBox>()) choice.Checked = true;
                        Assert(actions.Controls[0].Enabled, "disabled install action");
                    }
                }
                Console.WriteLine("PASS hidden Arabic and English setup");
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
                return 0;
            }
            catch (Exception error) { Console.Error.WriteLine(error); return 1; }
            finally { if (Directory.Exists(temp)) Directory.Delete(temp, true); }
        }
    }
}
