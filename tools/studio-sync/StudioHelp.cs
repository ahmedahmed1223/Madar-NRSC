using System;
using System.Drawing;
using System.Windows.Forms;

namespace MadarStudioSync
{
    internal static class StudioHelp
    {
        internal static void Attach(Form owner, Func<bool> english, string ar, string en)
        {
            Form guide = null;
            owner.HelpRequested += delegate(object sender, HelpEventArgs e)
            {
                e.Handled = true;
                if (guide != null && !guide.IsDisposed) { guide.Activate(); return; }
                bool latin = english();
                guide = new Form {
                    Text = Application.ProductName + " " + Application.ProductVersion + " · " + (latin ? "Help" : "المساعدة"),
                    StartPosition = FormStartPosition.CenterParent, ShowInTaskbar = false,
                    ClientSize = new Size(675, 575), MinimumSize = new Size(360, 350),
                    BackColor = owner.BackColor, ForeColor = owner.ForeColor,
                    Font = new Font("Segoe UI", 11), Padding = new Padding(14),
                    RightToLeft = latin ? RightToLeft.No : RightToLeft.Yes, RightToLeftLayout = !latin
                };
                var copy = new TextBox {
                    ReadOnly = true, Multiline = true, BorderStyle = BorderStyle.None,
                    Text = latin ? en : ar, ScrollBars = ScrollBars.Vertical, Dock = DockStyle.Top,
                    Height = 174, BackColor = guide.BackColor, ForeColor = guide.ForeColor
                };
                using (var input = typeof(StudioHelp).Assembly.GetManifestResourceStream("StudioHelp.png"))
                {
                    if (input != null)
                    using (var source = Image.FromStream(input))
                    {
                        var preview = new PictureBox { Image = new Bitmap(source), Dock = DockStyle.Fill,
                            SizeMode = PictureBoxSizeMode.Zoom, AccessibleName = latin ? "Training screen" : "واجهة التدريب" };
                        preview.Disposed += delegate { preview.Image.Dispose(); };
                        guide.Controls.Add(preview);
                    }
                }
                guide.Controls.Add(copy);
                guide.Show(owner);
                copy.Select(0, 0);
            };
        }
    }
}
