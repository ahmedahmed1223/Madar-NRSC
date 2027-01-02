using System;
using System.Collections.Generic;
using System.IO;
using Microsoft.Win32;

namespace MadarStudioSetup
{
    internal sealed partial class Install
    {
        // Only the interactive manager and the disposable hosted-runner smoke
        // attach this callback. Local checks never use the real registry.
        internal void RegisterWindows(Package package, bool installed)
        {
            string location = Path.Combine(Root, package.App);
            string key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\MadarStudio." + package.App;
            using (var existing = Registry.CurrentUser.OpenSubKey(key))
            {
                if (existing != null && !String.Equals(existing.GetValue("InstallLocation") as string,
                    location, StringComparison.OrdinalIgnoreCase)) throw Conflict();
            }
            if (!installed)
            {
                Registry.CurrentUser.DeleteSubKey(key, false);
                return;
            }
            var values = RegistrationValues(package);
            using (var entry = Registry.CurrentUser.CreateSubKey(key))
                foreach (var pair in values) entry.SetValue(pair.Key, pair.Value);
        }

        internal Dictionary<string, string> RegistrationValues(Package package)
        {
            string location = Path.Combine(Root, package.App);
            string version = Installed(package);
            if (version == null) throw Conflict();
            // Always retain the manager itself, even when Windows loads the
            // assembly from a separate verification or deployment host.
            string source = typeof(Setup).Assembly.Location;
            string hash;
            using (var file = File.OpenRead(source)) hash = Digest(file);
            string manager = Path.Combine(Root, "StudioManager-" + hash.Substring(0, 16) + ".exe");
            if (!Exists(manager, false)) File.Copy(source, manager);
            using (var file = File.OpenRead(manager)) if (Digest(file) != hash) throw Integrity();
            return new Dictionary<string, string> {
                { "InstallLocation", location }, { "DisplayVersion", version },
                { "Publisher", "Madar" }, { "DisplayIcon", Path.Combine(location, package.Programs[0]) },
                { "UninstallString", "\"" + manager + "\" --remove " + package.App },
                { "DisplayName", "Madar " + package.App }
            };
        }
    }
}
