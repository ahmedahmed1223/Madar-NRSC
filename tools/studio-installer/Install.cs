using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace MadarStudioSetup
{
    internal sealed class Package
    {
        internal const string Version = "10.7.0";
        internal const string Release = "https://github.com/ahmedahmed1223/Madar-NRSC/releases/download/v" + Version + "/";
        internal readonly string App, Archive, Digest;
        internal readonly string ClientVersion = Version, ServerBaseline = Version;
        internal static string Address(string version, string archive)
        {
            return "https://github.com/ahmedahmed1223/Madar-NRSC/releases/download/v" + version + "/" + archive;
        }
        internal Package(Package basis, string version, string digest, long bytes, string server)
            : this(basis.App, basis.Archive, digest, bytes, basis.Programs)
        {
            ClientVersion = version;
            ServerBaseline = server;
        }
        internal readonly long Bytes;
        internal readonly string[] Programs;
        private Package(string app, string archive, string digest, long bytes, params string[] programs)
        {
            App = app; Archive = archive; Digest = digest; Bytes = bytes; Programs = programs;
        }
        internal static readonly Package[] All = {
            new Package("Playout", "MadarPlayout-Windows-x64.zip",
                "93acba161c846c33298555b101e0abc4e6c66b49d5a2f0e90c2ab88e8aabd731", 187728251, "MadarPlayout.exe"),
            new Package("Graphics", "MadarGraphics-OGraf-Windows-x64.zip",
                "c78520a82059f49633b6a5a0c4a028e808186d81c4e4ee434575bd5aecbeb7ee", 163478581,
                "MadarGraphics.exe", @"OGraf\MadarStudio.exe"),
            new Package("Prompter", "MadarPrompter-Portable.zip",
                "e592df9a8992384960674deebc2d1b86099c7b5552dc59db7cf6181f8175e249", 187083, "MadarPrompter.exe")
        };
    }

    internal class InstallFailure : Exception
    {
        internal readonly string Arabic;
        internal InstallFailure(string ar, string en) : base(en) { Arabic = ar; }
    }

    internal sealed partial class Install
    {
        internal readonly string Root, Menu, Source;
        internal readonly bool Online;
        internal PackageCatalog Catalog = PackageCatalog.Default;
        internal Action<Package, Stream> Transfer;
        internal bool Available(Package package)
        {
            if (!Online || Catalog.Find(package.App, package.ClientVersion) != package) return false;
            try { Transfer(package, null); return true; }
            catch (WebException) { return false; }
            catch (InstallFailure) { return false; }
        }
        internal volatile bool Cancel;
        internal Action<int> Progress = delegate {};

        internal Install(string source, string local, string programs, bool online)
            : this(source, local, programs, online, false) {}

        internal Install(string source, string destination, string programs, bool online, bool custom)
        {
            Source = source;
            Root = Location(custom ? destination : Path.Combine(destination, "Programs", "Madar Studio", Package.Version));
            Menu = Path.Combine(programs, "Madar Studio " + Package.Version);
            Online = online;
            Transfer = Download;
        }

        internal static bool Exists(string path, bool directory)
        {
            FileAttributes a;
            try { a = File.GetAttributes(path); }
            catch (FileNotFoundException) { return false; }
            catch (DirectoryNotFoundException) { return false; }
            if ((a & FileAttributes.ReparsePoint) != 0 || ((a & FileAttributes.Directory) != 0) != directory)
                throw Conflict();
            return true;
        }

        internal static void Folder(string path, bool create)
        {
            if (!Regex.IsMatch(path, @"\A[A-Za-z]:\\") || path.Length > 235 ||
                new DriveInfo(Path.GetPathRoot(path)).DriveType != DriveType.Fixed) throw Conflict();
            string parent = Path.GetDirectoryName(path);
            if (parent != null) Folder(parent, create);
            if (Exists(path, true)) return;
            if (!create) throw new DirectoryNotFoundException();
            Directory.CreateDirectory(path);
            if (!Exists(path, true)) throw Conflict();
        }

        internal static InstallFailure Conflict()
        {
            return new InstallFailure("تعارض مع ملف أو مسار موجود. انقل النسخة السابقة أو الاختصار بعد حفظ بياناتك.",
                "Path or file conflict. Back up and move the existing copy or shortcut before retrying.");
        }

        private static InstallFailure Integrity()
        {
            return new InstallFailure("ملف ZIP غير مطابق. استخدم الإصدار الأصلي أو انقل الملف وأعد التنزيل.",
                "ZIP mismatch. Use the original release ZIP or move this file and download again.");
        }

        internal static string EntryPath(string root, string entry)
        {
            string name = entry.Replace('/', '\\');
            foreach (string part in name.Split('\\'))
                if (part.Length == 0 || part.EndsWith(".") || part != part.Trim() ||
                    part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                    Regex.IsMatch(part, @"\A(CON|AUX|PRN|NUL|COM[0-9]|LPT[0-9])(\.|$)", RegexOptions.IgnoreCase))
                    throw Integrity();
            string destination = Path.GetFullPath(Path.Combine(root + "\\", name));
            if (!destination.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase) || destination.Length >= 260)
                throw Integrity();
            return destination;
        }

        internal static bool ReleaseHost(Uri url)
        {
            return url.Scheme == Uri.UriSchemeHttps && url.IsDefaultPort && url.UserInfo == "" &&
                (url.Host == "github.com" || url.Host == "release-assets.githubusercontent.com" ||
                 url.Host == "objects.githubusercontent.com");
        }

        private void Download(Package package, Stream target)
        {
            Uri url = new Uri(Package.Address(package.ClientVersion, package.Archive));
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            for (int i = 0; i < 4 && ReleaseHost(url); ++i)
            {
                CheckCancel();
                var request = (HttpWebRequest)WebRequest.Create(url);
                request.UserAgent = "MadarStudioSetup/" + Setup.ManagerVersion;
                if (target == null) request.Method = "HEAD";
                request.AllowAutoRedirect = false;
                request.Proxy = null;
                request.Credentials = null;
                request.Timeout = request.ReadWriteTimeout = 20000;
                using (var response = (HttpWebResponse)request.GetResponse())
                {
                    if ((int)response.StatusCode >= 300 && (int)response.StatusCode < 400)
                    {
                        string location = response.Headers["Location"];
                        if (String.IsNullOrEmpty(location) || !Uri.TryCreate(url, location, out url)) break;
                        continue;
                    }
                    if (response.StatusCode != HttpStatusCode.OK ||
                        (response.ContentLength >= 0 && response.ContentLength != package.Bytes)) throw Integrity();
                    if (target == null)
                    {
                        if (response.ContentLength != package.Bytes) throw Integrity();
                        return;
                    }
                    using (var input = response.GetResponseStream())
                        Copy(input, target, package.Bytes, 0, package.Bytes, 0, 48);
                    return;
                }
            }
            throw new WebException();
        }

        private void CheckCancel()
        {
            if (Cancel) throw new OperationCanceledException();
        }

        private readonly byte[] buffer = new byte[81920];
        private void Copy(Stream input, Stream output, long expected, long done, long total, int start, int span)
        {
            long count = 0;
            int last = -1;
            while (true)
            {
                CheckCancel();
                int n = input.Read(buffer, 0, buffer.Length);
                if (n == 0) break;
                count += n;
                if (count > expected) throw Integrity();
                output.Write(buffer, 0, n);
                int value = start + (int)((done + count) * span / total);
                if (value != last) Progress(value);
                last = value;
            }
            if (count != expected) throw Integrity();
        }

        internal static string Digest(Stream input)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
        }

        private FileStream OpenLocalPackage(Package package)
        {
            Folder(Source, false);
            string versioned = Path.Combine(Source, package.ClientVersion);
            if (Exists(versioned, true))
            {
                Folder(versioned, false);
                string archive = Path.Combine(versioned, package.Archive);
                if (Exists(archive, false)) return File.Open(archive, FileMode.Open, FileAccess.Read, FileShare.Read);
            }
            string cache = Path.Combine(Root, ".archives");
            if (Exists(cache, true))
            {
                Folder(cache, false);
                string saved = Path.Combine(cache, package.Digest + ".zip");
                if (Exists(saved, false)) return File.Open(saved, FileMode.Open, FileAccess.Read, FileShare.Read);
            }
            string path = Path.Combine(Source, package.Archive);
            // An adjacent ZIP is authoritative, even if malformed. Never silently
            // replace a bad local copy with a download or follow a filesystem link.
            if (Exists(path, false)) return File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            return null;
        }

        private FileStream OpenPackage(Package package)
        {
            var local = OpenLocalPackage(package);
            if (local != null) return local;
            if (!Online) throw new InstallFailure("ضع الملف بجوار المثبّت ثم أعد المحاولة.",
                "Place the ZIP beside the installer and retry.");
            string temp = Path.Combine(Root, Guid.NewGuid().ToString("N") + ".tmp");
            var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 81920,
                FileOptions.DeleteOnClose);
            try { Transfer(package, stream); stream.Position = 0; return stream; }
            catch { stream.Dispose(); throw; }
        }

        // Keep the verified handle open through extraction or copying. A file
        // replaced after preparation will be checked again before it is used.
        private FileStream OpenVerified(Package package)
        {
            CheckCancel();
            var input = OpenPackage(package);
            try
            {
                CheckCancel();
                Progress(49);
                if (input.Length != package.Bytes || Digest(input) != package.Digest) throw Integrity();
                CheckCancel();
                input.Position = 0;
                return input;
            }
            catch { input.Dispose(); throw; }
        }

        private void PreserveArchive(Package package, FileStream input)
        {
            if (Catalog.Latest(package).ClientVersion == Package.Version) return;
            string cache = Path.Combine(Root, ".archives");
            Folder(cache, true);
            string saved = Path.Combine(cache, package.Digest + ".zip");
            if (Exists(saved, false))
            {
                using (var file = File.OpenRead(saved))
                    if (file.Length != package.Bytes || Digest(file) != package.Digest) throw Integrity();
                return;
            }
            string stage = Path.Combine(cache, Guid.NewGuid().ToString("N") + ".tmp");
            bool owned = false;
            try
            {
                using (var output = File.Open(stage, FileMode.CreateNew, FileAccess.Write))
                {
                    owned = true;
                    input.Position = 0;
                    Copy(input, output, package.Bytes, 0, package.Bytes, 97, 1);
                }
                CheckCancel();
                File.Move(stage, saved);
                owned = false;
            }
            finally
            {
                if (owned) { Folder(cache, false); File.Delete(stage); }
            }
        }

        internal void Run(Package package) { Manage(package, Operation.Install); }

        private void Extract(Package package, string stage, bool existing)
        {
            CheckCancel();
            Folder(Root, true);
            bool complete = false;
            var files = new List<string>();
            var dirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                using (var input = OpenVerified(package))
                {
                    using (var zip = new ZipArchive(input, ZipArchiveMode.Read, true))
                    {
                        long total = 0, done = 0;
                        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                        if (zip.Entries.Count > 512) throw Integrity();
                        foreach (var entry in zip.Entries)
                        {
                            string path = EntryPath(stage, entry.FullName);
                            if (!names.Add(path) || entry.Length > 600000000 - total) throw Integrity();
                            total += entry.Length;
                        }
                        foreach (string program in package.Programs)
                            if (!names.Contains(Path.Combine(stage, program))) throw Integrity();
                        foreach (var entry in zip.Entries)
                        {
                            CheckCancel();
                            string path = EntryPath(stage, entry.FullName);
                            string dir = Path.GetDirectoryName(path);
                            if (!existing)
                            {
                                for (string d = dir; d.Length >= stage.Length; d = Path.GetDirectoryName(d)) dirs.Add(d);
                                Folder(dir, true);
                                using (var output = File.Open(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                                using (var data = entry.Open())
                                {
                                    files.Add(path);
                                    Copy(data, output, entry.Length, done, total, 50, 47);
                                }
                            }
                            else
                            {
                                files.Add(path);
                                // Adopt a legacy install only after byte-for-byte verification.
                                Folder(dir, false);
                                if (!Exists(path, false)) throw Conflict();
                                using (var old = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                                using (var data = entry.Open())
                                    if (old.Length != entry.Length || Digest(old) != Digest(data)) throw Conflict();
                                Progress(50 + (int)((done + entry.Length) * 47 / total));
                            }
                            done += entry.Length;
                        }
                    }
                    CheckCancel();
                    PreserveArchive(package, input);
                }
                CheckCancel();
                string receipt = Path.Combine(stage, ".madar-package");
                if (!existing || !Exists(receipt, false))
                {
                    using (var file = File.Open(receipt, FileMode.CreateNew, FileAccess.Write))
                    using (var writer = new StreamWriter(file))
                    {
                        files.Add(receipt);
                        writer.WriteLine(package.ClientVersion);
                        writer.WriteLine(package.Digest);
                        foreach (string path in files)
                            if (path != receipt) writer.WriteLine(path.Substring(stage.Length + 1));
                    }
                }
                complete = true;
            }
            finally
            {
                // Never recurse into a pre-existing folder, even after an interrupted install.
                if (!existing && !complete && Directory.Exists(stage))
                {
                    foreach (string path in files)
                        try { Folder(Path.GetDirectoryName(path), false); File.Delete(path); } catch (Exception) { }
                    var pending = new List<string>(dirs);
                    pending.Sort((a, b) => b.Length.CompareTo(a.Length));
                    foreach (string path in pending)
                        try { Folder(path, false); Directory.Delete(path, false); } catch (Exception) { }
                }
            }
        }
    }
}
