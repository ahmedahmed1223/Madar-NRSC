using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Threading.Tasks;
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
        private readonly CommandButton toggle, blank, up, down, mode, fontUp, fontDown, madar;
        private readonly CommandButton updateCopy;
        private bool checking;
        private string checkMessage = "";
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
            ClientSize = new Size(442, 426);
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

            mode = Add("mode", "قراءة آلية", 283, 221, 143, 43);
            fontUp = Add("fontUp", "تكبير الخط", 150, 221, 125, 43);
            fontDown = Add("fontDown", "تصغير الخط", 16, 221, 126, 43);

            madar = Add("madar", "فتح من مدار", 225, 273, 201, 42);
            Add("web", "فتح صفحة التحكم", 16, 273, 201, 42);
            updateCopy = Add("refreshUpcoming", "تحديث الأخبار التالية", 16, 323, 410, 40);
            Add("tray", "تصغير للدرج", 225, 370, 201, 40);
            Add("quit", "إنهاء", 16, 370, 201, 40);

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
                    case "refreshUpcoming": RefreshUpcoming(); break;
                    default:
                        if (!controller.Enqueue(button.Action, shown.Generation)) Sync();
                        break;
                }
            };
            if (action != "web" && action != "tray" && action != "quit" && action != "madar" && action != "refreshUpcoming") transport.Add(button);
            Controls.Add(button);
            return button;
        }

        internal void Sync()
        {
            var state = controller.Read();
            if (!checking && controller.TakePickerRequest(state.Generation))
            {
                OpenMadar(state.Generation);
                return;
            }
            if (state == shown) return;
            shown = state;
            madar.Enabled = state.Connected && !checking;
            var link = controller.LinkedBulletin(state.Generation);
            updateCopy.Enabled = link != null && client.SignedIn && !checking;
            updateCopy.SetAction("refreshUpcoming", checking ? "جارٍ جلب الأخبار التالية…" :
                checkMessage.Length > 0 ? checkMessage : "تحديث الأخبار التالية");
            status.ForeColor = !state.Connected ? Muted : state.Blank ? Amber : Accent;
            status.Text = !state.Connected ? "بانتظار صفحة التحكم" :
                (state.Playing ? "قيد القراءة" : "متوقف") + (state.Blank ? " · الشاشة محجوبة" : " · متصل");
            title.Text = !state.Connected ? "افتح صفحة التحكم للاتصال" :
                state.Title.Length == 0 ? "بانتظار نص المذيع" : state.Title;
            speed.Text = !state.Connected ? "—" : state.Manual ? "سطر بسطر" : state.Wpm + " كلمة/د";
            mode.SetAction(state.Manual ? "auto" : "manual", state.Manual ? "قراءة يدوية" : "قراءة آلية");
            mode.AccessibleName = state.Manual ? "تبديل إلى القراءة الآلية" : "تبديل إلى القراءة اليدوية";
            down.SetAction(state.Manual ? "lineUp" : "slower", state.Manual ? "أعلى" : "إبطاء");
            up.SetAction(state.Manual ? "lineDown" : "faster", state.Manual ? "أسفل" : "تسريع");
            if (state.Manual) toggle.SetAction("lineDown", "سطر تالٍ");
            else toggle.SetAction(state.Playing ? "pause" : "play", state.Playing ? "إيقاف" : "تشغيل");
            blank.SetAction(state.Blank ? "show" : "black", state.Blank ? "إظهار الشاشة" : "حجب الشاشة");
            bool ready = state.Connected && state.Title.Length != 0;
            foreach (var button in transport)
            {
                bool allowed = ready;
                if (button == toggle) allowed &= !state.Blank;
                if (button == up) allowed &= state.Manual ? !state.Blank : state.Wpm < 240;
                if (button == down) allowed &= state.Manual ? !state.Blank : state.Wpm > 60;
                if (button == mode || button == fontUp || button == fontDown) allowed &= state.SupportsMotion;
                button.Enabled = allowed;
            }
        }

        private async void RefreshUpcoming()
        {
            var generation = shown.Generation;
            var link = controller.LinkedBulletin(generation);
            if (checking || picker != null || link == null || !client.SignedIn) return;
            checking = true;
            checkMessage = "";
            shown = null;
            Sync();
            try {
                var script = await Task.Run(() => client.Script(link.Date, "bulletin", link.Id));
                if (!exiting && !controller.EnqueueRefresh(script, generation, link.Token))
                    checkMessage = "تغيّر الاتصال. راجع النشرة";
            }
            catch (Exception) {
                checkMessage = client.SignedIn ? "تعذّر التحديث · إعادة المحاولة" : "انتهت الجلسة · افتح من مدار";
                if (!client.SignedIn) controller.UnlinkBulletin();
            }
            finally {
                checking = false;
                if (!IsDisposed) {
                    if (exiting) Close();
                    else { shown = null; Sync(); }
                }
            }
        }

        private void Restore()
        {
            Show();
            WindowState = FormWindowState.Normal;
            Activate();
        }

        private void OpenMadar(long generation)
        {
            if (checking) return;
            checkMessage = "";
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
            if (checking) return;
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
