using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("Madar Setup")]
[assembly: AssemblyProduct("Madar Studio")]
[assembly: AssemblyDescription("Windows prerequisite checker for Madar Playout, Graphics and Prompter")]

namespace MadarSetup
{
    internal sealed class SetupWindow : Form
    {
        static readonly Color Navy = Color.FromArgb(19, 40, 63);
        static readonly Color Muted = Color.FromArgb(68, 86, 107);
        static readonly Color Blue = Color.FromArgb(9, 101, 122);
        static readonly Color Surface = Color.FromArgb(241, 245, 249);
        static readonly Color Edge = Color.FromArgb(207, 218, 228);
        readonly Font regular = new Font("Segoe UI", 10);
        readonly Font bold = new Font("Segoe UI", 10, FontStyle.Bold);
        readonly Font heading = new Font("Segoe UI", 16, FontStyle.Bold);
        readonly Font mono = new Font("Consolas", 10);
        readonly TableLayoutPanel table = new TableLayoutPanel();
        readonly TextBox path, command;
        readonly Label notice;
        readonly Button inspect;
        readonly Func<Requirements> read;
        readonly Action<string> open, copy;
        Requirements latest;
        bool scanning;

        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupWindow(Requirements.Read,
                address => Process.Start(new ProcessStartInfo { FileName = address, UseShellExecute = true }),
                value => Clipboard.SetText(value)));
        }

        internal SetupWindow(Func<Requirements> read, Action<string> open, Action<string> copy)
        {
            this.read = read; this.open = open; this.copy = copy;
            SuspendLayout();
            Text = "متطلبات برامج مدار";
            StartPosition = FormStartPosition.CenterScreen;
            RightToLeft = RightToLeft.Yes;
            RightToLeftLayout = true;
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96, 96);
            BackColor = Surface;
            ForeColor = Navy;
            Font = regular;
            ClientSize = new Size(990, 736);
            MinimumSize = new Size(780, 515);
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) { }

            var frame = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 3, Margin = Padding.Empty };
            frame.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            frame.RowStyles.Add(new RowStyle(SizeType.Absolute, 85));
            frame.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            frame.RowStyles.Add(new RowStyle(SizeType.Absolute, 148));
            Controls.Add(frame);

            var top = Grid(2, 2, Navy, new Padding(20, 8, 20, 9));
            top.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            top.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 153));
            top.RowStyles.Add(new RowStyle(SizeType.Percent, 55));
            top.RowStyles.Add(new RowStyle(SizeType.Percent, 45));
            top.Controls.Add(Caption("متطلبات برامج مدار", heading, Color.White), 0, 0);
            top.Controls.Add(Caption("فحص محلي للبرامج والمكتبات فقط. لا يُثبّت مكوّنات ولا يختبر أجهزة البث.", regular, Color.FromArgb(218, 233, 245)), 0, 1);
            var refresh = ActionButton("إعادة الفحص", "refresh", delegate { Reload(); });
            top.Controls.Add(refresh, 1, 0);
            top.SetRowSpan(refresh, 2);
            frame.Controls.Add(top, 0, 0);

            var host = new Panel { Dock = DockStyle.Fill, AutoScroll = true, Margin = new Padding(18, 10, 18, 0) };
            table.Name = "requirements";
            table.Dock = DockStyle.Top;
            table.AutoSize = true;
            table.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            table.ColumnCount = 4;
            table.BackColor = Color.White;
            table.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 152));
            table.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 112));
            table.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            table.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 143));
            host.Controls.Add(table);
            frame.Controls.Add(host, 0, 1);

            var bottom = Grid(3, 3, Surface, new Padding(18, 8, 18, 8));
            bottom.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 120));
            bottom.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            bottom.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 175));
            bottom.RowStyles.Add(new RowStyle(SizeType.Absolute, 43));
            bottom.RowStyles.Add(new RowStyle(SizeType.Absolute, 43));
            bottom.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            path = Value("مسار FFmpeg", "path");
            command = Value("أمر WinGet", "command");
            command.Text = Sources.Command;
            bottom.Controls.Add(Caption("مسار FFmpeg", bold, Navy), 0, 0);
            bottom.Controls.Add(path, 1, 0);
            inspect = ActionButton("فحص FFmpeg", "inspect", delegate { Probe(); });
            bottom.Controls.Add(inspect, 2, 0);
            bottom.Controls.Add(Caption("أمر WinGet", bold, Navy), 0, 1);
            bottom.Controls.Add(command, 1, 1);
            bottom.Controls.Add(ActionButton("نسخ الأمر", "copy", delegate {
                try { this.copy(Sources.Command); notice.Text = "نُسخ الأمر. راجع الترخيص ومتطلبات المحطة قبل تشغيله يدويًا."; }
                catch (Exception) { notice.Text = "تعذّر النسخ. حدّد نص الأمر وانسخه يدويًا."; }
            }), 2, 1);
            notice = Caption("", regular, Muted);
            notice.Name = "notice";
            bottom.Controls.Add(notice, 0, 2); bottom.SetColumnSpan(notice, 3);
            frame.Controls.Add(bottom, 0, 2);
            Reload();
            ResumeLayout(true);
        }

        static TableLayoutPanel Grid(int columns, int rows, Color color, Padding padding)
        {
            return new TableLayoutPanel { Dock = DockStyle.Fill, Margin = Padding.Empty, Padding = padding,
                ColumnCount = columns, RowCount = rows, BackColor = color };
        }
        static Label Caption(string title, Font font, Color color)
        {
            return new Label { Text = title, ForeColor = color, Font = font, AutoSize = true, Dock = DockStyle.Fill,
                UseMnemonic = false, TextAlign = ContentAlignment.MiddleLeft, Margin = new Padding(9, 4, 9, 4) };
        }
        TextBox Value(string label, string name)
        {
            return new TextBox { ReadOnly = true, RightToLeft = RightToLeft.No, Name = name, AccessibleName = label,
                Font = mono, BorderStyle = BorderStyle.FixedSingle, BackColor = Color.White, ForeColor = Navy,
                Anchor = AnchorStyles.Left | AnchorStyles.Right, Margin = new Padding(4, 0, 4, 0) };
        }
        Button ActionButton(string title, string name, EventHandler click)
        {
            var button = new Button { Name = name, Text = title, Font = bold, AutoSize = false, Height = 35,
                Anchor = AnchorStyles.Right | AnchorStyles.Left, FlatStyle = FlatStyle.Flat, Margin = new Padding(7, 3, 7, 3),
                ForeColor = Blue, BackColor = Color.White, Cursor = Cursors.Hand };
            button.FlatAppearance.BorderColor = Edge;
            button.Click += click;
            return button;
        }
        void Reload()
        {
            latest = read();
            Render();
            notice.Text = latest.Executable == null ? "بعد تثبيت المحرّك وتحديث PATH، أعد فتح الأداة والمشغّل لقراءة المسار الجديد." :
                "شغّل الفحص فقط إذا كنت تثق بملف FFmpeg الظاهر أعلاه. صفحات المورّدين تفتح في متصفحك.";
        }

        void Render()
        {
            path.Text = latest.Executable ?? "—";
            ToggleProbe();
            table.SuspendLayout();
            while (table.Controls.Count > 0) table.Controls[0].Dispose();
            table.RowStyles.Clear();
            var entries = latest.Rows();
            table.RowCount = entries.Length + 1;
            table.RowStyles.Add(new RowStyle(SizeType.Absolute, 36));
            string[] labels = { "المكوّن", "الحالة", "ما يحتاج إليه البرنامج", "صفحة المورّد" };
            for (int i = 0; i < labels.Length; i++) {
                var label = Caption(labels[i], bold, Muted);
                label.BackColor = Color.FromArgb(226, 234, 242);
                label.Margin = Padding.Empty;
                label.Padding = new Padding(8, 0, 8, 0);
                table.Controls.Add(label, i, 0);
            }
            int row = 1;
            foreach (var entry in entries) {
                table.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                var name = Caption(entry.Feature, bold, Navy);
                name.MinimumSize = new Size(0, 52);
                table.Controls.Add(name, 0, row);
                bool ok = entry.Available == true;
                var status = Caption(ok ? "متوفر" : entry.Available == false ? "غير متوفر" : "لم يُتحقّق",
                    bold, ok ? Color.FromArgb(13, 102, 70) : entry.Available == false ? Color.FromArgb(137, 67, 0) : Muted);
                status.BackColor = ok ? Color.FromArgb(225, 247, 236) :
                    entry.Available == false ? Color.FromArgb(255, 241, 216) : Surface;
                status.Margin = new Padding(5, 12, 5, 12);
                status.TextAlign = ContentAlignment.MiddleCenter;
                table.Controls.Add(status, 1, row);
                var detail = Caption(entry.Detail, regular, Muted);
                detail.UseCompatibleTextRendering = true;
                table.Controls.Add(detail, 2, row);
                var button = ActionButton(entry.Vendor, "source" + row, delegate {
                    try { open(entry.Address); }
                    catch (Exception) { notice.Text = "تعذّر فتح صفحة المورّد. راجع المتصفّح الافتراضي."; }
                });
                button.AccessibleName = "صفحة " + entry.Vendor + " • " + entry.Feature;
                table.Controls.Add(button, 3, row++);
            }
            table.ResumeLayout(true);
        }

        void ToggleProbe()
        {
            inspect.Enabled = !scanning && latest.Executable != null;
            inspect.BackColor = inspect.Enabled ? Blue : Edge;
            inspect.ForeColor = inspect.Enabled ? Color.White : Muted;
        }

        void Probe()
        {
            if (scanning || latest.Executable == null) return;
            scanning = true;
            ToggleProbe();
            notice.Text = "يُفحص دعم المحرّك للإرسال والترميز محليًا…";
            var snapshot = latest;
            var worker = new BackgroundWorker();
            worker.DoWork += delegate { snapshot.Inspect(); };
            worker.RunWorkerCompleted += delegate(object sender, RunWorkerCompletedEventArgs args) {
                worker.Dispose();
                if (IsDisposed || Disposing) return;
                scanning = false;
                ToggleProbe();
                if (latest != snapshot) return;
                Render();
                notice.Text = args.Error == null && snapshot.FFmpeg == true ?
                    "اكتمل فحص المحرّك. توفّر المكوّنات لا يؤكد استقبال الإشارة أو جاهزية البطاقة." :
                    "تعذّر فحص المحرّك. تحقق من المسار وأعد المحاولة.";
            };
            worker.RunWorkerAsync();
        }
    }
}
