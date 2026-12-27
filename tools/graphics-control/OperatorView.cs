using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private static Color Rgb(int rgb) { return Color.FromArgb(255, Color.FromArgb(rgb)); }
        private static readonly Color Ink = Rgb(0x0b121c), Card = Rgb(0x131f2d), Border = Rgb(0x304458),
            Mint = Rgb(0x4ce5cd), Signal = Rgb(0x007888), Red = Rgb(0xff8193), Pale = Rgb(0xabc3d9);
        private readonly TableLayoutPanel body = Grid(new[] { -100 }, new[] { 54, 48, 0, -63, 54, -37, 33 });
        internal readonly TableLayoutPanel followBar = Grid(new[] { -100, 155, 155 }, new[] { -100 });
        private readonly Label heading = Caption("بروفة الجرافيك في مدار"), now = Clock(), counter = Clock(), previewCounter = Clock();
        private readonly Label mode = Strong("●  بروفة محلية", Mint, 10);
        private readonly Label status = Caption("استلم النشرة من مدار أو افتح ملف بروفة محفوظًا."), connection = Caption("");
        private readonly Label programInfo = Caption(""), previewInfo = Caption(""), queueCount = Caption("ترتيب التشغيل");
        private readonly Button receive = Action("استلام من مدار"), open = Action("فتح ملف البروفة");
        internal readonly Button apply = Action("تطبيق التحديث"), disconnect = Action("قطع الاتصال");
        internal readonly Button previous = Action("السابق  ↑"), next = Action("التالي  ↓"), replay = Action("معاينة");
        internal readonly Button take = Action("دخول  TAKE"), sequence = Action("تتابع الخبر"), remove = Action("خروج  OUT"), stop = Action("إيقاف الكل   Esc");
        private readonly Button edit = Action("تحديث النص");
        private readonly Label destination = Caption("");
        internal readonly ListBox queue = Rows("ترتيب تشغيل العناصر"), layers = Rows("حالة طبقات البروفة");
        internal readonly TextBox search = new TextBox { AccessibleName = "بحث في القائمة", Dock = DockStyle.Fill,
            BackColor = Ink, ForeColor = Color.White, BorderStyle = BorderStyle.FixedSingle, Margin = new Padding(5, 8, 5, 0) };
        private readonly ComboBox screens = new ComboBox { AccessibleName = "شاشة البروفة", Dock = DockStyle.Fill,
            DropDownStyle = ComboBoxStyle.DropDownList, FlatStyle = FlatStyle.Flat, BackColor = Card, ForeColor = Color.White, Margin = new Padding(4, 10, 4, 0) };
        private readonly Surface program = new Surface(), preview = new Surface();

        private sealed class Surface : Panel
        {
            public Surface() { DoubleBuffered = ResizeRedraw = true; BackColor = Ink; Dock = DockStyle.Fill; Margin = Padding.Empty; }
        }

        private static ListBox Rows(string name)
        {
            return new ListBox { Dock = DockStyle.Fill, AccessibleName = name, DrawMode = DrawMode.OwnerDrawFixed,
                ItemHeight = 39, IntegralHeight = false, BorderStyle = BorderStyle.None, BackColor = Card,
                ForeColor = Color.White, Margin = Padding.Empty, RightToLeft = RightToLeft.No };
        }

        private static TableLayoutPanel Grid(int[] cols, int[] rows)
        {
            var grid = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = cols.Length, RowCount = rows.Length, Margin = Padding.Empty };
            foreach (int w in cols) grid.ColumnStyles.Add(new ColumnStyle(w >= 0 ? SizeType.Absolute : SizeType.Percent, Math.Abs(w)));
            foreach (int h in rows) grid.RowStyles.Add(new RowStyle(h >= 0 ? SizeType.Absolute : SizeType.Percent, Math.Abs(h)));
            return grid;
        }

        private static Label Caption(string text)
        {
            return new Label { Text = text, UseMnemonic = false, Dock = DockStyle.Fill, AutoEllipsis = true, Margin = new Padding(8,0,8,0),
                TextAlign = ContentAlignment.MiddleLeft, ForeColor = Pale, BackColor = Color.Transparent };
        }

        private static Label Clock()
        {
            var label = Caption("00:00.00");
            label.TextAlign = ContentAlignment.MiddleCenter;
            label.RightToLeft = RightToLeft.No;
            label.ForeColor = Color.White;
            label.Font = new Font("Consolas", 11F, FontStyle.Bold);
            return label;
        }

        private sealed class OperatorButton : Button
        {
            protected override void OnPaint(PaintEventArgs e)
            {
                if (Enabled) { base.OnPaint(e); return; }
                e.Graphics.Clear(Card);
                TextRenderer.DrawText(e.Graphics,Text,Font,ClientRectangle,Rgb(0x8da4bc),
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.RightToLeft);
            }
        }

        private static Button Action(string text)
        {
            var button = new OperatorButton { Text = text, Dock = DockStyle.Fill, FlatStyle = FlatStyle.Flat, ForeColor = Color.White,
                BackColor = Card, Cursor = Cursors.Hand, Margin = new Padding(4, 6, 4, 6) };
            button.FlatAppearance.BorderColor = Border;
            button.FlatAppearance.MouseOverBackColor = Rgb(0x254457);
            button.EnabledChanged += delegate { button.BackColor = button.Enabled ? (Color)button.Tag : Rgb(0x202f40); };
            button.Tag = Card;
            return button;
        }

        private static void Accent(Button button, Color color)
        {
            button.Tag = button.BackColor = button.FlatAppearance.BorderColor = color;
        }

        private static Label Strong(string name, Color color, float size)
        {
            var label = Caption(name);
            label.ForeColor = color;
            label.Font = new Font("Segoe UI", size, FontStyle.Bold);
            return label;
        }

        private TableLayoutPanel Monitor(bool outputPane)
        {
            Color color = outputPane ? Red : Mint;
            var panel = Grid(new[] { -100 }, new[] { 38, -100 });
            panel.Margin = outputPane ? new Padding(0, 0, 7, 0) : new Padding(7, 0, 0, 0);
            panel.BackColor = outputPane ? Rgb(0x893848) : Rgb(0x118b82);
            panel.Padding = new Padding(1);
            var strip = Grid(new[] { 155, -100, 105 }, new[] { -100 });
            strip.BackColor = Card;
            strip.Controls.Add(Strong(outputPane ? "● الخرج  PROGRAM" : "◉ المعاينة  PREVIEW", color, 10), 0, 0);
            strip.Controls.Add(outputPane ? programInfo : previewInfo, 1, 0);
            strip.Controls.Add(outputPane ? counter : previewCounter, 2, 0);
            panel.Controls.Add(strip, 0, 0);
            var surface = outputPane ? program : preview;
            surface.AccessibleName = outputPane ? "الخرج المحلي" : "معاينة العنصر المحدد";
            surface.Paint += delegate(object sender, PaintEventArgs args) { PaintMonitor(args.Graphics, surface.ClientRectangle, outputPane); };
            panel.Controls.Add(surface, 0, 1);
            return panel;
        }

        private void BuildLayout()
        {
            Text = "مدار | كنترول الجرافيك · بروفة محلية";
            Font = new Font("Segoe UI", 10F);
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96,96);
            RightToLeft = RightToLeft.Yes;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Ink;
            ForeColor = Color.White;
            Padding = new Padding(16,0,16,0);
            MinimumSize = new Size(940, 630);
            Size = new Size(Math.Min(1440, Screen.PrimaryScreen.WorkingArea.Width), Math.Min(920, Screen.PrimaryScreen.WorkingArea.Height));
            KeyPreview = true;
            Controls.Add(body);
            var header = Grid(new[] { 68, -100, 110, 133, 85, 108, 92, 135, 114 }, new[] { -100 });
            header.BackColor = Rgb(0x0e2235);
            header.Controls.Add(Strong("مدار", Color.White, 18), 0, 0);
            header.Controls.Add(Strong("كنترول الجرافيك", Color.White, 11), 1, 0);
            header.Controls.Add(mode, 2, 0);
            header.Controls.Add(outputs, 3, 0);
            header.Controls.Add(playlist, 4, 0);
            header.Controls.Add(deviceSettings, 5, 0);
            open.Text = "فتح ملف";
            header.Controls.Add(open, 6, 0);
            header.Controls.Add(localLibrary, 7, 0);
            receive.Text = "استلام برمز";
            header.Controls.Add(receive, 8, 0);
            body.Controls.Add(header, 0, 0);

            var context = Grid(new[] { -100, 100, 280, 112, 140 }, new[] { -100 });
            heading.Font = new Font(Font.FontFamily, 13F, FontStyle.Bold);
            heading.ForeColor = Color.White;
            context.Controls.Add(heading, 0, 0);
            context.Controls.Add(Caption("مكان العرض"), 1, 0);
            screens.Items.Add("داخل المعاينة فقط");
            for (int i = 0; i < displays.Length; ++i)
                screens.Items.Add("شاشة " + (i+1) + (displays[i].Primary ? " · نافذة شفافة صغيرة" : " · شفافة بملء الشاشة"));
            screens.SelectedIndex = 0;
            var place = new Panel { Dock = DockStyle.Fill, Margin = Padding.Empty };
            screens.Dock = DockStyle.Top;
            place.Padding = new Padding(0,10,0,0);
            place.Controls.Add(screens);
            place.Controls.Add(destination);
            context.Controls.Add(place, 2, 0);
            context.Controls.Add(now, 3, 0);
            context.Controls.Add(repeat, 4, 0);
            AddOgrafLauncher(context);
            body.Controls.Add(context, 0, 1);
            followBar.Controls.Add(connection, 0, 0);
            followBar.Controls.Add(apply, 1, 0);
            followBar.Controls.Add(disconnect, 2, 0);
            followBar.Visible = false;
            body.Controls.Add(followBar, 0, 2);
            pair.Controls.Add(Monitor(true), 0, 0);
            pair.Controls.Add(Monitor(false), 1, 0);
            body.Controls.Add(pair, 0, 3);
            var controls = Grid(new[] { 82, 82, 88, 114, 111, 113, 112, -100, 146 }, new[] { -100 });
            Accent(take, Signal); Accent(apply, Signal); Accent(stop, Rgb(0xb23551));
            int column = 0;
            foreach (Button b in new[] { previous, next, replay, take, edit, sequence, remove }) controls.Controls.Add(b, column++, 0);
            controls.Controls.Add(stop, 8, 0);
            body.Controls.Add(controls, 0, 4);
            var tables = Grid(new[] { -74,-26 }, new[] { -100 });
            var list = Grid(new[] { -100 }, new[] { 44,-100 });
            list.BackColor = Card;
            list.Margin = new Padding(0,0,7,0);
            var tools = Grid(new[] { -100, 206, 94, 152 }, new[] { -100 });
            queueCount.Font = new Font(Font, FontStyle.Bold);
            queueCount.ForeColor = Color.White;
            tools.Controls.Add(queueCount,0,0);
            tools.Controls.Add(workMode,1,0);
            tools.Controls.Add(Caption("بحث"),2,0);
            tools.Controls.Add(search,3,0);
            list.Controls.Add(tools,0,0);
            list.Controls.Add(queue,0,1);
            tables.Controls.Add(list,0,0);
            var stack = Grid(new[] { -100 }, new[] { 44,-100 });
            stack.BackColor = Card;
            stack.Margin = new Padding(7,0,0,0);
            var layerBar = Grid(new[] { -100, 112 }, new[] { -100 });
            layerBar.Controls.Add(layerTools,0,0);
            layerTools.Click += delegate { LayerPanel(); };
            layers.DoubleClick += delegate { LayerPanel(); };
            layers.KeyDown += delegate(object sender, KeyEventArgs e) {
                if (e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; LayerPanel(); }
            };
            layerBar.Controls.Add(animateOut,1,0);
            animateOut.Click += delegate { AnimatedExit(); };
            stack.Controls.Add(layerBar,0,0);
            stack.Controls.Add(layers,0,1);
            tables.Controls.Add(stack,1,0);
            body.Controls.Add(tables,0,5);
            var footer = Grid(new[] { -100, 235, 290, 105 }, new[] { -100 });
            footer.Controls.Add(status,0,0);
            footer.Controls.Add(continuity,1,0);
            footer.Controls.Add(outputIndicator,2,0);
            layoutButton.Margin = new Padding(3,2,3,2);
            layoutButton.Click += delegate { EditLayout(); };
            footer.Controls.Add(layoutButton,3,0);
            body.Controls.Add(footer,0,6);
            RestoreLayout();
            queue.DrawItem += DrawQueue;
            layers.DrawItem += DrawLayer;
        }

        private void Cell(Graphics g, string text, Rectangle rect, Color color, bool center)
        {
            TextRenderer.DrawText(g, text, Font, rect, color, TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis |
                TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter | TextFormatFlags.RightToLeft |
                (center ? TextFormatFlags.HorizontalCenter : TextFormatFlags.Right));
        }

        private void PaintRow(DrawItemEventArgs e, bool selected)
        {
            var b = e.Bounds;
            using (var fill = new SolidBrush(selected ? Rgb(0x123d49) : Card)) e.Graphics.FillRectangle(fill,b);
            using (var pen = new Pen(Border)) e.Graphics.DrawLine(pen,b.Left,b.Top,b.Right,b.Top);
            if (selected) using (var pen = new Pen(Mint,4)) e.Graphics.DrawLine(pen,b.Right-2,b.Top,b.Right-2,b.Bottom);
            if ((e.State & DrawItemState.Focus) != 0 && b.Width>6 && b.Height>6)
                using (var pen = new Pen(Mint,2)) e.Graphics.DrawRectangle(pen,b.Left+2,b.Top+2,b.Width-5,b.Height-5);
        }

        private void Chip(Graphics g, Rectangle bounds, string text, Color color)
        {
            var rect = new Rectangle(9,bounds.Y+6,76,bounds.Height-12);
            using (var brush = new SolidBrush(Color.FromArgb(40,color))) g.FillRectangle(brush,rect);
            Cell(g,text,rect,color,true);
        }

        private void DrawQueue(object sender, DrawItemEventArgs e)
        {
            if (e.Index < 0 || e.Index >= queue.Items.Count) return;
            var entry = (Entry)queue.Items[e.Index];
            var cue = entry.Cue;
            bool chosen = entry == Selection;
            var run = running.Find(r => r.Cue == cue && r.Current(clock.ElapsedMilliseconds));
            bool live = run != null;
            PaintRow(e,chosen);
            var b = e.Bounds;
            int x = 90, y = b.Y, h = b.Height;
            Chip(e.Graphics,b,live ? run.Hidden ? "مخفيّ" : "الخرج" : chosen ? "معاينة" : completed.Contains(cue) ? "انتهى" : "جاهز",live ? Red : chosen ? Mint : Pale);
            Cell(e.Graphics,cue.Duration == 0 ? "مستمر" : TimeLabel(cue.Duration),new Rectangle(x,y,86,h),Color.White,true);
            Cell(e.Graphics,"طبقة " + cue.Layer,new Rectangle(x+88,y,66,h),Pale,true);
            int split = (b.Width - 300) * 3 / 5;
            Cell(e.Graphics,LabelOf(cue,live ? run.Values : chosen ? draft : null),new Rectangle(250,y,split,h),Color.White,false);
            Cell(e.Graphics,entry.Story.Title,new Rectangle(255+split,y,b.Width-305-split,h),Color.White,false);
            Cell(e.Graphics,entry.Number.ToString("00"),new Rectangle(b.Width-48,y,42,h),Pale,true);
        }

        private void DrawLayer(object sender, DrawItemEventArgs e)
        {
            if (e.Index < 0 || e.Index >= layers.Items.Count) return;
            int layer = (int)layers.Items[e.Index];
            var live = running.Find(r => r.Cue.Layer == layer && r.Current(clock.ElapsedMilliseconds));
            bool chosen = Selected != null && Selected.Layer == layer;
            var cue = live != null ? live.Cue : chosen ? Selected : entries.Find(x => x.Cue.Layer == layer).Cue;
            PaintRow(e,layers.SelectedIndex == e.Index);
            var b = e.Bounds;
            Cell(e.Graphics,layer.ToString(),new Rectangle(b.Width-46,b.Top,40,b.Height),Pale,true);
            Cell(e.Graphics,cue.Title,new Rectangle(90,b.Top,b.Width-138,b.Height),Color.White,false);
            Chip(e.Graphics,b,live != null ? LayerBadge(live,clock.ElapsedMilliseconds) :
                chosen ? "معاينة" : "جاهزة", live != null ? Red : chosen ? Mint : Pale);
        }

        // Synthetic landscape belongs to the operator monitors only. The external local
        // window receives the original transparent graphics through DrawBatch.
        private static void Landscape(Graphics g, Rectangle box, bool warm)
        {
            var state = g.Save();
            try
            {
                g.SetClip(box);
                g.TranslateTransform(box.X,box.Y);
                g.ScaleTransform(box.Width / 690f, box.Height / 388f);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                using (var sky = new LinearGradientBrush(new Rectangle(0,0,690,388), warm ? Rgb(0x546986) : Rgb(0x38788f),
                    warm ? Rgb(0xffbd87) : Rgb(0xc5ead7), 76f)) g.FillRectangle(sky,0,0,690,388);
                using (var sun = new SolidBrush(Rgb(0xfff2c8))) g.FillEllipse(sun,warm ? 392 : 136,82,89,89);
                using (var hills = new SolidBrush(Color.FromArgb(120,74,112,113)))
                    g.FillPolygon(hills,new[] {new Point(0,230),new Point(138,132),new Point(270,201),new Point(387,145),new Point(525,192),new Point(638,145),new Point(690,180),new Point(690,388),new Point(0,388)});
                using (var hills = new SolidBrush(Rgb(0x426866))) g.FillEllipse(hills,-108,184,485,300);
                using (var hills = new SolidBrush(Rgb(0x24505a))) g.FillPolygon(hills,new[] {new Point(0,241),new Point(114,202),new Point(240,206),new Point(430,245),new Point(590,215),new Point(690,179),new Point(690,388),new Point(0,388)});
                foreach (int x in warm ? new[] {144,275,583} : new[] {103,395,528})
                {
                    var local = g.Save();
                    float scale = x == 144 || x == 528 ? 1f : .60f;
                    g.TranslateTransform(x,scale == 1 ? 115 : 165);
                    g.ScaleTransform(scale,scale);
                    g.FillPolygon(Brushes.Ivory,new[] {new Point(-5,185),new Point(-2,0),new Point(2,0),new Point(5,185)});
                    g.FillEllipse(Brushes.Ivory,-6,-6,12,12);
                    g.RotateTransform(warm ? 18 : 23);
                    for (int i=0; i<3; ++i)
                    {
                        g.FillPolygon(Brushes.Ivory,new[] {new Point(-1,0),new Point(-5,-26),new Point(1,-109),new Point(3,-19),new Point(2,0)});
                        g.RotateTransform(120);
                    }
                    g.Restore(local);
                }
                using (var foreground = new SolidBrush(Color.FromArgb(225,12,39,56)))
                    g.FillPolygon(foreground,new[] {new Point(0,255),new Point(100,244),new Point(412,291),new Point(690,227),new Point(690,388),new Point(0,388)});
            }
            finally { g.Restore(state); }
        }

        private void PaintMonitor(Graphics g, Rectangle rect, bool isProgram)
        {
            if (rect.Width < 2 || rect.Height < 2) return;
            try
            {
                int w = Math.Min(rect.Width, rect.Height*16/9), h = Math.Min(rect.Height, rect.Width*9/16);
                var frame = new Rectangle((rect.Width-w)/2,(rect.Height-h)/2,w,h);
                if (isProgram ? !Active : Selected == null)
                {
                    Cell(g,isProgram ? "الخرج المحلي متوقف" : "اختر عنصرًا من ترتيب التشغيل",rect,Pale,true);
                    return;
                }
                Landscape(g,frame,isProgram);
                if (isProgram) DrawBatch(g,frame,clock.ElapsedMilliseconds);
                else if (Chasing) DrawTimecodePreview(g,frame);
                else Renderer.Draw(g,frame,Selected.Doc,PreviewValues(),previewClock.IsRunning ? previewClock.ElapsedMilliseconds : 1000);
            }
            catch (Exception)
            {
                if (isProgram) FailedPlayback();
                else status.Text = "تعذّرت معاينة العنصر. تحقّق من القالب.";
            }
        }
    }
}
