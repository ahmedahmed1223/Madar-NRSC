using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;

namespace MadarStudioSetup
{
    internal enum Operation { Install, Update, Repair, Rollback, Remove }

    internal sealed partial class Install
    {
        internal Action<Package, bool> Register = delegate {};
        internal Func<string, bool> Active = IsRunning;

        internal static string Location(string path)
        {
            if (String.IsNullOrWhiteSpace(path) || !Regex.IsMatch(path, @"\A[A-Za-z]:\\.") ||
                path.Length > 160 || path != path.Trim() || path.Contains("/")) throw Conflict();
            string root = path.Substring(0, 3);
            string full;
            try { full = EntryPath(root.TrimEnd('\\'), path.Substring(3)); }
            catch (Exception) { throw Conflict(); }
            if (!String.Equals(full, path, StringComparison.OrdinalIgnoreCase) ||
                new DriveInfo(root).DriveType != DriveType.Fixed) throw Conflict();
            for (string current = full; current != null; current = Path.GetDirectoryName(current))
                Exists(current, true);
            return full;
        }

        private static bool IsRunning(string path)
        {
            // Closing the Playout window leaves the process and tray active.
            foreach (var process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(path)))
            using (process)
            {
                try
                {
                    if (String.Equals(process.MainModule.FileName, path, StringComparison.OrdinalIgnoreCase)) return true;
                }
                catch (InvalidOperationException) { if (!process.HasExited) return true; }
                catch (System.ComponentModel.Win32Exception) { return true; }
            }
            return false;
        }

        private void RequireIdle(Package package, string folder)
        {
            foreach (string program in package.Programs)
                if (Active(Path.Combine(folder, program)))
                    throw new InstallFailure("اخرج من التطبيق من شريط المهام أولاً. إغلاق النافذة وحده قد يُبقيه قيد التشغيل.",
                        "Exit the app from the tray first. Closing the window may leave it running.");
        }

        private static string[] Receipt(Package package, string folder)
        {
            string file = Path.Combine(folder, ".madar-package");
            if (!Exists(file, false) || new FileInfo(file).Length > 256000) throw Conflict();
            var lines = File.ReadAllLines(file);
            Version installed;
            if (lines.Length < 3 || lines.Length > 514 || !Version.TryParse(lines[0], out installed) ||
                installed.Build < 0 || installed.Revision >= 0 || !Regex.IsMatch(lines[1], "^[a-f0-9]{64}$") ||
                (lines[0] == Package.Version && lines[1] != package.Digest)) throw Conflict();
            foreach (string program in package.Programs)
                if (Array.IndexOf(lines, program, 2) < 0) throw Conflict();
            return lines;
        }

        internal string Installed(Package package)
        {
            string folder = Path.Combine(Root, package.App);
            return Exists(folder, true) ? Receipt(package, folder)[0] : null;
        }

        // Never merge unknown application code into a clean package. Keep settings and
        // operator documents in place when possible, and retain the entire previous tree.
        private void CopyDocuments(string source, string stage, HashSet<string> distributed, string relative)
        {
            string directory = Path.Combine(source, relative);
            Folder(directory, false);
            foreach (string file in Directory.EnumerateFileSystemEntries(directory))
            {
                CheckCancel();
                string name = file.Substring(source.Length + 1);
                if (distributed.Contains(name) || name == ".madar-package") continue;
                if (Directory.Exists(file)) { CopyDocuments(source, stage, distributed, name); continue; }
                if (!Exists(file, false) || !Regex.IsMatch(name, @"\.(json|txt|m3u8?|csv|xml|srt|vtt)$", RegexOptions.IgnoreCase)) continue;
                string target = EntryPath(stage, name);
                Folder(Path.GetDirectoryName(target), true);
                if (!Exists(target, false)) File.Copy(file, target);
            }
        }

        internal void Manage(Package package, Operation action)
        {
            using (var mutex = new Mutex(false, @"Local\MadarStudioSetup-" + package.App))
            {
                try { if (!mutex.WaitOne(0)) throw Conflict(); }
                catch (AbandonedMutexException) { throw Conflict(); }
                try { Apply(package, action); }
                finally { mutex.ReleaseMutex(); }
            }
        }

        private void Apply(Package package, Operation action)
        {
            CheckCancel();
            Folder(Root, true);
            string destination = Path.Combine(Root, package.App);
            string prior = destination + ".previous";
            string stage = Path.Combine(Root, "." + Guid.NewGuid().ToString("N").Substring(0, 12));
            bool present = Exists(destination, true);
            bool removing = action == Operation.Remove, restoring = action == Operation.Rollback;
            RequireIdle(package, destination);
            if (!present && action != Operation.Install && !restoring) throw Conflict();
            if (restoring)
            {
                if (!Exists(prior, true)) throw Conflict();
                RequireIdle(package, prior);
                if (Receipt(package, prior)[0] != Package.Version) throw Conflict();
                Extract(package, prior, true);
                foreach (string program in package.Programs)
                {
                    string path = Path.Combine(prior, program);
                    Folder(Path.GetDirectoryName(path), false);
                    if (!Exists(path, false)) throw Conflict();
                }
            }
            if (Exists(stage, true)) throw Conflict();
            if (present && action != Operation.Install)
            {
                string version = Installed(package);
                if ((action == Operation.Update && new Version(version) >= new Version(Package.Version)) ||
                    (action == Operation.Repair && version != Package.Version))
                    throw new InstallFailure("لا تتوفر حزمة متوافقة لهذه العملية.", "No compatible package for this operation.");
            }
            Folder(Menu, true);
            var links = new HashSet<string>();
            foreach (string program in package.Programs)
                if (Links.Check(Menu, destination, program)) links.Add(program);
            if (!removing && !restoring)
            {
                bool verify = present && action == Operation.Install;
                Extract(package, verify ? destination : stage, verify);
                if (!verify && present)
                    CopyDocuments(destination, stage, new HashSet<string>(Receipt(package, destination), StringComparer.OrdinalIgnoreCase), "");
            }
            RequireIdle(package, destination);
            if (restoring) RequireIdle(package, prior);
            CheckCancel();
            bool moved = false, promoted = false, retained = false, saved = false;
            string backup = stage + ".saved";
            try
            {
                if (present && action != Operation.Install)
                {
                    Directory.Move(destination, backup);
                    moved = true;
                }
                if (!removing && (!present || moved))
                {
                    Directory.Move(restoring ? prior : stage, destination);
                    promoted = true;
                }
                foreach (string program in package.Programs)
                {
                    if (!removing) Links.Add(Menu, destination, program);
                    else if (Links.Check(Menu, destination, program)) File.Delete(Path.Combine(Menu, Links.Name(program)));
                }
                if (moved && Exists(prior, true))
                {
                    Directory.Move(prior, stage + ".retained");
                    retained = true;
                }
                if (moved)
                {
                    Directory.Move(backup, prior);
                    saved = true;
                }
                Register(package, !removing);
            }
            catch
            {
                if (saved) Directory.Move(prior, backup);
                if (retained) Directory.Move(stage + ".retained", prior);
                if (promoted) Directory.Move(destination, restoring ? prior : stage);
                if (moved) Directory.Move(backup, destination);
                foreach (string program in package.Programs)
                {
                    if (links.Contains(program)) Links.Add(Menu, destination, program);
                    else if (Links.Check(Menu, destination, program)) File.Delete(Path.Combine(Menu, Links.Name(program)));
                }
                throw;
            }
            Progress(100);
        }
    }
}
