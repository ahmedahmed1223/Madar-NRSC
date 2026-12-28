using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;

namespace MadarPrompter
{
    internal sealed class ControlWindow : Form
    {
        private static readonly Color Accent = Color.FromArgb(84, 221, 213);
        private static readonly Color Muted = Color.FromArgb(173, 188, 201);
        private static readonly Color Amber = Color.FromArgb(255, 209, 81);
        private readonly LocalHost host;
        private readonly Controller controller;
        private readonly Timer refresh = new Timer { Interval = 150 };
        private readonly List<CommandButton> transport = new List<CommandButton>();
        private readonly Label title, status, speed;
        private readonly CommandButton toggle, blank, up, down, madar;
        private readonly MadarClient client = new MadarClient();
        private MadarPicker picker;
        private bool exiting;
        private readonly ContextMenuStrip menu = new ContextMenuStrip();
        private readonly NotifyIcon tray = new NotifyIcon();
        private Status shown;

        internal ControlWindow(LocalHost server, Controller state)
        {
            host = server;
            controller = state;
            Text = "ملقّن مدار";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            Font = new Font("Segoe UI", 11, FontStyle.Regular);
            BackColor = Color.FromArgb(11, 19, 30);
            ForeColor = Color.FromArgb(244, 248, 252);
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96, 96);
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(442, 327);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            RightToLeft = RightToLeft.Yes;
            DoubleBuffered = true;

            Caption("ملقّن مدار", 255, 9, 171, 37, ForeColor).Font = new Font(Font.FontFamily, 15, FontStyle.Bold);
            status = Caption("", 16, 10, 230, 36, Muted);
            // WinForms mirrors text alignment when RightToLeft is enabled.
            status.TextAlign = ContentAlignment.MiddleRight;
            title = Caption("", 16, 53, 410, 47, ForeColor);
            title.Padding = new Padding(10, 0, 10, 0);
            title.Font = new Font(Font.FontFamily, 12, FontStyle.Bold);
            title.BackColor = Color.FromArgb(17, 28, 41);
            title.AutoEllipsis = true;

            Add("prev", "السابق", 332, 112, 94, 48);
            Add("restart", "البداية", 230, 112, 94, 48);
            toggle = Add("play", "تشغيل", 118, 112, 104, 48);
            Add("next", "التالي", 16, 112, 94, 48);
            down = Add("slower", "إبطاء", 339, 169, 87, 43);
            speed = Caption("", 239, 169, 100, 43, Muted);
            speed.TextAlign = ContentAlignment.MiddleCenter;
            up = Add("faster", "تسريع", 151, 169, 88, 43);
            blank = Add("black", "حجب الشاشة", 16, 169, 127, 43);

            madar = Add("madar", "فتح من مدار", 225, 221, 201, 42);
            Add("web", "فتح صفحة التحكم", 16, 221, 201, 42);
            Add("tray", "تصغير للدرج", 225, 272, 201, 40);
            Add("quit", "إنهاء", 16, 272, 201, 40);

            menu.RightToLeft = RightToLeft.Yes;
            menu.Items.Add("إظهار ملقّن مدار", null, delegate { Restore(); });
            menu.Items.Add("فتح صفحة التحكم", null, delegate { OpenPage(); });
            menu.Items.Add("إنهاء", null, delegate { ExitProgram(); });
            tray.Text = "ملقّن مدار";
            tray.Icon = Icon;
            tray.ContextMenuStrip = menu;
            tray.MouseClick += delegate(object sender, MouseEventArgs e) { if (e.Button == MouseButtons.Left) Restore(); };
            refresh.Tick += delegate { Sync(); };
            Shown += delegate { tray.Visible = true; refresh.Start(); OpenPage(); };
            Resize += delegate { if (WindowState == FormWindowState.Minimized && tray.Visible) Hide(); };
            Sync();
        }

        private Label Caption(string text, int x, int y, int width, int height, Color color)
        {
            var label = new Label { Text = text, ForeColor = color, UseMnemonic = false,
                Bounds = new Rectangle(x, y, width, height), TextAlign = ContentAlignment.MiddleLeft };
            Controls.Add(label);
            return label;
        }

        private CommandButton Add(string action, string text, int x, int y, int width, int height)
        {
            var button = new CommandButton { Name = action, Bounds = new Rectangle(x, y, width, height) };
            button.SetAction(action, text);
            button.Click += delegate {
                switch (button.Action)
                {
                    case "web": OpenPage(); break;
                    case "tray": Hide(); break;
                    case "quit": ExitProgram(); break;
                    case "madar": OpenMadar(shown.Generation); break;
                    default:
                        if (!controller.Enqueue(button.Action, shown.Generation)) Sync();
                        break;
                }
            };
            if (action != "web" && action != "tray" && action != "quit" && action != "madar") transport.Add(button);
            Controls.Add(button);
            return button;
        }

        internal void Sync()
        {
            var state = controller.Read();
            if (controller.TakePickerRequest(state.Generation))
            {
                OpenMadar(state.Generation);
                return;
            }
            if (state == shown) return;
            shown = state;
            madar.Enabled = state.Connected;
            status.ForeColor = !state.Connected ? Muted : state.Blank ? Amber : Accent;
            status.Text = !state.Connected ? "بانتظار صفحة التحكم" :
                (state.Playing ? "قيد القراءة" : "متوقف") + (state.Blank ? " · الشاشة محجوبة" : " · متصل");
            title.Text = !state.Connected ? "افتح صفحة التحكم للاتصال" :
                state.Title.Length == 0 ? "بانتظار نص المذيع" : state.Title;
            speed.Text = state.Connected ? state.Wpm + " كلمة/د" : "—";
            toggle.SetAction(state.Playing ? "pause" : "play", state.Playing ? "إيقاف" : "تشغيل");
            blank.SetAction(state.Blank ? "show" : "black", state.Blank ? "إظهار الشاشة" : "حجب الشاشة");
            bool ready = state.Connected && state.Title.Length != 0;
            foreach (var button in transport)
                button.Enabled = ready && (button != toggle || !state.Blank) &&
                    (button != up || state.Wpm < 240) && (button != down || state.Wpm > 60);
        }

        private void Restore()
        {
            Show();
            WindowState = FormWindowState.Normal;
            Activate();
        }

        private void OpenMadar(long generation)
        {
            if (picker != null) { picker.Activate(); return; }
            var state = controller.Read();
            if (!state.Connected || state.Generation != generation) { Sync(); return; }
            Restore();
            using (picker = new MadarPicker(client, controller, generation))
            {
                try { picker.ShowDialog(this); }
                finally { picker = null; }
            }
            if (exiting) Close();
        }

        private void ExitProgram()
        {
            exiting = true;
            if (picker != null) picker.Close();
            else Close();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!exiting && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
            }
            base.OnFormClosing(e);
        }

        private void OpenPage()
        {
            if (controller.Read().Connected && MessageBox.Show(this,
                "هناك صفحة متصلة. فتح صفحة جديدة ينقل التحكم إليها، وستحتاج إلى فتح النص من جديد. هل تريد المتابعة؟",
                Text, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2,
                MessageBoxOptions.RightAlign | MessageBoxOptions.RtlReading) != DialogResult.Yes) return;
            try { using (Process.Start(new ProcessStartInfo(host.Url) { UseShellExecute = true })) { } }
            catch (Win32Exception) { status.Text = "تعذّر فتح المتصفح الافتراضي"; }
            catch (InvalidOperationException) { status.Text = "تعذّر فتح المتصفح الافتراضي"; }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                refresh.Dispose();
                tray.Visible = false;
                tray.Dispose();
                menu.Dispose();
                client.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
