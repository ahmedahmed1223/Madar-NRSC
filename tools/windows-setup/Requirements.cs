using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace MadarSetup
{
    internal static class Sources
    {
        internal const string FFmpeg = "https://ffmpeg.org/download.html";
        internal const string Ndi = "https://ndi.video/tools/";
        internal const string Blackmagic = "https://www.blackmagicdesign.com/support/family/capture-and-playback";
        internal const string Framework = "https://dotnet.microsoft.com/en-us/download/dotnet-framework/net48";
        internal const string Browser = "https://www.microsoft.com/edge/download";
        internal const string Command = "winget install --id Gyan.FFmpeg --exact --source winget";
    }

    internal sealed class Result
    {
        internal readonly string Feature, Detail, Vendor, Address;
        internal readonly bool? Available;
        internal Result(string feature, bool? available, string detail, string vendor, string address)
        {
            Feature = feature; Available = available; Detail = detail; Vendor = vendor; Address = address;
        }
    }

    internal sealed class Requirements
    {
        internal string Executable;
        internal bool X64, Ndi, Driver, Browser, PlayoutPresent, NdiHelper;
        internal int Framework;
        internal bool? FFmpeg, Srt, DeckLink;

        internal static Requirements Read()
        {
            var root = AppDomain.CurrentDomain.BaseDirectory;
            var tools = Path.Combine(root, "tools");
            string programs = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            var info = new Requirements {
                X64 = Environment.Is64BitOperatingSystem,
                Executable = FindExecutable(tools, Environment.GetEnvironmentVariable("PATH")),
                PlayoutPresent = LocalFile(Path.Combine(root, "MadarPlayout.exe")),
                NdiHelper = LocalFile(Path.Combine(tools, "MadarPlayoutNDI.exe")),
                Ndi = LocalFile(Path.Combine(programs, @"NDI\NDI 6 Tools\Runtime\Processing.NDI.Lib.x64.dll")),
                Driver = LocalFile(Path.Combine(programs, @"Blackmagic Design\Blackmagic Desktop Video\DeckLinkAPI64.dll")),
            };
            try {
                info.Framework = Convert.ToInt32(Registry.GetValue(
                    @"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full", "Release", 0));
            } catch (Exception) { info.Framework = 0; }
            // A locked-down account may not be able to read UserChoice even
            // though Windows has registered a system-wide HTTP handler.
            info.Browser = Registered(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice", "ProgId") ||
                Registered(@"HKEY_CLASSES_ROOT\http\shell\open\command", "") ||
                Registered(@"HKEY_CLASSES_ROOT\http\shell\open\command", "DelegateExecute");
            return info;
        }

        static bool Registered(string key, string name)
        {
            try { return !String.IsNullOrWhiteSpace(Registry.GetValue(key, name, null) as string); }
            catch (Exception) { return false; }
        }

        // Match the player's tools/PATH precedence. Never look in the current
        // directory, an UNC location, or a mapped network drive.
        internal static bool LocalFile(string path)
        {
            try {
                return Regex.IsMatch(path, @"^[A-Za-z]:[\\/]") &&
                    new DriveInfo(Path.GetPathRoot(path)).DriveType == DriveType.Fixed && File.Exists(path);
            } catch (Exception) { return false; }
        }

        internal static string FindExecutable(string tools, string path)
        {
            foreach (string source in (tools + ";" + path).Split(';')) {
                if (!Regex.IsMatch(source, @"^[A-Za-z]:[\\/]")) continue;
                try {
                    string exe = Path.GetFullPath(Path.Combine(source, "ffmpeg.exe"));
                    if (LocalFile(exe)) return exe;
                } catch (Exception) { /* Ignore malformed PATH entries. */ }
            }
            return null;
        }

        // List only the compiled capabilities. No input, sink or device probe.
        internal void Inspect(Func<string, string> listing)
        {
            if (Executable == null) return;
            var version = listing("-version");
            FFmpeg = version != null && version.StartsWith("ffmpeg version ", StringComparison.OrdinalIgnoreCase);
            if (FFmpeg != true) return;
            var protocols = listing("-protocols");
            var codecs = listing("-encoders");
            var devices = listing("-devices");
            if (protocols != null && codecs != null) {
                int output = protocols.IndexOf("Output:", StringComparison.Ordinal);
                Srt = output >= 0 && Regex.IsMatch(protocols.Substring(output), @"(?m)^\s*srt\s*$") &&
                    Regex.IsMatch(codecs, @"\blibx264\s") && Regex.IsMatch(codecs, @"\baac\s");
            }
            if (devices != null) DeckLink = Regex.IsMatch(devices, @"(?m)^\s*D?E\s+decklink\b");
        }

        internal void Inspect()
        {
            Inspect(delegate(string option) {
                using (var process = new Process()) {
                    process.StartInfo = new ProcessStartInfo {
                        FileName = Executable, Arguments = "-hide_banner -nostdin " + option,
                        UseShellExecute = false, CreateNoWindow = true,
                        RedirectStandardOutput = true, RedirectStandardError = true,
                        WorkingDirectory = Path.GetDirectoryName(Executable)
                    };
                    process.StartInfo.EnvironmentVariables.Remove("FFREPORT");
                    var output = new StringBuilder();
                    DataReceivedEventHandler collect = delegate(object sender, DataReceivedEventArgs args) {
                        if (args.Data == null) return;
                        lock (output) if (output.Length + args.Data.Length < 512000) output.AppendLine(args.Data);
                    };
                    process.OutputDataReceived += collect;
                    process.ErrorDataReceived += collect;
                    try {
                        if (!process.Start()) return null;
                        process.BeginOutputReadLine();
                        process.BeginErrorReadLine();
                        if (!process.WaitForExit(6000)) {
                            if (!process.HasExited) process.Kill();
                            return null;
                        }
                        process.WaitForExit();
                        return process.ExitCode == 0 ? output.ToString() : null;
                    } catch (Exception) { return null; }
                }
            });
        }

        internal Result[] Rows()
        {
            bool? found = Executable == null ? false : FFmpeg;
            bool? srt = found == false ? false : Srt;
            bool? deck = found == false ? false : DeckLink;
            bool ndi = X64 && Ndi;
            bool helper = !PlayoutPresent || NdiHelper;
            return new[] {
                new Result("محرك FFmpeg", found, found == true ? "استجاب المحرك لأمر فحص الإصدار." :
                    Executable == null ? "أضف المحرك إلى PATH أو إلى مجلد tools بجوار المشغّل." :
                    found == false ? "تعذّر تشغيل المحرّك في المسار أدناه." : "راجِع المسار أدناه ثم اضغط «فحص FFmpeg».", "FFmpeg", Sources.FFmpeg),
                new Result("إرسال SRT", srt, srt == true ? "يدعم إرسال SRT وترميز الفيديو والصوت." :
                    "يلزم دعم إرسال SRT وترميز libx264 وAAC.", "FFmpeg", Sources.FFmpeg),
                new Result("مكتبة NDI 6", ndi, !ndi ? "يلزم تثبيت NDI Tools على ويندوز 64 بت." :
                    !helper ? "المكتبة موجودة. أعد فكّ حزمة المشغّل كاملة لاستعادة أداة إرسال NDI." :
                    "ملف مكتبة NDI موجود في مسار أدوات الإصدار السادس.", "NDI Tools", Sources.Ndi),
                new Result("تعريف DeckLink", X64 && Driver, "يلزم تعريف Desktop Video لإرسال SDI من الجرافيك أو المشغّل.", "Blackmagic", Sources.Blackmagic),
                new Result("مخرج SDI", deck, deck == true ?
                    "يدعم FFmpeg مخرج DeckLink. يلزم التعريف والبطاقة أيضًا." :
                    "اختياري. يلزم إصدار FFmpeg يتضمّن مخرج DeckLink، حتى مع وجود التعريف.", "FFmpeg", Sources.FFmpeg),
                new Result("جرافيك مدار", X64 && Framework >= 528040,
                    "ويندوز 64 بت وإطار ‎.NET Framework 4.8 أو أحدث.", "Microsoft", Sources.Framework),
                new Result("ملقّن مدار", Framework < 378389 ? false : Browser ? true : (bool?)null, Framework < 378389 ?
                    "يتطلب الملقّن إطار ‎.NET Framework 4.5 أو أحدث ومتصفحًا افتراضيًا." :
                    Browser ? "إطار التشغيل متوفر وهناك متصفح مسجّل لفتح شاشة القراءة." :
                    "تعذّر تأكيد المتصفّح. راجع التطبيقات الافتراضية في ويندوز.", "Microsoft",
                    Framework >= 378389 && !Browser ? Sources.Browser : Sources.Framework)
            };
        }
    }
}
