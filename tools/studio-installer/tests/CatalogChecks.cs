using System;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Text;
using System.Web.Script.Serialization;

namespace MadarStudioSetup
{
    internal static class CatalogChecks
    {
        private static void Assert(bool ok, string message)
        {
            if (!ok) throw new Exception(message);
        }

        private static void Reject(Action action)
        {
            try { action(); } catch (InstallFailure) { return; }
            throw new Exception("Untrusted catalog or operation accepted");
        }

        private static object Bundle(string root, string version)
        {
            var template = Package.All[2];
            string folder = Directory.CreateDirectory(Path.Combine(root, version)).FullName;
            string archive = Path.Combine(folder, template.Archive);
            using (var file = File.Create(archive))
            using (var zip = new ZipArchive(file, ZipArchiveMode.Create))
            using (var text = new StreamWriter(zip.CreateEntry(template.Programs[0]).Open()))
                text.Write("inert test data " + version);
            using (var file = File.OpenRead(archive))
                return new { app = template.App, version, release = "v" + version, serverBaseline = "10.11.0",
                    url = Package.Address(version, template.Archive), sha256 = Install.Digest(file),
                    size = file.Length, programs = template.Programs };
        }

        private static PackageCatalog Read(string json, string server = "10.11.0")
        {
            var bytes = Encoding.UTF8.GetBytes(json);
            using (var input = new MemoryStream(bytes))
                return PackageCatalog.Read(bytes, Install.Digest(input), server);
        }

        internal static void Run(string temp)
        {
            const string first = "10.8.0", second = "10.9.0";
            string source = Path.Combine(temp, "Synthetic");
            var a = Bundle(source, first);
            var b = Bundle(source, second);
            var json = new JavaScriptSerializer().Serialize(new { schema = 1, platform = "windows-x64",
                repository = "ahmedahmed1223/Madar-NRSC", packages = new[] { b, a } });
            Reject(() => PackageCatalog.Read(Encoding.UTF8.GetBytes(json), new string('0', 64), "10.11.0"));
            Reject(() => Read(json.Replace("github.com", "example.org")));
            Reject(() => Read(json.Replace("MadarPrompter.exe", "Other.exe")));
            Reject(() => Read(json.Replace(second, first)));
            Reject(() => Read(json.Replace("windows-x64", "arm64")));
            Reject(() => Read(json, "10.12.0"));
            var catalog = Read(json);
            var basis = Package.All[2];
            var current = catalog.Find(basis.App, first);
            var latest = catalog.Latest(basis);
            Assert(latest.ClientVersion == second && catalog.Latest(Package.All[0]) == Package.All[0], "wrong fallback");
            string root = Path.Combine(temp, "تحديث محلي");
            Assert(Install.Location("\"" + root + "\\\"") == root && Install.Location(root + "\\") == root,
                "Explorer path with quotes or trailing separator rejected");
            Reject(() => Install.Location("\"C:\\\""));
            Reject(() => Install.Location(root + "\\..\\"));
            Reject(() => Install.Location("\"" + root + "\" --remove"));
            var manager = new Install(source, root, Path.Combine(temp, "CatalogStart"), false, true) { Catalog = catalog };
            int probes = 0;
            manager.Transfer = (p, output) => { probes++; throw new WebException(); };
            Assert(!manager.Available(latest) && probes == 0, "implicit network check");
            manager.Run(current);
            string folder = Path.Combine(root, basis.App);
            string exe = Path.Combine(folder, basis.Programs[0]);
            string playlist = Path.Combine(folder, "قائمتي.json");
            File.WriteAllText(playlist, "playlist");
            Assert(manager.Installed(basis) == first, "wrong first version");
            var values = manager.RegistrationValues(current);
            Assert(values["DisplayName"] == "Madar Prompter" && values["DisplayVersion"] == first &&
                values["InstallLocation"] == folder && values["DisplayIcon"] == exe, "incorrect registration details");
            string[] command = values["UninstallString"].Split('"');
            Assert(command.Length == 3 && command[0] == "" && command[2] == " --remove Prompter" &&
                Path.GetDirectoryName(command[1]) == root && File.Exists(command[1]), "wrong uninstall command");
            Console.WriteLine("PASS isolated Apps & Features metadata and quoted target");
            // Simulate termination after moving the original, before promoting the stage.
            string pending = folder + ".switching";
            Directory.Move(folder, pending);
            manager.Active = path => path == Path.Combine(pending, basis.Programs[0]);
            Reject(() => manager.Manage(latest, Operation.Repair));
            Assert(Directory.Exists(pending) && !Directory.Exists(folder), "touched running backup");
            manager.Active = path => false;
            Reject(() => manager.Manage(latest, Operation.Remove));
            Assert(Directory.Exists(pending) && !Directory.Exists(folder), "remove silently repaired an interrupted switch");
            Reject(() => manager.Manage(latest, Operation.Repair));
            Assert(File.Exists(playlist) && manager.Installed(basis) == first, "interruption lost original install");
            Assert(!Directory.Exists(pending), "pending switch not consumed");
            var online = new Install(source, root, Path.Combine(temp, "CatalogStart"), true, true) { Catalog = catalog };
            online.Transfer = (p, output) => { probes++; throw new WebException(); };
            Directory.Move(Path.Combine(source, second), Path.Combine(source, "absent"));
            Assert(!online.UpdateAvailable(latest, true) && probes == 1 && online.Installed(basis) == first, "unavailable update changed install");
            Directory.Move(Path.Combine(source, "absent"), Path.Combine(source, second));
            online.Transfer = (p, output) => { probes++; };
            Assert(online.UpdateAvailable(latest, false) && probes == 2 && online.Installed(basis) == first, "check applied update");
            manager.Active = path => path == exe;
            Reject(() => manager.Manage(latest, Operation.Update));
            manager.Active = path => false;
            int checks = 0;
            manager.Active = path => path == exe && ++checks == 2;
            Reject(() => manager.Manage(latest, Operation.Update));
            Assert(manager.Installed(basis) == first && checks == 2, "late start bypassed the idle guard");
            manager.Active = path => false;
            manager.Register = (package, installed) => { throw Install.Conflict(); };
            Reject(() => manager.Manage(latest, Operation.Update));
            Assert(manager.Installed(basis) == first && File.ReadAllText(playlist) == "playlist", "registration failure did not roll back");
            manager.Register = delegate {};
            online.Active = path => path == exe;
            Reject(() => online.UpdateAvailable(latest, true));
            online.Active = path => false;
            online.Transfer = (p, output) => { probes++; throw new WebException(); };
            Assert(online.UpdateAvailable(latest, true) && probes == 2, "offline approved update blocked while downloads allowed");
            Assert(!online.UpdateAvailable(latest, true) && probes == 2, "unnecessary repeated probe");
            Assert(manager.Installed(basis) == second && File.ReadAllText(exe).EndsWith(second), "wrong upgraded version");
            Assert(File.ReadAllText(playlist) == "playlist", "playlist lost");
            // Simulate termination after promotion and before committing the previous version.
            Directory.Move(folder + ".previous", pending);
            File.Delete(Path.Combine(manager.Menu, Links.Name(basis.Programs[0])));
            File.WriteAllText(playlist, "newest");
            int registrations = 0;
            manager.Register = (p, installed) => { if (installed && p.ClientVersion == second) ++registrations; };
            Reject(() => manager.Manage(latest, Operation.Remove));
            Assert(Directory.Exists(pending) && registrations == 0, "remove silently repaired promoted installation");
            Reject(() => manager.Manage(latest, Operation.Repair));
            Assert(manager.Installed(basis) == second && File.ReadAllText(playlist) == "newest" &&
                Directory.Exists(folder + ".previous") && !Directory.Exists(pending) &&
                Links.Check(manager.Menu, folder, basis.Programs[0]) && registrations == 1,
                "promoted install was not reconciled safely");
            manager.Register = delegate {};
            Console.WriteLine("PASS interrupted switch before/after promotion, tray guard and shortcut recovery");
            Reject(() => manager.Manage(current, Operation.Update));
            File.WriteAllText(playlist, "edited after update");
            Directory.Move(source, source + ".hidden");
            Directory.CreateDirectory(source);
            manager.Active = path => path.StartsWith(folder + ".previous", StringComparison.OrdinalIgnoreCase);
            Reject(() => manager.Manage(latest, Operation.Rollback));
            manager.Active = path => false;
            manager.Manage(latest, Operation.Rollback);
            Assert(manager.Installed(basis) == first && File.ReadAllText(exe).EndsWith(first), "offline cross-version restore");
            Assert(File.ReadAllText(playlist) == "edited after update" && Links.Check(manager.Menu, folder, basis.Programs[0]), "restore links/data");
            File.WriteAllText(Path.Combine(folder + ".previous", basis.Programs[0]), "tampered");
            Reject(() => manager.Manage(latest, Operation.Rollback));
            Assert(manager.Installed(basis) == first, "damaged backup replaced working build");
            Console.WriteLine("PASS synthetic catalog, scope, tamper checks, opt-in probes, offline cross-version recovery");
            PrepareChecks(temp, source + ".hidden", catalog, current, latest);
        }

        private static void PrepareChecks(string temp, string source, PackageCatalog catalog, Package current, Package latest)
        {
            string root = Path.Combine(temp, "Prepare");
            string menu = Path.Combine(temp, "PrepareStart");
            var install = new Install(source, root, menu, false, true) { Catalog = catalog };
            install.Run(current);
            string exe = Path.Combine(root, current.App, current.Programs[0]);
            string archive = Path.Combine(root, ".archives", latest.Digest + ".zip");
            string old = Path.Combine(root, ".archives", current.Digest + ".zip");
            string absent = Directory.CreateDirectory(Path.Combine(temp, "No ZIPs")).FullName;
            var offline = new Install(absent, root, menu, false, true) { Catalog = catalog };
            offline.Transfer = (p, target) => { throw new Exception("offline operation tried to download"); };
            Reject(() => offline.Manage(latest, Operation.Prepare));
            var online = new Install(absent, root, menu, true, true) { Catalog = catalog };
            online.Register = (p, installed) => { throw new Exception("preparation changed registration"); };
            online.Active = path => path == exe;
            var bytes = File.ReadAllBytes(Path.Combine(source, latest.ClientVersion, latest.Archive));
            online.Transfer = (p, target) => target.Write(new byte[bytes.Length], 0, bytes.Length);
            Reject(() => online.Manage(latest, Operation.Prepare));
            Assert(!File.Exists(archive) && File.Exists(old), "invalid download committed or old cache lost");
            online.Transfer = (p, target) => { target.Write(bytes, 0, bytes.Length); online.Cancel = true; };
            try { online.Manage(latest, Operation.Prepare); throw new Exception("late cancellation ignored"); }
            catch (OperationCanceledException) { }
            Assert(!File.Exists(archive), "cancelled download committed");
            online.Cancel = false;
            File.Delete(old);
            online.Transfer = (p, target) => {
                using (var input = File.OpenRead(Path.Combine(source, p.ClientVersion, p.Archive))) input.CopyTo(target);
            };
            online.Manage(latest, Operation.Prepare);
            Assert(File.Exists(archive) && File.Exists(old) && !Directory.Exists(Path.GetDirectoryName(exe) + ".previous") &&
                File.ReadAllText(exe).EndsWith(current.ClientVersion) && online.Installed(current) == current.ClientVersion,
                "download-only operation changed an active installation or lost its rollback archive");
            offline.Manage(latest, Operation.Update);
            Assert(offline.Installed(current) == latest.ClientVersion, "prepared update unavailable offline");
            Reject(() => offline.Manage(latest, Operation.Prepare));
            offline.Manage(latest, Operation.Rollback);
            Assert(offline.Installed(current) == current.ClientVersion, "prepared rollback unavailable offline");
            var blocked = Package.All[0];
            string interrupted = Directory.CreateDirectory(Path.Combine(root, blocked.App + ".switching")).FullName;
            using (var setup = new Setup())
            {
                setup.ChangeLanguage(true);
                bool warning;
                var selected = new[] { blocked, latest };
                string report = setup.RunBatch(offline, selected, Operation.Update, false, delegate {}, out warning);
                Assert(warning && report.Contains("Playout") && report.Contains("Prompter") &&
                    report.Contains(latest.ClientVersion) && offline.Installed(current) == latest.ClientVersion &&
                    Directory.Exists(interrupted), "one pending recovery blocked another app or was omitted from results");
                offline.Manage(latest, Operation.Rollback);
                offline.Cancel = true;
                report = setup.RunBatch(offline, selected, Operation.Update, false, delegate {}, out warning);
                Assert(warning && !report.Contains("Prompter") && offline.Installed(current) == current.ClientVersion,
                    "cancelled batch continued");
            }
            Console.WriteLine("PASS download-only, opt-in transfer, cancelled and corrupt ZIPs, offline apply and rollback");
        }
    }
}
