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
        internal const string Version = "10.6.0";
        internal const string Release = "https://github.com/ahmedahmed1223/Madar-NRSC/releases/download/v" + Version + "/";
        internal readonly string App, Archive, Digest;
        internal readonly long Bytes;
        internal readonly string[] Programs;
        private Package(string app, string archive, string digest, long bytes, params string[] programs)
        {
            App = app; Archive = archive; Digest = digest; Bytes = bytes; Programs = programs;
        }
        internal static readonly Package[] All = {
            new Package("Playout", "MadarPlayout-Windows-x64.zip",
                "ec02478c2b897351af0a33932ca4ba532810ab2860856982fb3f8f81e87f4baa", 187614519, "MadarPlayout.exe"),
            new Package("Graphics", "MadarGraphics-OGraf-Windows-x64.zip",
                "2aad74ae7bc98f97e90454e6cc8376cc8ea18445ccd47b62df3bfdecdb206733", 159273032,
                "MadarGraphics.exe", @"OGraf\MadarStudio.exe"),
            new Package("Prompter", "MadarPrompter-Portable.zip",
                "13e74df2122b2be2bcebad62d8e5d1b403b56f3404394b9462abcbc6d8da3a95", 185348, "MadarPrompter.exe")
        };
    }

    internal class InstallFailure : Exception
    {
        internal readonly string Arabic;
        internal InstallFailure(string ar, string en) : base(en) { Arabic = ar; }
    }

    internal sealed class Install
    {
        internal readonly string Root, Menu, Source;
        internal readonly bool Online;
        internal volatile bool Cancel;
        internal Action<int> Progress = delegate {};

        internal Install(string source, string local, string programs, bool online)
        {
            Source = source;
            Root = Path.Combine(local, "Programs", "Madar Studio", Package.Version);
            Menu = Path.Combine(programs, "Madar Studio " + Package.Version);
            Online = online;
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

        private static void Folder(string path, bool create)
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
            string destination = Path.GetFullPath(Path.Combine(root, name));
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
            Uri url = new Uri(Package.Release + package.Archive);
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            for (int i = 0; i < 4 && ReleaseHost(url); ++i)
            {
                CheckCancel();
                var request = (HttpWebRequest)WebRequest.Create(url);
                request.UserAgent = "MadarStudioSetup/" + Package.Version;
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

        private static string Digest(Stream input)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
        }

        private FileStream OpenPackage(Package package)
        {
            string path = Path.Combine(Source, package.Archive);
            // An adjacent ZIP is authoritative, even if malformed. Never silently
            // replace a bad local copy with a download or follow a filesystem link.
            if (Exists(path, false)) return File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (!Online) throw new InstallFailure("ضع الملف بجوار المثبّت ثم أعد المحاولة.",
                "Place the ZIP beside the installer and retry.");
            string temp = Path.Combine(Root, Guid.NewGuid().ToString("N") + ".tmp");
            var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 81920,
                FileOptions.DeleteOnClose);
            try { Download(package, stream); stream.Position = 0; return stream; }
            catch { stream.Dispose(); throw; }
        }

        internal void Run(Package package)
        {
            CheckCancel();
            Folder(Source, false);
            Folder(Root, true);
            string destination = Path.Combine(Root, package.App);
            bool existing = Exists(destination, true);
            string stage = existing ? destination : Path.Combine(Root, "." + Guid.NewGuid().ToString("N"));
            var files = new List<string>();
            var dirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                using (var input = OpenPackage(package))
                {
                    Progress(49);
                    // Verify on the same handle subsequently used by ZipArchive.
                    if (input.Length != package.Bytes || Digest(input) != package.Digest) throw Integrity();
                    input.Position = 0;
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
                                // Repair only missing shortcuts for identical installations.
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
                }
                CheckCancel();
                Folder(Menu, true);
                foreach (string program in package.Programs)
                    Links.Check(Menu, destination, program);
                if (!existing) Directory.Move(stage, destination);
                foreach (string program in package.Programs)
                    Links.Add(Menu, destination, program);
                Progress(100);
            }
            finally
            {
                // Never recurse into a pre-existing folder, even after an interrupted install.
                if (!existing && Directory.Exists(stage))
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
