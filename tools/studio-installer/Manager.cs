using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;

namespace MadarStudioSetup
{
    internal enum Operation { Install, Update, Repair, Rollback, Remove, Prepare }

    internal sealed partial class Install
    {
        internal Action<Package, bool> Register = delegate {};
        internal Func<string, bool> Active = IsRunning;

        internal static string Location(string path)
        {
            if (String.IsNullOrWhiteSpace(path)) throw Conflict();
            // Explorer's Copy as path wraps the entire folder in double quotes.
            // Normalize only that wrapper and a single final separator.
            if (path.Length >= 2 && path[0] == '"' && path[path.Length - 1] == '"')
                path = path.Substring(1, path.Length - 2);
            if (path.EndsWith("\\", StringComparison.Ordinal)) path = path.Substring(0, path.Length - 1);
            if (!Regex.IsMatch(path, @"\A[A-Za-z]:\\.") ||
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

        private string[] Receipt(Package package, string folder)
        {
            string file = Path.Combine(folder, ".madar-package");
            if (!Exists(file, false) || new FileInfo(file).Length > 256000) throw Conflict();
            var lines = File.ReadAllLines(file);
            Version installed;
            if (lines.Length < 3 || lines.Length > 514 || !Version.TryParse(lines[0], out installed) ||
                installed.Build < 0 || installed.Revision >= 0 || !Regex.IsMatch(lines[1], "^[a-f0-9]{64}$") ||
                lines[1] != Catalog.Find(package.App, lines[0]).Digest) throw Conflict();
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

        // Called only after the operator authorizes this batch. No polling timer
        // ever applies or downloads an update, and Manage rechecks the live path.
        private void RequireStable(Package package)
        {
            if (Exists(Path.Combine(Root, package.App) + ".switching", true))
                throw new InstallFailure("عملية سابقة غير مكتملة. اختر «إصلاح المحدد» للاسترداد.",
                    "An earlier switch was interrupted. Choose Repair to recover.");
        }

        internal bool NeedsUpdate(Package package)
        {
            RequireStable(package);
            var installed = Installed(package);
            return installed != null && new Version(installed) < new Version(package.ClientVersion);
        }

        internal bool UpdateAvailable(Package package, bool apply)
        {
            if (!NeedsUpdate(package)) return false;
            if (apply) RequireIdle(package, Path.Combine(Root, package.App));
            // The explicit Check action probes GitHub. Applying a local ZIP
            // needs no network, even with permission to fetch missing archives.
            bool local = false;
            if (apply)
                using (var file = OpenLocalPackage(package)) local = file != null;
            if (!local && !Available(package)) return false;
            if (apply) Manage(package, Operation.Update);
            return true;
        }

        // Preparing is deliberately independent from applying. Only the cache
        // is changed. In particular, never reconcile a pending switch here.
        private void Prepare(Package package)
        {
            if (!NeedsUpdate(package))
                throw new InstallFailure("لا يتوفر تحديث لهذا البرنامج.", "No eligible upgrade for this app.");
            var previous = Catalog.Find(package.App, Installed(package));
            var report = Progress;
            try
            {
                Progress = value => report(value / 2);
                using (var file = OpenVerified(previous)) PreserveArchive(previous, file);
                Progress = value => report(50 + value / 2);
                using (var file = OpenVerified(package)) PreserveArchive(package, file);
                report(100);
            }
            finally { Progress = report; }
        }

        private void ExtractPhase(Package package, string folder, bool existing, int start, int range)
        {
            var report = Progress;
            try
            {
                Progress = value => report(start + (value * range / 100));
                Extract(package, folder, existing);
            }
            finally { Progress = report; }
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

        // The old directory itself is a persistent marker. Never use a path
        // supplied by a journal or a receipt, and never replay a requested
        // removal/update automatically after recovering a previous operation.
        private void RecoverSwitch(Package package, string destination, string backup, string prior)
        {
            bool promoted = Exists(destination, true);
            string active = promoted ? destination : backup;
            RequireIdle(package, backup);
            RequireIdle(package, destination);
            var original = Receipt(package, backup);
            Package verified = Catalog.Find(package.App, promoted ? Receipt(package, active)[0] : original[0]);
            string stage = Path.Combine(Root, "." + Guid.NewGuid().ToString("N").Substring(0, 12));
            // A repair may have been interrupted because this very installation
            // is damaged. Rebuild from the approved archive, keep the old tree.
            if (promoted) Extract(verified, active, true);
            else
            {
                if (Exists(stage, true)) throw Conflict();
                Extract(verified, stage, false);
                CopyDocuments(backup, stage, new HashSet<string>(original, StringComparer.OrdinalIgnoreCase), "");
            }
            Folder(Menu, true);
            foreach (string program in package.Programs) Links.Check(Menu, destination, program);
            bool preservePrior = verified.ClientVersion == original[0];
            if (!preservePrior && Exists(prior, true)) Receipt(package, prior);
            RequireIdle(package, backup);
            RequireIdle(package, destination);
            CheckCancel();
            if (!promoted) Directory.Move(stage, destination);
            foreach (string program in package.Programs) Links.Add(Menu, destination, program);
            Register(verified, true);
            if (!preservePrior && Exists(prior, true)) Directory.Move(prior, stage + ".retained");
            Directory.Move(backup, preservePrior ? stage + ".retained" : prior);
            throw new InstallFailure("استُعيد التطبيق بعد انقطاع العملية السابقة. راجع النسخة المثبتة ثم اختر الإجراء من جديد.",
                "Recovered an interrupted operation. Review the installed version before choosing a new action.");
        }

        private void Apply(Package package, Operation action)
        {
            CheckCancel();
            if (Catalog.Find(package.App, package.ClientVersion) != package) throw Conflict();
            if (action == Operation.Prepare) { Prepare(package); return; }
            if (!Enum.IsDefined(typeof(Operation), action)) throw Conflict();
            Folder(Root, true);
            string destination = Path.Combine(Root, package.App);
            string prior = destination + ".previous";
            string backup = destination + ".switching";
            if (action != Operation.Repair) RequireStable(package);
            else if (Exists(backup, true)) RecoverSwitch(package, destination, backup, prior);
            string stage = Path.Combine(Root, "." + Guid.NewGuid().ToString("N").Substring(0, 12));
            bool present = Exists(destination, true);
            bool removing = action == Operation.Remove, restoring = action == Operation.Rollback;
            RequireIdle(package, destination);
            if (!present && action != Operation.Install && !restoring) throw Conflict();
            if (present && action == Operation.Install)
            {
                // Reinstall only adopts the verified legacy build or checks the
                // current version. An upgrade always requires a separate action.
                string installed = Exists(Path.Combine(destination, ".madar-package"), false)
                    ? Installed(package) : Package.Version;
                package = Catalog.Find(package.App, installed);
            }
            if (restoring)
            {
                if (!Exists(prior, true)) throw Conflict();
                RequireIdle(package, prior);
                package = Catalog.Find(package.App, Receipt(package, prior)[0]);
                ExtractPhase(package, prior, true, 0, present ? 35 : 100);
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
                if (action == Operation.Repair) package = Catalog.Find(package.App, version);
                if (action == Operation.Update && new Version(version) >= new Version(package.ClientVersion))
                    throw new InstallFailure("لا تتوفر حزمة متوافقة لهذه العملية.", "No compatible package for this operation.");
                // An upgrade may proceed only if the old package is recoverable offline.
                if (action == Operation.Update)
                    ExtractPhase(Catalog.Find(package.App, version), destination, true, 0, 35);
            }
            Folder(Menu, true);
            var links = new HashSet<string>();
            foreach (string program in package.Programs)
                if (Links.Check(Menu, destination, program)) links.Add(program);
            if (!removing && !restoring)
            {
                bool verify = present && action == Operation.Install;
                int start = action == Operation.Update ? 35 : 0;
                ExtractPhase(package, verify ? destination : stage, verify, start, 100 - start);
                if (!verify && present)
                    CopyDocuments(destination, stage, new HashSet<string>(Receipt(package, destination), StringComparer.OrdinalIgnoreCase), "");
            }
            if (restoring && present)
            {
                // Restore the approved binaries. Take the operator's newest documents
                // first, then add older documents that no longer exist in the current folder.
                ExtractPhase(package, stage, false, 35, 65);
                CopyDocuments(destination, stage, new HashSet<string>(Receipt(package, destination), StringComparer.OrdinalIgnoreCase), "");
                CopyDocuments(prior, stage, new HashSet<string>(Receipt(package, prior), StringComparer.OrdinalIgnoreCase), "");
            }
            RequireIdle(package, destination);
            if (restoring) RequireIdle(package, prior);
            CheckCancel();
            bool moved = false, promoted = false, retained = false, registered = false;
            try
            {
                if (present && action != Operation.Install)
                {
                    Directory.Move(destination, backup);
                    moved = true;
                }
                if (!removing && (!present || moved))
                {
                    Directory.Move(restoring && !present ? prior : stage, destination);
                    promoted = true;
                }
                foreach (string program in package.Programs)
                {
                    if (!removing) Links.Add(Menu, destination, program);
                    else if (Links.Check(Menu, destination, program)) File.Delete(Path.Combine(Menu, Links.Name(program)));
                }
                if (moved && action != Operation.Repair && Exists(prior, true))
                {
                    Receipt(package, prior);
                    Directory.Move(prior, stage + ".retained");
                    retained = true;
                }
                Register(package, !removing);
                registered = true;
                // Repair replaces suspect files of the same version. Keep the
                // last known rollback target instead of promoting damaged files.
                if (moved) Directory.Move(backup, action == Operation.Repair ? stage + ".retained" : prior);
            }
            catch
            {
                if (retained) Directory.Move(stage + ".retained", prior);
                if (promoted) Directory.Move(destination, restoring && !present ? prior : stage);
                if (moved) Directory.Move(backup, destination);
                foreach (string program in package.Programs)
                {
                    if (links.Contains(program)) Links.Add(Menu, destination, program);
                    else if (Links.Check(Menu, destination, program)) File.Delete(Path.Combine(Menu, Links.Name(program)));
                }
                if (registered) Register(Catalog.Find(package.App, Installed(package)), true);
                throw;
            }
            Progress(100);
        }
    }
}
