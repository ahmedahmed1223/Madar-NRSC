using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace MadarStudioSetup
{
    // The build embeds the reviewed manifest and its independently supplied pin.
    // No neighboring file, URL response or web-release tag can add a package.
    internal sealed class PackageCatalog
    {
        public sealed class Item
        {
            public string app { get; set; }
            public string version { get; set; }
            public string serverBaseline { get; set; }
            public string release { get; set; }
            public string url { get; set; }
            public string sha256 { get; set; }
            public long size { get; set; }
            public string[] programs { get; set; }
        }
        public sealed class Document
        {
            public int schema { get; set; }
            public string platform { get; set; }
            public string repository { get; set; }
            public Item[] packages { get; set; }
        }

        private readonly List<Package> versions = new List<Package>(Package.All);
        internal static readonly PackageCatalog Default = Embedded();

        private static PackageCatalog Embedded()
        {
            var assembly = typeof(PackageCatalog).Assembly;
            using (var manifest = assembly.GetManifestResourceStream("approved-catalog"))
            {
                if (manifest == null) return new PackageCatalog();
                using (var pin = new StreamReader(assembly.GetManifestResourceStream("approved-pin")))
                using (var input = new BinaryReader(manifest))
                    return Read(input.ReadBytes(65537), pin.ReadLine(), pin.ReadLine());
            }
        }

        internal static PackageCatalog Read(byte[] bytes, string pin, string server)
        {
            var catalog = new PackageCatalog();
            try
            {
                using (var input = new MemoryStream(bytes))
                    if (bytes.Length > 65536 || Install.Digest(input) != pin) throw Install.Conflict();
                var reader = new JavaScriptSerializer { MaxJsonLength = 65536, RecursionLimit = 8 };
                var document = reader.Deserialize<Document>(System.Text.Encoding.UTF8.GetString(bytes).TrimStart('\ufeff'));
                if (document.schema != 1 || document.platform != "windows-x64" ||
                    document.repository != "ahmedahmed1223/Madar-NRSC" || document.packages.Length == 0 ||
                    document.packages.Length > 32 || !Canonical(server)) throw Install.Conflict();
                var seen = new HashSet<string>();
                foreach (var item in document.packages)
                {
                    var basis = Package.All.Single(p => p.App == item.app);
                    if (item.serverBaseline != server || !Canonical(item.version) || item.release != "v" + item.version ||
                        item.url != Package.Address(item.version, basis.Archive) || !item.programs.SequenceEqual(basis.Programs) ||
                        item.size < 1 || item.size > 600000000 || !Regex.IsMatch(item.sha256, @"\A[a-f0-9]{64}\z") ||
                        !seen.Add(item.app + ":" + item.version)) throw Install.Conflict();
                    if (item.version == Package.Version)
                    {
                        if (basis.Digest != item.sha256 || basis.Bytes != item.size) throw Install.Conflict();
                        continue;
                    }
                    if (new Version(item.version) < new Version(Package.Version)) throw Install.Conflict();
                    catalog.versions.Add(new Package(basis, item.version, item.sha256, item.size, server));
                }
            }
            catch (Exception)
            {
                throw new InstallFailure("تعذّر التحقق من قائمة الحزم وتوافقها.", "Catalog verification or compatibility failed.");
            }
            return catalog;
        }

        private static bool Canonical(string value)
        {
            Version parsed;
            return Version.TryParse(value, out parsed) && parsed.Build >= 0 && parsed.Revision < 0 && parsed.ToString() == value;
        }

        internal Package Find(string app, string version)
        {
            var item = versions.Find(p => p.App == app && p.ClientVersion == version);
            if (item == null) throw Install.Conflict();
            return item;
        }

        internal Package Latest(Package basis)
        {
            return versions.Where(p => p.App == basis.App).OrderByDescending(p => new Version(p.ClientVersion)).First();
        }
    }
}
