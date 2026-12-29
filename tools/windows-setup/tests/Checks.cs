using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

namespace MadarSetup
{
    internal static class Checks
    {
        static int count;
        static void Require(bool condition, string message)
        {
            if (!condition) throw new InvalidOperationException(message);
            count++;
        }
        static void Click(Form form, string name)
        {
            // Exercise handlers without making a window visible or touching the desktop.
            var button = (Button)form.Controls.Find(name, true)[0];
            typeof(Button).GetMethod("OnClick", BindingFlags.Instance | BindingFlags.NonPublic)
                .Invoke(button, new object[] { EventArgs.Empty });
        }
        static void Capture(Form form, string path)
        {
            CreateHiddenControls(form);
            form.PerformLayout();
            using (var bitmap = new Bitmap(form.Width, form.Height)) {
                form.DrawToBitmap(bitmap, new Rectangle(Point.Empty, form.Size));
                Require(bitmap.GetPixel(bitmap.Width / 2, 55).GetBrightness() < 0.35, "Window not painted");
                bitmap.Save(path, System.Drawing.Imaging.ImageFormat.Png);
            }
            Require(!form.Visible, "Unexpected visible window");
        }
        static void CreateHiddenControls(Control control)
        {
            if (control.Handle == IntPtr.Zero) throw new InvalidOperationException("Cannot paint a hidden control");
            foreach (Control child in control.Controls) CreateHiddenControls(child);
            control.PerformLayout();
        }
        [STAThread]
        static int Main(string[] args)
        {
            try {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                var empty = new Requirements();
                Require(Requirements.FindExecutable(".", "relative;..;http://host;\\\\host\\share;Z:relative") == null, "Unsafe lookup");
                foreach (var row in empty.Rows()) Require(row.Available == false, "Absent prerequisite reported present");
                var info = new Requirements { Executable = @"C:\FFmpeg\bin\ffmpeg.exe", X64 = true,
                    Framework = 528040, Browser = true, Ndi = true, Driver = true, NdiHelper = true };
                var listings = new Dictionary<string, string> { { "-version", "ffmpeg version 8.0" },
                    { "-protocols", "Input:\n srt\nOutput:\n udp\n" },
                    { "-encoders", " V..... libx264 H.264\n A..... aac AAC\n" }, { "-devices", " D  decklink    Blackmagic" } };
                Require(info.Rows()[0].Available == null, "Unverified executable");
                info.Inspect(key => listings[key]);
                Require(info.FFmpeg == true && info.Srt == false && info.DeckLink == false, "Input-only is not output");
                listings["-protocols"] += " srt\n";
                listings["-devices"] = " DE decklink   Blackmagic";
                info.Inspect(key => listings[key]);
                foreach (var row in info.Rows()) Require(row.Available == true, "Present prerequisite undetected");
                info.Inspect(key => key == "-encoders" ? "libx264rgb and aac" : listings[key]);
                Require(info.Srt == false, "Missing video encoder");
                info.Framework = 378389;
                Require(info.Rows()[5].Available == false && info.Rows()[6].Available == true, "Framework levels");
                info.Browser = false;
                Require(info.Rows()[6].Address == Sources.Browser, "Missing browser action");
                string opened = null, copied = null;
                int refreshes = 0;
                using (var window = new SetupWindow(() => ++refreshes == 1 ? info : empty,
                    address => opened = address, value => copied = value)) {
                    Require(window.RightToLeft == RightToLeft.Yes && window.RightToLeftLayout, "RTL");
                    Capture(window, "window.png");
                    var vendors = new[] { Sources.FFmpeg, Sources.FFmpeg, Sources.Ndi, Sources.Blackmagic,
                        Sources.FFmpeg, Sources.Framework, Sources.Browser };
                    for (int i = 0; i < vendors.Length; i++) {
                        Click(window, "source" + (i + 1));
                        Require(opened == vendors[i] && new Uri(opened).Scheme == "https", "Unexpected destination");
                    }
                    Click(window, "copy");
                    Require(copied == "winget install --id Gyan.FFmpeg --exact --source winget", "Command changed");
                    Click(window, "refresh");
                    Require(refreshes == 2 && !window.Controls.Find("inspect", true)[0].Enabled, "Stale result");
                    window.Size = window.MinimumSize;
                    Capture(window, "compact.png");
                }
                var actual = Requirements.Read();
                Console.WriteLine("System files: FFmpeg={0} Framework={1} NDI={2} DeckLink={3}", actual.Executable != null, actual.Framework, actual.Ndi, actual.Driver);
                if (args.Length == 1 && args[0] == "--check-local-ffmpeg") {
                    actual.Inspect();
                    Console.WriteLine("Local FFmpeg: valid={0} SRT={1} DeckLink output={2}", actual.FFmpeg, actual.Srt, actual.DeckLink);
                    Require(actual.FFmpeg == true && actual.Srt.HasValue && actual.DeckLink.HasValue, "Local FFmpeg could not be checked");
                    using (var local = new SetupWindow(() => actual, address => {}, value => {}))
                        Capture(local, "local.png");
                }
                Console.WriteLine("{0} checks passed. No browser, clipboard, installation or device I/O.", count);
                return 0;
            } catch (Exception error) { Console.Error.WriteLine(error); return 1; }
        }
    }
}
