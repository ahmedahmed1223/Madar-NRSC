using System;
using System.IO;
using System.Windows.Forms;
using Microsoft.Win32;

namespace MadarStudioSetup
{
    internal sealed partial class Install
    {
        // Only the interactive manager attaches this callback. Checks use isolated
        // menus and never access the user's Apps & Features registry.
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
            string source = Application.ExecutablePath;
            string hash;
            using (var file = File.OpenRead(source)) hash = Digest(file);
            string manager = Path.Combine(Root, "StudioManager-" + hash.Substring(0, 16) + ".exe");
            if (!Exists(manager, false)) File.Copy(source, manager);
            using (var file = File.OpenRead(manager)) if (Digest(file) != hash) throw Integrity();
            using (var entry = Registry.CurrentUser.CreateSubKey(key))
            {
                entry.SetValue("InstallLocation", location);
                entry.SetValue("DisplayVersion", Installed(package) ?? Package.Version);
                entry.SetValue("Publisher", "Madar");
                entry.SetValue("DisplayIcon", Path.Combine(location, package.Programs[0]));
                entry.SetValue("UninstallString", "\"" + manager + "\" --remove " + package.App);
                entry.SetValue("DisplayName", "Madar " + package.App);
            }
        }
    }
}
