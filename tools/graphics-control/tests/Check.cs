using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;

namespace MadarGraphics {
    internal static class CheckPortable {
        static void Require(bool value) { if (!value) throw new Exception("Unexpected player behavior"); }
        [STAThread] static void Main(string[] args) {
            Uri server;
            string key;
            string valid = "https://madar.example.org:8443/#madar-graphics=" + new string('b', 64);
            Require(TransferDialog.TryCode(valid, out server, out key));
            Require(server.Port == 8443 && key.Length == 64 && server.Fragment == "");
            foreach (var value in new[] {valid.Replace("https", "http"), valid+"0", valid.Substring(0,valid.Length-1),
                valid.Replace("madar.", "x@madar."), valid.Replace("/#", "/test#"), valid.Replace("/#", "/?code="),
                valid.Replace("madar.example.org","127.0.0.1")}) Require(!TransferDialog.TryCode(value, out server, out key));
            Show show = Show.Read(args[0]);
            Require(show.Stories.Count == 1 && show.Stories[0].Cues.Count == 2);
            var items = show.Stories[0].Cues;
            Require(items[0].Doc == items[1].Doc && items[0].Values["guest"] != items[1].Values["guest"]);
            string data = File.ReadAllText(args[0]);
            foreach (var value in new[] {data.Replace("REHEARSAL_ONLY","LIVE"), data.Replace("madar-template-v1","ograf"),
                data.Replace("\"layer\":3", "\"layer\":100"), data.Replace("\"key\":\"guest\"","\"key\":\"other\"")}) {
                bool rejected = false;
                try { Show.Parse(value); } catch (InvalidDataException) { rejected = true; }
                Require(rejected);
            }
            Application.EnableVisualStyles();
            using (var dialog = new TransferDialog())
            using (var window = new ControlWindow()) {
                window.Opacity = 0;
                window.ShowInTaskbar = false;
                window.Show();
                window.LoadShow(show);
                Application.DoEvents();
                Require(window.Controls.Count > 0 && window.Controls[0].Width > 0);
                if (args.Length > 1) using (var bitmap = new Bitmap(window.Width, window.Height)) {
                    window.DrawToBitmap(bitmap, new Rectangle(Point.Empty,bitmap.Size));
                    bitmap.Save(args[1], System.Drawing.Imaging.ImageFormat.Png);
                }
            }
            Console.WriteLine("PASS pairing, rejection, one design / two cues, rehearsal-only player and hidden window");
        }
    }
}
