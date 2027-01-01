using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;
using MadarStudioSync;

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
        private bool dropping;
        private string dropStatus;
        private DateTime dropUntil;

        private readonly Button language;
        private readonly StudioFollower studio = new StudioFollower();
        private readonly CheckBox follow = new CheckBox { Name = "followStudio" };
        private readonly Button source = new Button { Name = "studioSource" };
        private readonly Label studioStatus;
        private string studioFolder;
        private readonly Label brand;
        private bool english;
        private string T(string label) { return UiText.Get(english, label); }

        internal ControlWindow(LocalHost server, Controller state)
        {
            host = server;
            StudioHelp.Attach(this, () => english,
                "افتح صفحة التحكم وجهّز نص الجلسة وراجع شاشة المذيع.\r\n" +
                "في الوضع الآلي خارج الحقول تبدّل المسافة بين التشغيل والتوقف. يضبط السهمان السرعة. يفتح F ملء الشاشة.\r\n" +
                "إغلاق النافذة يخفيها. اختر إنهاء من شريط المهام قبل التحديث.",
                "Open the controller page, load a script and check the presenter display.\r\n" +
                "In automatic mode outside text fields use Space to pause or resume and Up or Down to adjust speed. F toggles full screen.\r\n" +
                "Close hides the window. Exit from the tray before updating.");
            controller = state;
            Text = "ملقّن مدار";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            Font = new Font("Segoe UI", 11, FontStyle.Regular);
            BackColor = Color.FromArgb(11, 19, 30);
            ForeColor = Color.FromArgb(244, 248, 252);
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96, 96);
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(442, 506);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            RightToLeft = RightToLeft.Yes;
            DoubleBuffered = true;
            AllowDrop = true;
            DragEnter += delegate(object sender, DragEventArgs e) {
                e.Effect = CanDrop() && DropPath(e.Data) != null ? DragDropEffects.Copy : DragDropEffects.None;
            };
            DragDrop += ReceiveDrop;

            brand = Caption("ملقّن مدار", 255, 9, 171, 37, ForeColor);
            brand.Font = new Font(Font.FontFamily, 14, FontStyle.Bold);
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
            Add("quit", "إنهاء", 16, 370, 97, 40);
            language = new Button { Name = "language", Text = "English", AccessibleName = "English",
                Bounds = new Rectangle(121, 370, 96, 40), FlatStyle = FlatStyle.Flat, Cursor = Cursors.Hand,
                ForeColor = Accent, BackColor = Color.FromArgb(22, 34, 48) };
            Controls.Add(language);
            language.Click += delegate {
                if (host.SwitchLanguage()) Sync();
                else status.Text = T("تعذّر حفظ اللغة");
            };
            studioFolder = StudioOptions.Read(host.PreferencesDirectory);
            source.Bounds = new Rectangle(225,420,201,40);
            source.FlatStyle = FlatStyle.Flat;
            source.BackColor = language.BackColor;
            source.ForeColor = Accent;
            follow.Bounds = new Rectangle(16,420,201,40);
            studioStatus = Caption("",16,463,410,30,Muted);
            studioStatus.AutoEllipsis = true;
            Controls.AddRange(new Control[] {source,follow});
            StudioLabels();
            source.Click += delegate {
                using (var dialog = new StudioOptions(host.PreferencesDirectory,studioFolder,english)) {
                    if (dialog.ShowDialog(this) != DialogResult.OK) return;
                    follow.Checked = false;
                    studioFolder = dialog.Choice;
                    StudioLabels();
                }
            };
            follow.CheckedChanged += delegate {
                controller.Follow(null);
                studio.Configure(!follow.Checked ? null : studioFolder == StudioOptions.Local ? StudioFollower.LocalDirectory : studioFolder);
                if (follow.Checked) controller.Follow(studio);
                source.Enabled = !follow.Checked;
                StudioStatus(null);
            };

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

        private void StudioLabels()
        {
            source.Text = studioFolder == "" ? T("ربط التشغيل…") : studioFolder == StudioOptions.Local ?
                T("هذا الكمبيوتر…") : T("مجلّد مشترك…");
            follow.Text = T("متابعة الفقرات");
            follow.Enabled = studioFolder != "";
            StudioStatus(shown);
        }

        private void StudioStatus(Status state)
        {
            string text = "الربط معطّل";
            if (follow.Checked) {
                switch (state == null ? null : state.Studio) {
                    case "ready": text = "متصل · بانتظار الفقرة التالية"; break;
                    case "manual": text = "يدوي · ابدأ القراءة الآلية للمتابعة"; break;
                    case "script": text = "افتح نشرة مطابقة بمعرّفات الفقرات"; break;
                    case "story": text = "الفقرة غير موجودة في النسخة الحالية"; break;
                    case "waiting": text = "متصل · بانتظار بدء التشغيل"; break;
                    default: text = "بانتظار اتصال التشغيل"; break;
                }
            } else if (studioFolder != "") text = "تحكّم يدوي · المتابعة متوقفة";
            studioStatus.Text = T(text);
            studioStatus.ForeColor = !follow.Checked ? Muted :
                state != null && (state.Studio == "ready" || state.Studio == "waiting") ? Accent : Amber;
        }

        private bool CanDrop()
        {
            return !dropping && !checking && !exiting && picker == null && shown != null &&
                shown.Connected && !shown.Playing;
        }

        internal static string DropPath(IDataObject data)
        {
            var paths = data == null ? null : data.GetData(DataFormats.FileDrop, false) as string[];
            if (paths == null || paths.Length != 1 || String.IsNullOrEmpty(paths[0])) return null;
            var path = paths[0];
            if (path.Length < 4 || path[1] != ':' || path[2] != '\\' || path.IndexOf(':',2) >= 0) return null;
            return path.EndsWith(".txt", StringComparison.OrdinalIgnoreCase) ||
                path.EndsWith(".json", StringComparison.OrdinalIgnoreCase) ? path : null;
        }

        internal bool QueueDroppedFile(string path, long generation)
        {
            try
            {
                var state = controller.Read();
                if (!state.Connected || state.Playing || generation != state.Generation ||
                    new DriveInfo(path.Substring(0,3)).DriveType == DriveType.Network) return false;
                using (var reader = new BinaryReader(File.Open(path,FileMode.Open,FileAccess.Read,FileShare.Read)))
                {
                    long length = reader.BaseStream.Length;
                    if (length <= 0 || length > 4 * 1024 * 1024) return false;
                    var bytes = reader.ReadBytes((int)length);
                    return bytes.Length == length && controller.EnqueueReview(Path.GetFileName(path),bytes,generation);
                }
            }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
            catch (ArgumentException) { return false; }
            catch (System.Security.SecurityException) { return false; }
            catch (NotSupportedException) { return false; }
        }

        private async void ReceiveDrop(object sender, DragEventArgs args)
        {
            var path = DropPath(args.Data);
            if (path == null || !CanDrop()) return;
            long generation = shown.Generation;
            dropping = true;
            bool queued;
            try { queued = await Task.Run(() => QueueDroppedFile(path,generation)); }
            finally { dropping = false; }
            if (IsDisposed || exiting) return;
            dropStatus = queued ? "راجع الملف في الكنترول" : "تعذّر فتح الملف";
            dropUntil = DateTime.UtcNow.AddSeconds(4);
            shown = null;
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
                        if (!controller.Enqueue(button.Action, shown.Generation, shown.ScriptId)) Sync();
                        break;
                }
            };
            if (action != "web" && action != "tray" && action != "quit" && action != "madar" && action != "refreshUpcoming") transport.Add(button);
            Controls.Add(button);
            return button;
        }

        private void ApplyLanguage()
        {
            english = !english;
            SuspendLayout();
            RightToLeft = menu.RightToLeft = english ? RightToLeft.No : RightToLeft.Yes;
            foreach (Control item in Controls) item.Left = ClientSize.Width - item.Right;
            Text = brand.Text = tray.Text = T("ملقّن مدار");
            language.Text = language.AccessibleName = english ? "العربية" : "English";
            menu.Items[0].Text = T("إظهار ملقّن مدار");
            menu.Items[1].Text = T("فتح صفحة التحكم");
            menu.Items[2].Text = T("إنهاء");
            FixedLabel("prev", "السابق");
            FixedLabel("restart", "البداية");
            FixedLabel("next", "التالي");
            FixedLabel("fontUp", "تكبير الخط");
            FixedLabel("fontDown", "تصغير الخط");
            FixedLabel("madar", "فتح من مدار");
            FixedLabel("web", "فتح صفحة التحكم");
            FixedLabel("tray", "تصغير للدرج");
            FixedLabel("quit", "إنهاء");
            StudioLabels();
            shown = null;
            ResumeLayout();
        }

        private void FixedLabel(string name, string label)
        {
            ((CommandButton)Controls[name]).SetAction(name, T(label));
        }

        internal void Sync()
        {
            if (english != (host.Language == "en")) ApplyLanguage();
            var state = controller.Read();
            if (!checking && controller.TakePickerRequest(state.Generation))
            {
                OpenMadar(state.Generation);
                return;
            }
            if (dropStatus != null && (state.Playing || !state.Connected || DateTime.UtcNow >= dropUntil))
            {
                dropStatus = null;
                shown = null;
            }
            if (state == shown) return;
            shown = state;
            StudioStatus(state);
            madar.Enabled = state.Connected && !checking;
            var link = controller.LinkedBulletin(state.Generation);
            updateCopy.Enabled = link != null && client.SignedIn && !checking;
            updateCopy.SetAction("refreshUpcoming", checking ? T("جارٍ جلب الأخبار التالية…") :
                checkMessage.Length > 0 ? T(checkMessage) : T("تحديث الأخبار التالية"));
            status.ForeColor = !state.Connected ? Muted : state.Blank ? Amber : Accent;
            status.Text = !state.Connected ? T("بانتظار صفحة التحكم") :
                (state.Playing ? T("قيد القراءة") : T("متوقف")) + (state.Blank ? T(" · الشاشة محجوبة") : T(" · متصل"));
            if (dropStatus != null && !state.Blank) status.Text = T(dropStatus);
            title.Text = !state.Connected ? T("افتح صفحة التحكم للاتصال") :
                state.Title.Length == 0 ? T("بانتظار نص المذيع") : state.Title;
            speed.Text = !state.Connected ? "—" : state.Manual ? T("سطر بسطر") : state.Wpm + T(" كلمة/د");
            mode.SetAction(state.Manual ? "auto" : "manual", state.Manual ? T("قراءة يدوية") : T("قراءة آلية"));
            mode.AccessibleName = state.Manual ? T("تبديل إلى القراءة الآلية") : T("تبديل إلى القراءة اليدوية");
            down.SetAction(state.Manual ? "lineUp" : "slower", state.Manual ? T("أعلى") : T("إبطاء"));
            up.SetAction(state.Manual ? "lineDown" : "faster", state.Manual ? T("أسفل") : T("تسريع"));
            if (state.Manual) toggle.SetAction("lineDown", T("سطر تالٍ"));
            else toggle.SetAction(state.Playing ? "pause" : "play", state.Playing ? T("إيقاف") : T("تشغيل"));
            blank.SetAction(state.Blank ? "show" : "black", state.Blank ? T("إظهار الشاشة") : T("حجب الشاشة"));
            bool ready = state.Connected && state.Title.Length != 0;
            foreach (var button in transport)
            {
                bool allowed = ready && (!state.Loading || (button == blank && !state.Blank));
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
            using (picker = new MadarPicker(client, controller, generation, english))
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
                T("هناك صفحة متصلة. فتح صفحة جديدة ينقل التحكم إليها، وستحتاج إلى فتح النص من جديد. هل تريد المتابعة؟"),
                Text, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2,
                english ? 0 : MessageBoxOptions.RightAlign | MessageBoxOptions.RtlReading) != DialogResult.Yes) return;
            try { using (Process.Start(new ProcessStartInfo(host.Url) { UseShellExecute = true })) { } }
            catch (Win32Exception) { status.Text = T("تعذّر فتح المتصفح الافتراضي"); }
            catch (InvalidOperationException) { status.Text = T("تعذّر فتح المتصفح الافتراضي"); }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                refresh.Dispose();
                controller.Follow(null);
                studio.Dispose();
                tray.Visible = false;
                tray.Dispose();
                menu.Dispose();
                client.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
