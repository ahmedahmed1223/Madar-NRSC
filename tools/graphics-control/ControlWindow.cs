using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace MadarGraphics
{
    // A local, per-pixel alpha window. Draw into the same premultiplied DIB
    // throughout playback; no screen grabs, chroma key or network transport.
    internal sealed class LocalOutput : Form
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct Header
        {
            public uint Size;
            public int Width, Height;
            public ushort Planes, Bits;
            public uint Compression, Bytes;
            public int XResolution, YResolution;
            public uint Colors, Important;
        }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        private struct Blend { public byte Operation, Flags, Opacity, Alpha; }
        [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
        [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr handle);
        [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr image);
        [DllImport("gdi32.dll")] private static extern IntPtr CreateDIBSection(IntPtr dc, ref Header header, uint usage, out IntPtr data, IntPtr section, uint offset);
        [DllImport("user32.dll")] private static extern bool UpdateLayeredWindow(IntPtr window, IntPtr target, ref Point location,
            ref Size size, IntPtr dc, ref Point origin, uint key, ref Blend blend, uint flags);

        private IntPtr dc, handle, previous;
        private Bitmap buffer;
        private readonly bool movable;
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get
            {
                var p = base.CreateParams;
                // WS_EX_LAYERED | WS_EX_NOACTIVATE; secondary screen is click-through.
                p.ExStyle |= 0x80000 | 0x08000000 | (movable ? 0 : 0x20);
                return p;
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x84 && movable) { m.Result = (IntPtr)2; return; } // drag on visible pixels
            base.WndProc(ref m);
        }

        public LocalOutput(Screen monitor)
        {
            movable = monitor.Primary;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            ShowInTaskbar = false;
            TopMost = true;
            Rectangle area = monitor.WorkingArea;
            Bounds = movable ? new Rectangle(area.X + 12, area.Y + 12, area.Width / 2, area.Height / 2) : monitor.Bounds;
            try
            {
                if (Width < 1 || Height < 1 || (long)Width * Height > 33554432) throw new InvalidOperationException();
                dc = CreateCompatibleDC(IntPtr.Zero);
                var header = new Header { Size = (uint)Marshal.SizeOf(typeof(Header)), Width = Width, Height = -Height, Planes = 1, Bits = 32 };
                IntPtr pixels;
                handle = CreateDIBSection(dc, ref header, 0, out pixels, IntPtr.Zero, 0);
                if (dc == IntPtr.Zero || handle == IntPtr.Zero || pixels == IntPtr.Zero) throw new InvalidOperationException();
                previous = SelectObject(dc, handle);
                if (previous == IntPtr.Zero || previous == (IntPtr)(-1)) throw new InvalidOperationException();
                buffer = new Bitmap(Width, Height, Width * 4, PixelFormat.Format32bppPArgb, pixels);
            }
            catch { Dispose(); throw; }
        }

        public void Present(Action<Graphics, Rectangle, long> draw, long time)
        {
            using (var g = Graphics.FromImage(buffer))
            {
                g.Clear(Color.Transparent);
                draw(g, new Rectangle(0, 0, buffer.Width, buffer.Height), time);
            }
            var point = Location;
            var size = buffer.Size;
            var origin = Point.Empty;
            var blend = new Blend { Opacity = 255, Alpha = 1 };
            if (!UpdateLayeredWindow(Handle, IntPtr.Zero, ref point, ref size, dc, ref origin, 0, ref blend, 2))
                throw new InvalidOperationException();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (buffer != null) { buffer.Dispose(); buffer = null; }
                if (previous != IntPtr.Zero && previous != (IntPtr)(-1)) { SelectObject(dc, previous); previous = IntPtr.Zero; }
                if (handle != IntPtr.Zero) { DeleteObject(handle); handle = IntPtr.Zero; }
                if (dc != IntPtr.Zero) { DeleteDC(dc); dc = IntPtr.Zero; }
            }
            base.Dispose(disposing);
        }
    }

    public sealed class ControlWindow : Form
    {
        private static readonly Color Ink = Color.FromArgb(24, 42, 62);
        private static readonly Color Signal = Color.FromArgb(39, 87, 150);
        private static readonly Color Paper = Color.FromArgb(243, 246, 249);
        private readonly ComboBox stories = Choice("اختيار الخبر"), screens = Choice("شاشة البروفة");
        private readonly ListView cues = new ListView();
        private readonly Label heading = Caption("بروفة الجرافيك في مدار");
        private readonly Label status = Caption("استلم النشرة من مدار أو افتح ملف بروفة محفوظًا.");
        private readonly Button receive = Action("استلام من مدار");
        private readonly Label counter = Caption("00:00.0");
        private readonly Label previewTitle = Caption("معاينة محلية");
        private readonly Button previous = Action("السابق   ‎Ctrl+↑"), next = Action("التالي   ‎Ctrl+↓");
        private readonly Label upcoming = Caption("");
        private readonly PlaybackTrack progress = new PlaybackTrack();
        private readonly ImageList rowSpacing = new ImageList { ImageSize = new Size(1, 34) };
        private readonly Button start = Action("تشغيل المحدد"), sequence = Action("تشغيل تتابع الخبر");
        private readonly Button stop = Action("إيقاف  Esc"), open = Action("فتح ملف البروفة");
        private readonly Surface preview = new Surface();
        private readonly Stopwatch watch = new Stopwatch();
        private readonly Timer timer = new Timer { Interval = 33 };
        private readonly List<Cue> playing = new List<Cue>();
        private readonly Screen[] displays = Screen.AllScreens;
        private MadarGraphics.Show show;
        private LocalOutput output;
        private bool timed, loading;
        private long endTime, nextTransition;

        private sealed class Surface : Panel
        {
            public Surface() { DoubleBuffered = true; ResizeRedraw = true; BackColor = Ink; Dock = DockStyle.Fill; }
        }

        private sealed class PlaybackTrack : Panel
        {
            private int value;
            public PlaybackTrack()
            {
                DoubleBuffered = ResizeRedraw = true;
                BackColor = Color.FromArgb(210, 220, 232);
                Dock = DockStyle.Fill;
                AccessibleRole = AccessibleRole.ProgressBar;
                AccessibleName = "تقدّم البروفة";
            }
            public void Display(long elapsed, long duration)
            {
                int updated = duration <= 0 || duration == Int64.MaxValue ? 0 : (int)Math.Min(1000, elapsed * 1000 / duration);
                if (value == updated) return;
                value = updated;
                AccessibleDescription = (value / 10) + "%";
                Invalidate();
            }
            protected override void OnPaint(PaintEventArgs e)
            {
                base.OnPaint(e);
                int filled = ClientSize.Width * value / 1000;
                using (var brush = new SolidBrush(Signal))
                    e.Graphics.FillRectangle(brush, ClientSize.Width - filled, 0, filled, ClientSize.Height);
            }
        }

        private static ComboBox Choice(string name)
        {
            return new ComboBox { AccessibleName = name, DropDownStyle = ComboBoxStyle.DropDownList,
                Dock = DockStyle.Fill, BackColor = Color.White, ForeColor = Ink, IntegralHeight = false, DropDownHeight = 280 };
        }

        private static Label Caption(string text)
        {
            return new Label { Text = text, UseMnemonic = false, Dock = DockStyle.Fill, AutoEllipsis = true,
                TextAlign = ContentAlignment.MiddleLeft, ForeColor = Ink };
        }

        private static Button Action(string text)
        {
            var button = new Button { Text = text, Dock = DockStyle.Fill, FlatStyle = FlatStyle.Flat,
                BackColor = Color.White, ForeColor = Ink, Cursor = Cursors.Hand, Margin = new Padding(4) };
            button.FlatAppearance.BorderColor = Color.FromArgb(188, 204, 222);
            return button;
        }

        private static TableLayoutPanel Grid(int[] cols, int[] rows)
        {
            var grid = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = cols.Length, RowCount = rows.Length, Margin = Padding.Empty };
            foreach (int w in cols) grid.ColumnStyles.Add(new ColumnStyle(w > 0 ? SizeType.Absolute : SizeType.Percent, Math.Abs(w)));
            foreach (int h in rows) grid.RowStyles.Add(new RowStyle(h > 0 ? SizeType.Absolute : SizeType.Percent, Math.Abs(h)));
            return grid;
        }

        public ControlWindow()
        {
            Text = "مدار | بروفة الجرافيك المحلية";
            Font = new Font("Segoe UI", 10F);
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96, 96);
            RightToLeft = RightToLeft.Yes;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Paper;
            Padding = new Padding(14);
            MinimumSize = new Size(830, 540);
            Size = new Size(Math.Min(1180, Screen.PrimaryScreen.WorkingArea.Width), Math.Min(750, Screen.PrimaryScreen.WorkingArea.Height));
            KeyPreview = true;

            var body = Grid(new[] { -100 }, new[] { 55, -100, 44, 56, 36 });
            Controls.Add(body);
            var header = Grid(new[] { -100, 155, 155 }, new[] { -100 });
            heading.Font = new Font(Font.FontFamily, 14F, FontStyle.Bold);
            header.Controls.Add(heading, 0, 0);
            header.Controls.Add(receive, 1, 0);
            header.Controls.Add(open, 2, 0);
            body.Controls.Add(header, 0, 0);

            var content = Grid(new[] { 400, -100 }, new[] { -100 });
            body.Controls.Add(content, 0, 1);
            var list = Grid(new[] { -100 }, new[] { 35, 39, -100, 48 });
            list.Padding = new Padding(4, 0, 4, 0);
            content.Controls.Add(list, 0, 0);
            list.Controls.Add(Caption("الخبر وعناصر الجرافيك"), 0, 0);
            list.Controls.Add(stories, 0, 1);
            cues.Dock = DockStyle.Fill;
            cues.View = View.Details;
            cues.HeaderStyle = ColumnHeaderStyle.Nonclickable;
            cues.FullRowSelect = true;
            cues.MultiSelect = false;
            cues.HideSelection = false;
            cues.ShowItemToolTips = true;
            cues.SmallImageList = rowSpacing;
            cues.AccessibleName = "العناصر حسب ترتيب الخبر";
            cues.RightToLeft = RightToLeft.Yes;
            cues.RightToLeftLayout = true;
            cues.BorderStyle = BorderStyle.FixedSingle;
            cues.Columns.Add("المحتوى والقالب", 160);
            cues.Columns.Add("طبقة", 50, HorizontalAlignment.Center);
            cues.Columns.Add("الدخول", 75, HorizontalAlignment.Center);
            cues.Columns.Add("المدة", 79, HorizontalAlignment.Center);
            cues.Resize += delegate {
                int rest = cues.Columns[1].Width + cues.Columns[2].Width + cues.Columns[3].Width;
                cues.Columns[0].Width = Math.Max(80, cues.ClientSize.Width - rest - SystemInformation.VerticalScrollBarWidth - 2);
            };
            list.Controls.Add(cues, 0, 2);
            var navigation = Grid(new[] { -50, -50 }, new[] { -100 });
            navigation.Controls.Add(previous, 0, 0);
            navigation.Controls.Add(next, 1, 0);
            list.Controls.Add(navigation, 0, 3);

            var stage = Grid(new[] { -100 }, new[] { 42, -100, 12, 32 });
            content.Controls.Add(stage, 1, 0);
            var strip = Grid(new[] { -100, 100 }, new[] { -100 });
            previewTitle.Font = new Font(Font, FontStyle.Bold);
            strip.Controls.Add(previewTitle, 0, 0);
            counter.RightToLeft = RightToLeft.No;
            counter.TextAlign = ContentAlignment.MiddleCenter;
            counter.Font = new Font("Consolas", 12F, FontStyle.Bold);
            strip.Controls.Add(counter, 1, 0);
            stage.Controls.Add(strip, 0, 0);
            preview.AccessibleName = "معاينة الجرافيك";
            preview.Paint += PaintPreview;
            stage.Controls.Add(preview, 0, 1);
            stage.Controls.Add(progress, 0, 2);
            upcoming.ForeColor = Signal;
            stage.Controls.Add(upcoming, 0, 3);

            var destination = Grid(new[] { 123, -100, 245 }, new[] { -100 });
            destination.Padding = new Padding(0, 6, 0, 0);
            destination.Controls.Add(Caption("مكان العرض"), 0, 0);
            screens.Items.Add("داخل المعاينة فقط");
            for (int i = 0; i < displays.Length; ++i)
            {
                Rectangle rect = displays[i].Bounds;
                screens.Items.Add("شاشة " + (i + 1) + " · " + rect.Width + " × " + rect.Height +
                    (displays[i].Primary ? " · نافذة شفافة صغيرة" : " · شفافة بملء الشاشة"));
            }
            screens.SelectedIndex = 0;
            destination.Controls.Add(screens, 1, 0);
            destination.Controls.Add(Caption("بروفة محلية فقط · لا اتصال بالبث"), 2, 0);
            body.Controls.Add(destination, 0, 2);
            var transport = Grid(new[] { -34, -33, -33 }, new[] { -100 });
            start.BackColor = Signal;
            start.ForeColor = Color.White;
            stop.Font = new Font(Font, FontStyle.Bold);
            transport.Controls.Add(start, 0, 0);
            transport.Controls.Add(sequence, 1, 0);
            transport.Controls.Add(stop, 2, 0);
            body.Controls.Add(transport, 0, 3);
            body.Controls.Add(status, 0, 4);

            open.Click += delegate { OpenFile(); };
            receive.Click += delegate {
                using (var dialog = new TransferDialog())
                    if (dialog.ShowDialog(this) == DialogResult.OK) LoadShow(dialog.Result);
            };
            stories.SelectedIndexChanged += delegate { if (!loading) ListStory(); };
            cues.SelectedIndexChanged += delegate { if (!loading && !watch.IsRunning) RefreshControls(); };
            previous.Click += delegate { SelectCue(SelectedIndex - 1); };
            next.Click += delegate { SelectCue(SelectedIndex + 1); };
            start.Click += delegate { BeginPlayback(false); };
            sequence.Click += delegate { BeginPlayback(true); };
            stop.Click += delegate { StopPlayback("توقفت البروفة وأُغلقت نافذة العرض."); };
            timer.Tick += delegate { TickPlayback(); };
            RefreshControls();
        }

        private Story CurrentStory { get { return show == null || stories.SelectedIndex < 0 ? null : show.Stories[stories.SelectedIndex]; } }
        private int SelectedIndex { get { return cues.SelectedIndices.Count == 0 ? -1 : cues.SelectedIndices[0]; } }
        private Cue Selected { get { return CurrentStory == null || SelectedIndex < 0 ? null : CurrentStory.Cues[SelectedIndex]; } }

        private static string TimeLabel(long ms)
        {
            return String.Format(System.Globalization.CultureInfo.InvariantCulture, "{0:00}:{1:00}.{2}", ms / 60000, ms / 1000 % 60, ms / 100 % 10);
        }

        private static string CueName(Cue cue)
        {
            if (cue.Values == null || cue.Values.Count == 0) return cue.Title;
            var parts = new List<string>();
            foreach (string text in cue.Values.Values)
                if (!String.IsNullOrWhiteSpace(text)) parts.Add(text.Trim());
            return parts.Count == 0 ? cue.Title : String.Join(" · ", parts) + "  /  " + cue.Title;
        }

        private static string ShortCueName(Cue cue)
        {
            string label = CueName(cue);
            if (label.Length <= 120) return label;
            return label.Substring(0, Char.IsHighSurrogate(label[119]) ? 119 : 120) + "…";
        }

        private void OpenFile()
        {
            using (var dialog = new OpenFileDialog { Title = "فتح بروفة مدار", Filter = "ملف مدار (*.madar.json)|*.madar.json", RestoreDirectory = true })
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                try { LoadShow(MadarGraphics.Show.Read(dialog.FileName)); }
                catch (Exception) { MessageBox.Show(this, "تعذّرت قراءة البروفة. اختر ملفًا صالحًا مصدّرًا من مدار.", Text, MessageBoxButtons.OK, MessageBoxIcon.Warning); }
            }
        }

        public void LoadShow(MadarGraphics.Show value)
        {
            if (value == null || value.Stories == null || value.Stories.Count == 0) throw new ArgumentException("لا توجد أخبار في البروفة.");
            StopPlayback("");
            loading = true;
            try
            {
                show = value;
                heading.Text = "مدار   /   " + value.Title;
                stories.Items.Clear();
                foreach (Story story in value.Stories) stories.Items.Add(story.Title);
                stories.SelectedIndex = 0;
            }
            finally { loading = false; }
            ListStory();
        }

        private void ListStory()
        {
            loading = true;
            cues.BeginUpdate();
            try
            {
                cues.Items.Clear();
                if (CurrentStory != null) foreach (Cue cue in CurrentStory.Cues)
                {
                    string name = CueName(cue);
                    var item = new ListViewItem(new[] { name, cue.Layer.ToString(), cue.Start < 0 ? "يدوي" : TimeLabel(cue.Start),
                        cue.Duration == 0 ? "مستمر" : TimeLabel(cue.Duration) });
                    item.ToolTipText = name;
                    item.Tag = name;
                    item.ForeColor = Ink;
                    item.BackColor = cues.Items.Count % 2 == 0 ? Color.White : Paper;
                    cues.Items.Add(item);
                }
            }
            finally { cues.EndUpdate(); loading = false; }
            if (cues.Items.Count > 0) SelectCue(0);
            else RefreshControls();
        }

        private void SelectCue(int index)
        {
            if (watch.IsRunning || index < 0 || index >= cues.Items.Count) return;
            cues.Items[index].Selected = true;
            cues.Items[index].Focused = true;
            cues.Items[index].EnsureVisible();
            RefreshControls();
        }

        private void RefreshControls()
        {
            bool idle = !watch.IsRunning;
            receive.Enabled = open.Enabled = screens.Enabled = cues.Enabled = idle;
            stories.Enabled = idle && show != null;
            previous.Enabled = idle && SelectedIndex > 0;
            next.Enabled = idle && SelectedIndex >= 0 && SelectedIndex + 1 < cues.Items.Count;
            start.Enabled = idle && Selected != null;
            sequence.Enabled = idle && CurrentStory != null && CurrentStory.Cues.Exists(c => c.Start >= 0);
            stop.Enabled = !idle;
            if (idle)
            {
                progress.Display(0, 0);
                counter.Text = TimeLabel(0);
                previewTitle.Text = Selected == null ? "معاينة محلية" :
                    "معاينة " + (SelectedIndex + 1) + " من " + cues.Items.Count + " · " + ShortCueName(Selected);
                upcoming.Text = Selected == null ? "" : next.Enabled ?
                    "التالي في القائمة · " + ShortCueName(CurrentStory.Cues[SelectedIndex + 1]) : "آخر عنصر في القائمة";
                if (show != null) status.Text = Selected == null ? "لا يوجد عنصر محدد." :
                    "الطبقة " + Selected.Layer + "  ·  " + (Selected.Duration > 0 ? "مدة العرض " + TimeLabel(Selected.Duration) : "يستمر حتى الإيقاف") +
                    "  ·  التتابع يشغّل العناصر المؤقّتة فقط.";
            }
            preview.Invalidate();
        }

        private void BeginPlayback(bool all)
        {
            if (watch.IsRunning || CurrentStory == null || (!all && Selected == null)) return;
            var batch = all ? CurrentStory.Cues.FindAll(c => c.Start >= 0) : new List<Cue> { Selected };
            if (batch.Count == 0) return;
            string message = (all ? "تشغيل العناصر المؤقّتة في «" + CurrentStory.Title + "»" :
                "تشغيل العنصر " + (SelectedIndex + 1) + " «" + ShortCueName(Selected) + "» فورًا") +
                " على " + screens.Text + "؟\nهذه بروفة محلية. اضغط Esc لإيقافها.";
            if (MessageBox.Show(this, message, "تأكيد البروفة المحلية", MessageBoxButtons.OKCancel,
                MessageBoxIcon.Question, MessageBoxDefaultButton.Button2, MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign) != DialogResult.OK) return;
            try
            {
                timed = all;
                playing.AddRange(batch);
                playing.Sort((a, b) => a.Layer.CompareTo(b.Layer));
                endTime = 0;
                foreach (Cue cue in playing)
                    endTime = cue.Duration == 0 ? Int64.MaxValue : Math.Max(endTime, (long)(all ? cue.Start : 0) + cue.Duration);
                if (screens.SelectedIndex > 0)
                {
                    output = new LocalOutput(displays[screens.SelectedIndex - 1]);
                    output.Show(this);
                }
                nextTransition = 0;
                status.Text = "البروفة تعمل · " + screens.Text + " · Esc للإيقاف";
                watch.Restart();
                RefreshControls();
                stop.Focus();
                timer.Start();
                TickPlayback();
            }
            catch (Exception) { FailedPlayback(); }
        }

        private void PaintPreview(object sender, PaintEventArgs e)
        {
            try
            {
                if (watch.IsRunning) DrawBatch(e.Graphics, preview.ClientRectangle, watch.ElapsedMilliseconds);
                else if (Selected != null) Renderer.Draw(e.Graphics, preview.ClientRectangle, Selected.Doc, Selected.Values, 1000);
                else TextRenderer.DrawText(e.Graphics, "اختر عنصرًا لمعاينته", Font, preview.ClientRectangle, Color.White,
                    TextFormatFlags.VerticalCenter | TextFormatFlags.HorizontalCenter | TextFormatFlags.RightToLeft);
            }
            catch (Exception)
            {
                if (watch.IsRunning) FailedPlayback();
                else status.Text = "تعذّرت معاينة العنصر. تحقّق من القالب.";
            }
        }

        private void DrawBatch(Graphics g, Rectangle rect, long ms)
        {
            foreach (Cue cue in playing)
            {
                long elapsed = ms - (timed ? cue.Start : 0);
                if (elapsed >= 0 && (cue.Duration == 0 || elapsed < cue.Duration))
                    Renderer.Draw(g, rect, cue.Doc, cue.Values, elapsed);
            }
        }

        // The story list is editorial order. During playback the next cue
        // follows its clock instead, including overlaps and gaps between cues.
        private void DescribePlayback(long ms)
        {
            nextTransition = endTime;
            var visible = new List<string>();
            Cue following = null;
            int focus = -1;
            for (int i = 0; i < CurrentStory.Cues.Count; ++i)
            {
                Cue cue = CurrentStory.Cues[i];
                if (timed ? cue.Start < 0 : cue != Selected) continue;
                long begins = timed ? cue.Start : 0;
                long ends = cue.Duration == 0 ? Int64.MaxValue : begins + cue.Duration;
                bool active = begins <= ms && ms < ends;
                var row = cues.Items[i];
                string name = (string)row.Tag;
                string label = active ? "الآن · " + name : name;
                if (row.Text != label) row.Text = label;
                if (active)
                {
                    if (focus < 0) focus = i;
                    visible.Add(ShortCueName(cue));
                    nextTransition = Math.Min(nextTransition, ends);
                }
                if (begins > ms && (following == null || begins < following.Start))
                {
                    following = cue;
                    nextTransition = Math.Min(nextTransition, begins);
                }
            }
            if (focus >= 0) cues.Items[focus].EnsureVisible();
            previewTitle.Text = visible.Count == 0 ? "انتظار دخول العنصر" :
                "الآن · " + (visible.Count > 1 ? "(" + visible.Count + ") " : "") + String.Join("  +  ", visible);
            upcoming.Text = following != null ? "التالي عند ‎" + TimeLabel(following.Start) + " · " + ShortCueName(following) :
                endTime == Int64.MaxValue ? "يستمر حتى الإيقاف" : "تنتهي البروفة عند ‎" + TimeLabel(endTime);
        }

        private void TickPlayback()
        {
            if (!watch.IsRunning) return;
            long ms = watch.ElapsedMilliseconds;
            if (ms >= endTime) { StopPlayback("انتهت البروفة المحلية."); return; }
            try
            {
                counter.Text = TimeLabel(ms);
                progress.Display(ms, endTime);
                if (ms >= nextTransition) DescribePlayback(ms);
                if (output != null) output.Present(DrawBatch, ms);
                preview.Invalidate();
            }
            catch (Exception) { FailedPlayback(); }
        }

        private void FailedPlayback() { StopPlayback("تعذّر عرض البروفة. تحقّق من الملف والشاشة المختارة."); }

        private void StopPlayback(string reason)
        {
            timer.Stop();
            watch.Reset();
            if (output != null) { output.Dispose(); output = null; }
            foreach (ListViewItem item in cues.Items)
                if (item.Text != (string)item.Tag) item.Text = (string)item.Tag;
            playing.Clear();
            RefreshControls();
            status.Text = reason;
        }

        protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
        {
            if (keyData == Keys.Escape && watch.IsRunning) { StopPlayback("توقفت البروفة المحلية."); return true; }
            if (!watch.IsRunning && !stories.DroppedDown && !screens.DroppedDown &&
                (keyData == (Keys.Control | Keys.Down) || keyData == (Keys.Control | Keys.Up)))
            {
                SelectCue(SelectedIndex + (keyData == (Keys.Control | Keys.Down) ? 1 : -1));
                return true;
            }
            return base.ProcessCmdKey(ref msg, keyData);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) { timer.Dispose(); rowSpacing.Dispose(); if (output != null) output.Dispose(); }
            base.Dispose(disposing);
        }
    }
}
