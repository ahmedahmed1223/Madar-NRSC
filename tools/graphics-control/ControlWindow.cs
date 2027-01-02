using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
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

        // Keep the same clear-and-draw operation testable without opening a
        // window, acquiring a desktop DC, or calling UpdateLayeredWindow.
        internal static void PaintLayer(Bitmap target, Action<Graphics, Rectangle, long> draw, long time)
        {
            using (var g = Graphics.FromImage(target))
            {
                g.Clear(Color.FromArgb(0));
                draw(g, new Rectangle(0, 0, target.Width, target.Height), time);
            }
        }

        public void Present(Action<Graphics, Rectangle, long> draw, long time)
        {
            PaintLayer(buffer,draw,time);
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

    public sealed partial class ControlWindow : Form
    {
        private sealed class Entry
        {
            public Story Story;
            public Cue Cue;
            public int Number;
            public int DisplayNumber;
            private string searchLabel;
            public override string ToString() { return searchLabel ?? (searchLabel=Story.Title + " · " + LabelOf(Cue)); }
        }

        private sealed class Run
        {
            public Cue Cue;
            public Dictionary<string,string> Values;
            public long Begin, End;
            public LoopRange Loop;
            public long ExitAt = -1, UnscheduledEnd;
            public bool Hidden;
            public bool Priority;
            public bool Exiting(long now) { return ExitAt >= 0 && now >= ExitAt; }
            public bool Current(long now) { return Begin <= now && now < End; }
            public Run Copy() { return (Run)MemberwiseClone(); }
            public void Draw(Graphics graphics, Rectangle bounds, long ms)
            {
                if (!Visible(ms)) return;
                bool exiting = Exiting(ms);
                long phase = (exiting ? ExitAt : ms) - Begin;
                Renderer.DrawPhase(graphics, bounds, Cue.Doc, Values, Loop == null ? phase : Loop.At(phase),
                    exiting ? ms - ExitAt : -1);
            }
            public bool Visible(long now) { return !Hidden && Current(now); }
        }

        private readonly List<Entry> entries = new List<Entry>();
        private readonly List<Run> running = new List<Run>();
        private readonly HashSet<Cue> completed = new HashSet<Cue>();
        private readonly Screen[] displays = Screen.AllScreens;
        private readonly Stopwatch clock = new Stopwatch(), previewClock = new Stopwatch();
        private readonly Timer timer = new Timer { Interval = 33 };
        private readonly Timer refresh = new Timer { Interval = 10000 };
        private readonly Timer wallTime = new Timer { Interval = 1000 };
        private bool timed, loading;
        private Dictionary<string,string> draft;
        private long nextTransition;
        private LocalOutput output;
        private FollowSession session;
        private Task revocation = Task.FromResult(false);

        private Entry Selection { get { return queue.SelectedItem as Entry; } }
        internal Cue Selected { get { return Selection == null ? null : Selection.Cue; } }
        internal int RunningCount { get { return running.Count; } }
        private bool Allowed { get { return (session == null || session.CanStart) && DeviceAllowsLoaded; } }
        private bool Active { get { return clock.IsRunning; } }

        public ControlWindow() : this(null) {}

        internal ControlWindow(string path) : this(path,Ui.ReadSettings(path)) {}

        private ControlWindow(string path,OperatorPreferences settings)
        {
            Icon=ApplicationIcon;
            devicePath = path;
            options=settings;
            BuildLayout();
            MadarStudioSync.StudioHelp.Attach(this, () => Ui.English,
                "افتح ملف مدار واختر القصة ثم الطبقة. راجع النص في المعاينة وتحقق من مكان العرض قبل الدخول.\r\n" +
                "يغيّر Ctrl مع السهم لأعلى أو لأسفل ترتيب العنصر. يوقف Esc العرض الجاري.\r\n" +
                "قد تبقى النافذة في شريط المهام عند إغلاقها. اختر إنهاء الكنترول من أيقونته بعد إيقاف المخارج.",
                "Open a Madar file. Select a story and a layer. Check the preview and destination before TAKE.\r\n" +
                "Ctrl + Up or Down reorders a cue. Esc stops active playback.\r\n" +
                "Close may hide the controls. Stop outputs before choosing Exit from the tray.");
            SetupOperator();
            SetupModes();
            SetupStudio();
            RememberLabels(this);
            sideTimer.Tick+=delegate { CheckContinuity(); };
            sideTimer.Start();
            ConnectControls();
            SetupPlaylistDrop();
            outputs.Click += delegate { OutputPanel(); };
            playlist.Click += delegate { PlaylistPanel(); };
            outputHealth.Tick += delegate { MonitorOutput(); };
            receive.Click += delegate {
                using (var dialog = new TransferDialog())
                    if (dialog.ShowDialog(this) == DialogResult.OK) LoadShow(dialog.Result, dialog.Session);
            };
            open.Click += delegate {
                using (var dialog = new OpenFileDialog { Title = Ui.T("فتح قوائم تشغيل مدار"), Filter = Ui.T("ملف مدار (*.madar.json)|*.madar.json"), RestoreDirectory = true, Multiselect=true })
                {
                    if (dialog.ShowDialog(this) != DialogResult.OK || !CanChangePlaylist()) return;
                    OpenLocalPlaylists(dialog.FileNames);
                }
            };
            refresh.Tick += async delegate {
                var current = session;
                if (current == null) return;
                await current.Poll();
                if (IsDisposed || session != current) return;
                if (!current.Following) refresh.Stop();
                RefreshControls();
            };
            disconnect.Click += delegate {
                if (session != null) EndFollow();
                else DisableDevice();
                RefreshControls();
            };
            apply.Click += delegate {
                if (session == null) { ReviewIncoming(); return; }
                if (Active || session == null || !session.Apply()) return;
                LoadShow(session.Current, session);
                status.Text = Ui.T("طُبّق التحديث · راجع الخبر والعنصر قبل بدء العرض.");
            };
            queue.SelectedIndexChanged += delegate {
                if (loading) return;
                draft = null;
                previewClock.Reset();
                RefreshControls();
            };
            search.TextChanged += delegate { if (!loading) Filter(); };
            layers.SelectedIndexChanged += delegate { if (!loading) RefreshExit(); };
            previous.Click += delegate { MoveBy(-1); };
            next.Click += delegate { MoveBy(1); };
            replay.Click += delegate { ReplayMotion(); };
            edit.Click += delegate { EditPreview(); };
            take.Click += delegate { BeginPlayback(false); };
            sequence.Click += delegate { BeginPlayback(true); };
            remove.Click += delegate { ExitLayer(); };
            stop.Click += delegate { StopPlayback(Ui.T("توقف التشغيل وأُغلقت نافذة العرض.")); };
            timer.Tick += delegate { TickPlayback(); };
            wallTime.Tick += delegate { now.Text = DateTime.Now.ToString("HH:mm:ss"); ndiReturn.Refresh(feed); };
            now.Text = DateTime.Now.ToString("HH:mm:ss");
            wallTime.Start();
            RefreshControls();
        }

        private void EndFollow()
        {
            refresh.Stop();
            if (session != null && session.Following) revocation = session.Disconnect();
        }

        public void LoadShow(MadarGraphics.Show value) { LoadShow(value, null); }

        internal void LoadShow(MadarGraphics.Show value, FollowSession follow, bool fromDevice=false)
        {
            if (value == null || value.Stories.Count == 0) throw new ArgumentException(Ui.T("لا توجد أخبار في قائمة التشغيل."));
            if (Active || physical) return;
            CaptureCurrentPlaylist();
            var tab=value.FromFile && !fromDevice && follow==null ? RegisterPlaylist(value) : null;
            ActivateShow(value,follow,fromDevice,tab);
        }

        private void ActivateShow(MadarGraphics.Show value,FollowSession follow,bool fromDevice,LocalPlaylist tab)
        {
            CloseSideOutputs();
            if (AutomaticPreview) workMode.SelectedIndex=0;
            currentTab=tab;
            loaded = value;
            Audit("load");
            sourceFingerprint = fromDevice ? device.Profile.Fingerprint : null;
            localSource = tab!=null;
            if (session != follow)
            {
                EndFollow();
                session = follow;
                if (session != null) refresh.Start();
            }
            heading.Text = value.Title;
            completed.Clear();
            entries.Clear();
            var layerNumbers = new SortedSet<int>();
            foreach (var story in value.Stories)
                foreach (var cue in story.Cues)
                {
                    entries.Add(new Entry { Story = story, Cue = cue, Number = entries.Count + 1 });
                    layerNumbers.Add(cue.Layer);
                }
            loading = true;
            RestorePlaylist(tab);
            layers.Items.Clear();
            foreach (int layer in layerNumbers) layers.Items.Insert(0, layer);
            loading = false;
            ShowPlaylistTabs();
            Filter(tab==null ? 0 : tab.Position);
            status.Text = tab!=null && tab.RowStore!=null && tab.RowStore.Unavailable ? CueRowStore.ReadError :
                tab!=null && tab.RowStore!=null && sheets.Count>0 ? Ui.T("استُعيدت جداول البيانات محليًا. راجع الصف المحدّد قبل الدخول.") :
                Ui.T("اختر عنصرًا للمعاينة ثم اضغط دخول لإرساله إلى المخرج المحدّد.");
        }

        private void Filter(int restore=0)
        {
            Entry old = Selection;
            string query = search.Text.Trim();
            var ordered=currentTab==null || currentTab.Order==null ? entries :
                currentTab.Order.ConvertAll(number=>entries[number-1]);
            for (int i=0;i<ordered.Count;i++) ordered[i].DisplayNumber=i+1;
            var matches = query.Length == 0 ? ordered : ordered.FindAll(
                item => item.ToString().IndexOf(query,StringComparison.CurrentCultureIgnoreCase)>=0);
            // Avoid rebuilding the native list when the search only narrows the
            // spelling and the same rows are already visible.
            bool unchanged=queue.Items.Count==matches.Count;
            for(int i=0; unchanged && i<matches.Count; ++i) unchanged=queue.Items[i]==matches[i];
            queue.BeginUpdate();
            loading = true;
            try
            {
                if (!unchanged)
                {
                    queue.Items.Clear();
                    queue.Items.AddRange(matches.ToArray());
                }
                int selected = restore>0 ? matches.FindIndex(item=>item.Number==restore) : old==null ? -1 : matches.IndexOf(old);
                if (matches.Count > 0) queue.SelectedIndex = Math.Max(0, selected);
                QueueLabels();
            }
            finally { loading = false; queue.EndUpdate(); }
            if (old != Selection) draft = null;
            previewClock.Reset();
            RefreshControls();
        }

        private void MoveBy(int step)
        {
            if (FollowingStory || FollowStudio) return;
            int target = queue.SelectedIndex + step;
            if (target >= 0 && target < queue.Items.Count) queue.SelectedIndex = target;
        }

        private static string LabelOf(Cue cue, Dictionary<string,string> values = null, bool full = false)
        {
            values = values ?? cue.Values;
            string text = cue.Title;
            // Resolve missing optional bindings per layer, just as Renderer does.
            foreach (Dictionary<string,object> layer in (System.Collections.IList)cue.Doc["layers"])
            {
                if (!layer.ContainsKey("field")) continue;
                string field = (string)layer["field"], value;
                if (!values.TryGetValue(field,out value)) value = (string)layer["value"];
                text += full ? "\r\n" + (cue.Fields[field].Label ?? field) + "  ·  " + value : " · " + value;
                if (!full && text.Length > 150)
                    return text.Substring(0, Char.IsHighSurrogate(text[149]) ? 149 : 150) + "…";
            }
            return text;
        }

        private static string TimeLabel(long ms)
        {
            return String.Format(System.Globalization.CultureInfo.InvariantCulture, "{0:00}:{1:00}.{2:00}", ms / 60000, ms / 1000 % 60, ms / 10 % 100);
        }

        private void RefreshControls()
        {
            RestorePendingInlineDraft();
            RefreshPlaylistTabs();
            receive.Enabled = playlist.Enabled = !Active && !physical;
            localLibrary.Enabled = !Active && !physical;
            deviceSettings.Enabled = devicePath != null && !Active && !physical;
            screens.Enabled = screens.Visible = !Active && feed == null;
            destination.Text = feed == null ? screens.Text : feed.Name;
            destination.Visible = !screens.Visible;
            previous.Enabled = queue.SelectedIndex > 0;
            next.Enabled = queue.SelectedIndex >= 0 && queue.SelectedIndex + 1 < queue.Items.Count;
            replay.Enabled = Selected != null && !Chasing;
            edit.Enabled = !AutomaticPreview && Selected != null && Selected.Fields.Count > 0;
            bool occupied = Selected != null && running.Exists(r => r.Cue.Layer == Selected.Layer);
            bool readyToPlay = CanPlay;
            bool updating = EditableRun() != null;
            take.Enabled = readyToPlay && Selected != null && !timed && (!occupied || updating);
            take.Text = updating ? Ui.T("تطبيق النص") : occupied ? Ui.T("مشغولة  ") + Selected.Layer : Ui.T("دخول  TAKE");
            RefreshMotion(occupied);
            sequence.Enabled = readyToPlay && !UrgentMode && !Active && draft == null && Selection != null && Selection.Story.Cues.Exists(c => c.Start >= 0);
            stop.Enabled = Active || physical;
            disconnect.Enabled = session != null && session.Following;
            apply.Enabled = !physical && !Active && session != null && session.Pending != null && !session.Offline && !session.Expired;
            RefreshDeviceBar();
            if (session != null)
            {
                connection.Text = Active && session.Pending != null && !session.Offline
                    ? Ui.T("تحديث جاهز · يمكن تطبيقه بعد انتهاء العرض.") : session.Message;
                connection.ForeColor = session.Offline || !session.Following || (!session.CanStart && session.Pending == null) ? Red : Mint;
            }
            previewInfo.Text = Selected == null ? "" : (draft == null ? "" : Ui.T("تعديل محلي · ")) + Ui.T("الطبقة ") + Selected.Layer + "  ·  " + LabelOf(Selected,PreviewValues());
            previewCounter.Text = Selected == null ? "00:00.00" : Selected.Duration == 0 ? Ui.T("مستمر") : TimeLabel(Selected.Duration);
            if (Active) status.Text = timed ? Ui.T("تتابع الخبر يعمل · الإيقاف الشامل باستخدام Esc") :
                updating ? Ui.T("راجع النص في المعاينة ثم اضغط تطبيق النص دون إعادة الدخول.") :
                occupied && running.Exists(r => r.Cue.Layer == Selected.Layer && r.Hidden) ? Ui.T("الطبقة مخفيّة ومشغولة · استخدم ضبط الطبقة لإظهارها أو CUT لإخلائها.") :
                occupied && running.Exists(r => r.Cue == Selected && r.Exiting(clock.ElapsedMilliseconds)) ? Ui.T("جارٍ الخروج من الطبقة.") :
                occupied && running.Exists(r => r.Cue == Selected) ? Ui.T("العنصر معروض · يمكنك تعديل النص ثم تطبيقه.") :
                occupied ? Ui.T("الطبقة مشغولة · أخرجها قبل تشغيل عنصر آخر عليها.") : Ui.T("يمكن إدخال عنصر على طبقة أخرى.");
            RefreshExit();
            RefreshModes();
            UpdateStudio(false);
            queueUp.Enabled=CanSortQueue && queue.SelectedIndex>0;
            queueDown.Enabled=CanSortQueue && queue.SelectedIndex>=0 && queue.SelectedIndex+1<queue.Items.Count;
            DescribeProgram(clock.ElapsedMilliseconds);
            RefreshInlinePreview();
            RefreshDetached();
            queue.Invalidate();
            layers.Invalidate();
            preview.Invalidate();
            program.Invalidate();
        }

        private int ExitTarget()
        {
            return layers.SelectedIndex >= 0 && running.Exists(r => r.Cue.Layer == (int)layers.SelectedItem) ? (int)layers.SelectedItem : -1;
        }

        private void RefreshExit()
        {
            int target = ExitTarget();
            // Avoid transferring a held Space key from CUT to the next button (Stop All).
            if (target < 0 && (remove.Focused || animateOut.Focused || layerTools.Focused)) layers.Focus();
            remove.Enabled = target >= 0;
            remove.Text = target < 0 ? Ui.T("قطع  CUT") : Ui.T("قطع  ") + target + "  CUT";
            var editable = LayerTarget();
            layerTools.Enabled = editable != null;
            animateOut.Enabled = editable != null && !editable.Hidden;
            animateOut.Text = target < 0 ? Ui.T("خروج  OUT") : Ui.T("خروج  ") + target + "  OUT";
        }

        private void ExitLayer()
        {
            int target = ExitTarget();
            if (target < 0) return;
            foreach (Run item in running) if (item.Cue.Layer==target) LogEnd(item,"cut");
            running.RemoveAll(r => r.Cue.Layer == target);
            if (running.Count == 0) StopPlayback(Ui.T("أُخرجت الطبقة ") + target + Ui.T(" من العرض."));
            else { PushScene(); RefreshControls(); TickPlayback(); }
        }

        // Modal dialogs own the keyboard. Forward the first Esc to the same
        // emergency stop used in the main window before cancelling the dialog.
        private sealed class OperatorDialog : Form
        {
            internal bool Emergency;
            private readonly ControlWindow controller;
            internal OperatorDialog(ControlWindow owner) { controller = owner; }
            internal void EmergencyStop()
            {
                Emergency=true;
                if (controller.Active || controller.physical) controller.StopPlayback(Ui.T("أُوقف العرض من نافذة التحكم."));
                DialogResult = DialogResult.Cancel;
            }
            protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
            {
                if (keyData == Keys.Escape) { EmergencyStop(); return true; }
                return base.ProcessCmdKey(ref msg,keyData);
            }
        }

        private Button DialogStop(OperatorDialog dialog)
        {
            var button = Action(Ui.T("إيقاف الكل  Esc"));
            Accent(button,Rgb(0xb23551));
            button.Enabled = Active || physical;
            button.Click += delegate { dialog.EmergencyStop(); };
            return button;
        }

        private void EditPreview()
        {
            if (Selected == null || Selected.Fields.Count == 0) return;
            using (var dialog = new OperatorDialog(this) { Text = Ui.T("نصوص المعاينة المحلية"), StartPosition = FormStartPosition.CenterParent,
                RightToLeft = Ui.Direction, RightToLeftLayout=!Ui.English, Font = Font, BackColor = Ink,
                ClientSize = new Size(580, Math.Min(580, 132 + 52 * Selected.Fields.Count)), MinimizeBox = false, MaximizeBox = false })
            {
                var layout = Grid(new[] { -100 }, new[] { 62,-100,54 });
                dialog.Controls.Add(layout);
                var hint = Caption(Ui.T("التعديل للمعاينة والدخول اليدوي فقط. يبقى في هذه القائمة حتى إعادة تحميلها أو إغلاق البرنامج. لا يغيّر أصل النشرة."));
                layout.Controls.Add(hint,0,0);
                var area = new Panel { Dock = DockStyle.Fill, AutoScroll = true };
                layout.Controls.Add(area,0,1);
                var inputs = new Dictionary<string,TextBox>();
                foreach (var field in Selected.Fields)
                {
                    var row = Grid(new[] { 140,-100 }, new[] { -100 });
                    row.Dock = DockStyle.Top;
                    row.Height = 48;
                    string value;
                    PreviewValues().TryGetValue(field.Key,out value);
                    string label = (field.Value.Label ?? field.Key) + (field.Value.Required ? " *" : Ui.T(" (اختياري)"));
                    var input = new TextBox { Text = value ?? "", AccessibleName = label, MaxLength = 250,
                        Dock = DockStyle.Fill, BackColor = Card, ForeColor = Color.White, Margin = new Padding(6,9,6,0) };
                    inputs.Add(field.Key,input);
                    row.Controls.Add(Caption(label),0,0);
                    row.Controls.Add(input,1,0);
                    area.Controls.Add(row);
                }
                var buttons = Grid(new[] { -27,-26,-19,-28 }, new[] { -100 });
                var save = Action(Ui.T("معاينة التعديل"));
                Accent(save, Signal);
                var reset = Action(Ui.T("استعادة الأصل"));
                reset.DialogResult = DialogResult.Retry;
                var cancel = Action(Ui.T("إلغاء"));
                cancel.DialogResult = DialogResult.Cancel;
                dialog.CancelButton = cancel;
                save.Click += delegate {
                    foreach (var pair in inputs)
                    {
                        var field = Selected.Fields[pair.Key];
                        string value = pair.Value.Text.Trim();
                        if (value.Length == 0 && !field.Required) continue;
                        if (!field.Accepts(value))
                        {
                            hint.ForeColor = Red;
                            hint.Text = Ui.T("راجع ") + pair.Value.AccessibleName + Ui.T(" · الطول من ") + Math.Max(1,field.Min) + Ui.T(" إلى ") + field.Max;
                            pair.Value.Focus();
                            return;
                        }
                    }
                    dialog.DialogResult = DialogResult.OK;
                };
                buttons.Controls.Add(save,0,0);
                buttons.Controls.Add(reset,1,0);
                buttons.Controls.Add(cancel,2,0);
                buttons.Controls.Add(DialogStop(dialog),3,0);
                layout.Controls.Add(buttons,0,2);
                var result = dialog.ShowDialog(this);
                if (result == DialogResult.Retry) draft = null;
                else if (result == DialogResult.OK)
                {
                    draft = new Dictionary<string,string>();
                    foreach (var pair in inputs)
                        if (!String.IsNullOrWhiteSpace(pair.Value.Text)) draft.Add(pair.Key,pair.Value.Text.Trim());
                }
                RefreshControls();
            }
        }

        private bool ConfirmPlayback(string message, string details, bool applyingText = false)
        {
            using (var dialog = new OperatorDialog(this) { Text = Ui.T("مراجعة الدخول إلى الخرج"), StartPosition = FormStartPosition.CenterParent,
                RightToLeft = Ui.Direction, RightToLeftLayout=!Ui.English, Font = Font, BackColor = Ink,
                ClientSize = new Size(640,330), MinimumSize = new Size(540,300), MinimizeBox = false })
            {
                var layout = Grid(new[] { -100 },new[] { 105,-100,54 });
                layout.Padding = new Padding(10);
                dialog.Controls.Add(layout);
                var heading = Caption(message);
                heading.ForeColor = physical ? Red : Pale;
                layout.Controls.Add(heading,0,0);
                var summary = new TextBox { ReadOnly=true, Multiline=true, Dock=DockStyle.Fill, BackColor=Card,
                    ScrollBars=ScrollBars.Vertical, ForeColor=Color.White, AccessibleName=Ui.T("محتوى الخرج"), Text=details };
                layout.Controls.Add(summary,0,1);
                var buttons = Grid(new[] { -34,-33,-33 },new[] { -100 });
                var confirm = Action(applyingText ? Ui.T("تأكيد التحديث") : Ui.T("تأكيد الدخول"));
                Accent(confirm,Signal);
                confirm.DialogResult = DialogResult.OK;
                var cancel = Action(Ui.T("إلغاء"));
                cancel.DialogResult = DialogResult.Cancel;
                dialog.CancelButton = cancel;
                buttons.Controls.Add(confirm,0,0);
                buttons.Controls.Add(cancel,1,0);
                buttons.Controls.Add(DialogStop(dialog),2,0);
                layout.Controls.Add(buttons,0,2);
                dialog.Shown += delegate { cancel.Focus(); };
                return dialog.ShowDialog(this) == DialogResult.OK;
            }
        }

        // Also check the physical arming deadline between output-health ticks.
        private bool CanPlay
        {
            get { return !AutomaticPreview && !blocked && Allowed &&
                (feed!=null ? feed.Ready && !feed.Failed : screens.SelectedIndex>=0) &&
                (!physical || (feed!=null && CanArm && (Active || armed.ElapsedMilliseconds<60000))); }
        }

        private void BeginPlayback(bool all)
        {
            if (Selection == null || !CanPlay || (all ? !sequence.Enabled : !take.Enabled)) return;
            var batch = all ? Selection.Story.Cues.FindAll(c => c.Start >= 0) : new List<Cue> { Selected };
            if (batch.Count == 0) return;
            var confirmedValues = all ? null : new Dictionary<string,string>(draft ?? Selected.Values);
            var toUpdate = all ? null : EditableRun();
            LoopRange loop = null;
            if (!all && toUpdate==null && !TryMotion(out loop)) return;
            var confirmedFeed = feed;
            bool offline = ConnectionOffline;
            if ((all || offline || options.ConfirmSingle) &&
                !ReviewPlayback(all,batch,confirmedValues,toUpdate!=null,loop,offline)) return;
            if (!CanPlay || feed != confirmedFeed || (ConnectionOffline && !offline)) { RefreshControls(); return; }
            if (toUpdate != null) { ApplyLiveText(toUpdate, confirmedValues); return; }
            StartConfirmed(batch, all, confirmedValues, loop);
            if (workMode.SelectedIndex==1 && !all && running.Exists(r=>r.Cue == batch[0])) MoveBy(1);
        }

        private bool ReviewPlayback(bool all,List<Cue> batch,Dictionary<string,string> confirmedValues,
            bool updating,LoopRange loop,bool offline)
        {
            string message = (all ? Ui.T("تشغيل كل عناصر الخبر المؤقّتة (") + batch.Count + ")" :
                updating ? Ui.T("تحديث نص العنصر المعروض دون إعادة الدخول على الطبقة ") + Selected.Layer :
                Ui.T("إدخال العنصر على الطبقة ") + Selected.Layer) +
                Ui.T(" على ") + (feed == null ? screens.Text : feed.Name) + Ui.T("؟\n") +
                (physical ? Ui.T("هذا مخرج فعلي. تحقق من عزل المسار. ") : "") + Ui.T("اضغط Esc لإيقافها.");
            var details = new System.Text.StringBuilder(Selection.Story.Title);
            foreach (var cue in batch)
                details.Append(Ui.T("\r\n\r\nالطبقة ")).Append(cue.Layer).Append(" · ").Append(LabelOf(cue,confirmedValues,true));
            if (loop != null) message += loop.Hold ? Ui.T("\nثبات بعد الدخول حتى الخروج أو القطع.") : Ui.T("\nتكرار مستمر حتى الخروج أو القطع.");
            if (UrgentMode && !updating) message += Ui.T("\nأولوية العاجل فوق الطبقات العاديّة.");
            if (channels.Count>0 || recording!=null) message+=Ui.T("\nقنوات محلية ")+channels.Count+(recording==null?"":Ui.T(" · تسجيل PNG"));
            if (draft != null) message += Ui.T("\nباستخدام النصوص المحلية المعدّلة في المعاينة.");
            if (offline) message += Ui.T("\nالاتصال مقطوع. ستستخدم آخر نسخة محلية وقد تكون قديمة.");
            return ConfirmPlayback(message,details.ToString(),updating);
        }

        // Called only for an explicit TAKE. The selection is never a playback clock.
        internal void StartConfirmed(List<Cue> batch, bool all, Dictionary<string,string> confirmedValues = null, LoopRange loop = null)
        {
            if (!CanPlay || (UrgentMode && all)) return;
            if (loop != null && (all || !loop.Valid)) return;
            if (batch.Count == 0 || timed || (all && Active) || (!all && (batch.Count != 1 ||
                running.Exists(r => r.Cue.Layer == batch[0].Layer)))) return;
            try
            {
                if (!Active)
                {
                    if (screens.SelectedIndex > 0)
                    {
                        output = new LocalOutput(displays[screens.SelectedIndex - 1]);
                        // Hiding the console must not hide an owned local output window.
                        output.Show();
                    }
                    timed = all;
                    lastLayerTick = 0;
                    lastMonitorMs = -PreviewInterval;
                    clock.Restart();
                }
                long at = clock.ElapsedMilliseconds;
                foreach (Cue cue in batch)
                {
                    completed.Remove(cue);
                    long start = all ? cue.Start : at;
                    running.Add(new Run { Cue = cue, Values = all ? cue.Values : confirmedValues ?? cue.Values,
                        Begin = start, Loop = loop, Priority=UrgentMode, End = loop != null || cue.Duration == 0 ? Int64.MaxValue : start + cue.Duration });
                }
                running.Sort((a, b) => a.Priority != b.Priority ? a.Priority.CompareTo(b.Priority) : a.Cue.Layer.CompareTo(b.Cue.Layer));
                layers.SelectedItem = batch[0].Layer;
                if (!all) { draft = null; motionCue = null; }
                PushScene();
                RefreshControls();
                timer.Start();
                TickPlayback();
            }
            catch (Exception) { FailedPlayback(); }
        }

        private long nextPhase = Int64.MaxValue;
        private void DescribeProgram(long ms)
        {
            nextPhase = Int64.MaxValue;
            nextTransition = Int64.MaxValue;
            var names = new List<string>();
            foreach (var run in running)
            {
                if (run.Current(ms))
                {
                    names.Add(Ui.T("الطبقة ") + run.Cue.Layer + (run.Priority ? Ui.T(" · عاجل") : "") + " · " +
                        MotionPhase(run,ms) + " · " + run.Cue.Title);
                    if (run.Loop!=null && ms-run.Begin<run.Loop.Start)
                        nextPhase=Math.Min(nextPhase,run.Begin+run.Loop.Start);
                }
                else if (run.Begin > ms) nextTransition = Math.Min(nextTransition, run.Begin);
                if (run.ExitAt > ms) nextTransition = Math.Min(nextTransition, run.ExitAt);
                nextTransition = Math.Min(nextTransition, run.End);
            }
            programInfo.Text = names.Count > 0 ? String.Join(" + ", names) : Active ? Ui.T("بانتظار الدخول") : Ui.T("الخرج متوقف");
            counter.Text = TimeLabel(ms);
        }

        private void DrawBatch(Graphics g, Rectangle rect, long ms)
        {
            foreach (var run in running) run.Draw(g, rect, ms);
        }

        private long lastMonitorMs;
        private void TickPlayback()
        {
            if (previewClock.IsRunning)
            {
                if (Selected == null || (previewRange==null || AutomaticPreview) &&
                    previewClock.ElapsedMilliseconds >= (Selected.Duration > 0 ? Selected.Duration : 30000))
                {
                    previewClock.Reset();
                    previewCounter.Text = Selected == null ? "00:00.00" : Selected.Duration == 0 ? Ui.T("مستمر") : TimeLabel(Selected.Duration);
                }
                else previewCounter.Text = TimeLabel(previewClock.ElapsedMilliseconds);
                if (DisplayMonitors) preview.Invalidate();
            }
            if (!Active) { if (!previewClock.IsRunning) timer.Stop(); return; }
            if (timer.Interval!=33) timer.Interval=33;
            try
            {
                long ms = clock.ElapsedMilliseconds;
                LogEntries(ms);
                if (ms >= nextTransition)
                {
                    foreach (Run run in running) if (ms >= run.End) { completed.Add(run.Cue); LogEnd(run,"end"); }
                    running.RemoveAll(r => ms >= r.End);
                    if (running.Count == 0) { StopPlayback(Ui.T("انتهى تشغيل القائمة.")); return; }
                    // Keep the operator's target even after it ends. Never arm CUT on another layer.
                    PushScene();
                    RefreshControls();
                }
                if (ms>=nextPhase) { DescribeProgram(ms); layers.Invalidate(); }
                counter.Text = TimeLabel(ms);
                RefreshLayerClock(ms);
                if (output != null) output.Present(DrawBatch, ms);
                if (lastMonitorMs>ms || ms-lastMonitorMs>=PreviewInterval) {
                    lastMonitorMs=ms-(ms-lastMonitorMs)%PreviewInterval;
                    if (DisplayMonitors) program.Invalidate();
                    RefreshDetached();
                }
            }
            catch (Exception) { FailedPlayback(); }
        }

        private void FailedPlayback() { StopPlayback(Ui.T("تعذّر التشغيل. تحقّق من الملف والشاشة المختارة.")); }

        private void StopPlayback(string reason)
        {
            foreach (Run item in running) LogEnd(item,"stop");
            observed.Clear();
            timer.Interval=PreviewInterval;
            if (!previewClock.IsRunning) timer.Stop();
            clock.Reset();
            timed = false;
            if (output != null) { output.Dispose(); output = null; }
            running.Clear();
            PushScene();
            if (physical) CloseOutput();
            EndRecording();
            RefreshControls();
            status.Text = blocked ? Ui.T("تعذّر تأكيد فصل المخرج. افحص الجهاز قبل إعادة تشغيل البرنامج.") : reason;
        }

        protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
        {
            // A stale focus after a mouse click must never make Enter a TAKE.
            if ((keyData & Keys.KeyCode)==Keys.Enter && (take.ContainsFocus || sequence.ContainsFocus)) return true;
            if (keyData == Keys.Escape && (Active || physical)) { StopPlayback(Ui.T("توقف العرض.")); return true; }
            if (keyData == Keys.Escape && AutomaticPreview) { workMode.SelectedIndex=0; return true; }
            if (OperatorShortcut(keyData,msg.LParam)) return true;
            if (!screens.DroppedDown && (keyData == (Keys.Control | Keys.Down) || keyData == (Keys.Control | Keys.Up)))
            {
                MoveBy(keyData == (Keys.Control | Keys.Down) ? 1 : -1);
                return true;
            }
            return base.ProcessCmdKey(ref msg, keyData);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                ReleaseOperator();
                studioTimer.Dispose();
                studioFollower.Dispose();
                EndFollow();
                StopDevice();
                deviceTimer.Dispose();
                chaseTimer.Dispose();
                sideTimer.Dispose();
                CloseSideOutputs();
                if (journal!=null) { Audit("close"); journal.Dispose(); journal=null; }
                CloseOutput();
                outputHealth.Dispose();
                refresh.Dispose(); timer.Dispose(); wallTime.Dispose();
                if (output != null) output.Dispose();
            }
            base.Dispose(disposing);
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            if (Active) StopPlayback(Ui.T("إغلاق الكنترول"));
            StopDevice();
            EndFollow();
            CloseOutput();
            if (!revocation.IsCompleted) revocation.Wait(3000);
            base.OnFormClosed(e);
        }
    }
}
