using System;
using System.Collections.Generic;
using System.IO;
using System.Security;
using System.Text;
using System.Web.Script.Serialization;

namespace MadarPrompter
{
    // The portable listener gets a different origin each run. Only these display
    // settings may follow it. Never serialize the request envelope or player state.
    internal sealed class DisplayPrefs
    {
        internal const int MaxBytes = 8192;
        private readonly object writes = new object();
        private readonly string directory, file, languageFile;
        private volatile string language = "ar";
        internal string Language { get { return language; } }
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);

        internal static string DefaultDirectory
        {
            get
            {
                var root = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                return String.IsNullOrEmpty(root) ? null : Path.Combine(root, "Madar", "Prompter");
            }
        }

        internal DisplayPrefs(string folder)
        {
            directory = folder;
            if (String.IsNullOrEmpty(folder)) return;
            file = Path.Combine(folder, "display-prefs.json");
            languageFile = Path.Combine(folder, "ui-language.txt");
            language = ReadLanguage(languageFile);
        }

        internal static string ReadLanguage(string path)
        {
            try
            {
                if (path != null && File.Exists(path))
                    using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
                        if (stream.Length == 2 && stream.ReadByte() == 'e' && stream.ReadByte() == 'n') return "en";
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (SecurityException) { }
            return "ar";
        }

        internal int SaveLanguage(Controller controller, string payload)
        {
            var request = Parse(payload);
            object client, value;
            if (request == null || request.Count != 2 ||
                !request.TryGetValue("client", out client) || !(client is string) ||
                !request.TryGetValue("language", out value)) return 400;
            return SetLanguage(value as string, controller, (string)client);
        }

        // A native operator and the current web controller share one preference.
        // It is independent of the script, reading position and resettable display layout.
        internal int SetLanguage(string value, Controller controller = null, string client = null)
        {
            if (value != "ar" && value != "en") return 400;
            lock (writes)
            {
                if (controller != null && !controller.IsCurrentClient(client)) return 409;
                int result = Write(languageFile, value, controller, client);
                if (result == 200) language = value;
                return result;
            }
        }

        private static bool InRange(object value, int min, int max)
        {
            return value is int && (int)value >= min && (int)value <= max;
        }

        private static bool Allowed(string key, object value)
        {
            switch (key)
            {
                case "size": return InRange(value, 24, 180);
                case "marker": return InRange(value, 20, 65);
                case "width": return InRange(value, 55, 92);
                case "lineGap": return InRange(value, 130, 210);
                case "font": case "guide": case "ink": return InRange(value, 0, 2);
                case "wpm": return InRange(value, 60, 240);
                case "mirror": case "vertical": case "advance": case "manual": case "bold": case "focus": return value is bool;
                default: return false;
            }
        }

        private static Dictionary<string, object> Parse(string json)
        {
            var codec = new JavaScriptSerializer { MaxJsonLength = MaxBytes, RecursionLimit = 8 };
            try { return codec.DeserializeObject(json) as Dictionary<string, object>; }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
            catch (FormatException) { return null; }
            catch (OverflowException) { return null; }
        }

        private static bool Layouts(object value)
        {
            var rows = value as object[];
            if (rows == null || rows.Length > 8) return false;
            var names = new HashSet<string>(StringComparer.Ordinal);
            bool selected = false;
            foreach (var item in rows)
            {
                var row = item as Dictionary<string, object>;
                object label, prefs, startup;
                if (row == null || row.Count != 3 || !row.TryGetValue("name", out label) ||
                    !row.TryGetValue("prefs", out prefs) || !row.TryGetValue("startup", out startup) ||
                    !(startup is bool) || (selected && (bool)startup)) return false;
                selected |= (bool)startup;
                string name = label as string;
                if (String.IsNullOrWhiteSpace(name) || name.Length > 36 || name != name.Trim() || !names.Add(name)) return false;
                foreach (char ch in name) if (Char.IsControl(ch) || (ch >= '\u202a' && ch <= '\u202e') ||
                    (ch >= '\u2066' && ch <= '\u2069')) return false;
                var settings = prefs as Dictionary<string, object>;
                if (settings == null || settings.Count != 14) return false;
                foreach (var pair in settings) if (!Allowed(pair.Key, pair.Value)) return false;
            }
            return true;
        }

        private static string Sanitize(Dictionary<string, object> values)
        {
            if (values == null) return null;
            foreach (var pair in values)
                if (pair.Key == "layouts" ? !Layouts(pair.Value) : !Allowed(pair.Key, pair.Value)) return null;
            return new JavaScriptSerializer().Serialize(values);
        }

        // A missing file is a new installation. An unreadable or damaged file
        // must never look like a successful read of an empty layout library.
        private Dictionary<string, object> ReadValues()
        {
            if (file == null) return null;
            try
            {
                using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
                {
                    if (stream.Length > MaxBytes) return null;
                    using (var reader = new StreamReader(stream, Utf8, false))
                        return Parse(reader.ReadToEnd());
                }
            }
            catch (FileNotFoundException) { return new Dictionary<string, object>(); }
            catch (DirectoryNotFoundException) { return File.Exists(directory) ? null : new Dictionary<string, object>(); }
            catch (IOException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
            catch (SecurityException) { return null; }
            catch (DecoderFallbackException) { return null; }
        }

        internal string Read()
        {
            lock (writes) return Sanitize(ReadValues());
        }

        internal int Save(Controller controller, string payload, out string response)
        {
            response = "{}";
            object client, prefs;
            var request = Parse(payload);
            if (request == null || request.Count != 2 ||
                !request.TryGetValue("client", out client) || !(client is string) ||
                !request.TryGetValue("prefs", out prefs)) return 400;
            var values = prefs as Dictionary<string, object>;
            var json = Sanitize(values);
            if (json == null) return 400;
            lock (writes)
            {
                if (!controller.IsCurrentClient((string)client)) return 409;
                var current = ReadValues();
                if (Sanitize(current) == null) return 503;
                // Clearing the final layout requires an explicit empty array.
                object layouts;
                if (!values.ContainsKey("layouts") && current.TryGetValue("layouts", out layouts) &&
                    ((object[])layouts).Length > 0) return 409;
                int result = Write(file, json, controller, (string)client);
                if (result == 200) response = json;
                return result;
            }
        }

        private int Write(string file, string json, Controller controller, string client)
        {
            if (file == null) return 503;
            var pending = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                Directory.CreateDirectory(directory);
                try
                {
                    File.WriteAllText(pending, json, Utf8);
                    bool replace = File.Exists(file);
                    Action commit = delegate {
                        if (replace) File.Replace(pending, file, null);
                        else File.Move(pending, file);
                    };
                    if (controller == null) { commit(); return 200; }
                    return controller.IsCurrentClient(client, commit) ? 200 : 409;
                }
                finally { if (File.Exists(pending)) File.Delete(pending); }
            }
            catch (IOException) { return 503; }
            catch (UnauthorizedAccessException) { return 503; }
            catch (SecurityException) { return 503; }
        }
    }
}
