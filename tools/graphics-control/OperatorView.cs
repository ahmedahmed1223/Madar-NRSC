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
        private readonly TableLayoutPanel body = Grid(new[] { -31,7,-69 }, new[] { 46,44,0,-63,52,-37,36 });
        internal readonly TableLayoutPanel followBar = Grid(new[] { -100, 155, 155 }, new[] { -100 });
        private readonly Label heading = Caption(Ui.T("قائمة تشغيل الجرافيك")), now = Clock(), counter = Clock(), previewCounter = Clock();
        private readonly Label mode = Strong(Ui.T("●  معاينة محلية"), Mint, 9);
        private readonly Label status = Caption(Ui.T("استلم النشرة من مدار أو افتح قائمة تشغيل محفوظة.")), connection = Caption("");
        private readonly Label programInfo = Caption(""), previewInfo = Caption(""), queueCount = Caption(Ui.T("ترتيب التشغيل"));
        private readonly Button receive = Action(Ui.T("استلام برمز")), open = Action(Ui.T("فتح ملف")), fromMadar=Action(Ui.T("من مدار"));
        internal readonly Button apply = Action(Ui.T("تطبيق التحديث")), disconnect = Action(Ui.T("قطع الاتصال"));
        internal readonly Button previous = Action(Ui.T("السابق")), next = Action(Ui.T("التالي")), replay = Action(Ui.T("معاينة"));
        internal readonly Button take = Action(Ui.T("دخول  TAKE")), sequence = Action(Ui.T("تتابع الخبر")), remove = Action(Ui.T("خروج  OUT")), stop = Action(Ui.T("إيقاف الكل   Esc"));
        private readonly Button edit = Action(Ui.T("كل الحقول"));
        private readonly Label destination = Caption("");
        internal readonly ListBox queue = Rows(Ui.T("ترتيب تشغيل العناصر")), layers = Rows(Ui.T("حالة الطبقات"));
        internal readonly TextBox search = new TextBox { AccessibleName = Ui.T("بحث في القائمة"), Dock = DockStyle.Fill,
            BackColor = Ink, ForeColor = Color.White, BorderStyle = BorderStyle.FixedSingle, Margin = new Padding(5, 8, 5, 0) };
        private readonly ComboBox screens = new ComboBox { AccessibleName = Ui.T("شاشة المعاينة"), Dock = DockStyle.Fill,
            DropDownStyle = ComboBoxStyle.DropDownList, FlatStyle = FlatStyle.Flat, BackColor = Card, ForeColor = Color.White, Margin = new Padding(4, 10, 4, 0) };
        private readonly Surface program = new Surface(), preview = new Surface();

        private sealed class Surface : Panel
        {
            private Bitmap background;
            private int cached=-1;
            internal string PaintWarning;
            public Surface() { DoubleBuffered = ResizeRedraw = true; BackColor = Ink; Dock = DockStyle.Fill; Margin = Padding.Empty; }
            internal void PaintBackdrop(Graphics g,Rectangle frame,int style)
            {
                if (background==null || cached!=style || background.Size!=frame.Size)
                {
                    if (background!=null) { background.Dispose(); background=null; }
                    cached=-1;
                    background=new Bitmap(frame.Width,frame.Height,System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
                    using (var bg=Graphics.FromImage(background))
                    {
                        bg.Clear(style==1 ? Color.Black : style==2 ? Rgb(0xbfc7d0) : Rgb(0x202a35));
                        if (style==3) Landscape(bg,new Rectangle(Point.Empty,frame.Size),false);
                        if (style==0)
                            using(var brush=new SolidBrush(Rgb(0x171e27)))
                                for (int y=0;y<frame.Height;y+=14)
                                    for(int x=(y/14)%2*14;x<frame.Width;x+=28)
                                        bg.FillRectangle(brush,x,y,14,14);
                    }
                    cached=style;
                }
                g.DrawImageUnscaled(background,frame.Location);
            }
            protected override void Dispose(bool disposing)
            {
                if (disposing && background!=null) { background.Dispose(); background=null; }
                base.Dispose(disposing);
            }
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
            var panel = Grid(new[] { -100 }, new[] { 33, -100 });
            panel.RightToLeft=Ui.Direction;
            panel.BackColor = outputPane ? Rgb(0x893848) : Rgb(0x118b82);
            panel.Padding = new Padding(1,3,1,1);
            var strip = Grid(new[] { Ui.English ? 52 : 103, -100, 93 }, new[] { -100 });
            localizedLabels.Add(()=>strip.ColumnStyles[0].Width=Ui.English?52:103);
            strip.BackColor = Card;
            var title=Strong(outputPane ? Ui.T("الخرج PGM") : Ui.T("المعاينة PVW"),color,9);
            title.Margin=new Padding(3,0,3,0);
            strip.Controls.Add(title,0,0);
            strip.Controls.Add(outputPane ? programInfo : previewInfo, 1, 0);
            strip.Controls.Add(outputPane ? counter : previewCounter, 2, 0);
            panel.Controls.Add(strip, 0, 0);
            var surface = outputPane ? program : preview;
            surface.AccessibleName = outputPane ? Ui.T("الخرج المحلي") : Ui.T("معاينة العنصر المحدد");
            surface.Paint += delegate(object sender, PaintEventArgs args) { PaintMonitor(args.Graphics, surface.ClientRectangle, outputPane); };
            panel.Controls.Add(surface, 0, 1);
            return panel;
        }

        private void FullRow(Control control, int row)
        {
            body.Controls.Add(control,0,row);
            body.SetColumnSpan(control,3);
        }

        private string[] DisplayLabels()
        {
            var labels=new string[displays.Length+1];
            labels[0]=Ui.T("داخل المعاينة فقط");
            for(int i=0;i<displays.Length;i++)
                labels[i+1]=Ui.T("شاشة ") + (i+1) + (displays[i].Primary ? Ui.T(" · نافذة شفافة صغيرة") : Ui.T(" · شفافة بملء الشاشة"));
            return labels;
        }
        private void BuildLayout()
        {
            Text = Ui.T("مدار | كنترول الجرافيك · معاينة محلية");
            Font = new Font("Segoe UI", 10F);
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96,96);
            RightToLeft = Ui.Direction;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Ink;
            ForeColor = Color.White;
            Padding = new Padding(8,0,8,0);
            MinimumSize = new Size(940, 630);
            Size = new Size(Math.Min(1440, Screen.PrimaryScreen.WorkingArea.Width), Math.Min(920, Screen.PrimaryScreen.WorkingArea.Height));
            KeyPreview = true;
            Controls.Add(body);
            var widths=new[] { 66,-100,102,78,68,80,75,67,70,83,85,48 };
            var header = Grid(widths,new[] { -100 });
            var headerFont=new Font(Font.FontFamily,9F);
            header.Disposed+=delegate{headerFont.Dispose();};
            header.SizeChanged+=delegate {
                // Share surplus space with action labels while leaving the clock
                // readable at the smallest size. Preserve Windows DPI scaling.
                float scale=header.ClientSize.Height/46f;
                if (scale<=0) return;
                int extra=(int)Math.Min(28*scale,Math.Max(0,header.ClientSize.Width-940*scale)/9);
                header.SuspendLayout();
                header.Font=header.ClientSize.Width<1080*scale?headerFont:Font;
                for(int i=3;i<widths.Length;++i)
                    header.ColumnStyles[i].Width=(float)Math.Floor(widths[i]*scale)+extra;
                header.ResumeLayout();
            };
            header.BackColor = Rgb(0x0e2235);
            var brand=Strong(Ui.T("مدار"),Mint,10);
            brand.Margin=mode.Margin=now.Margin=Padding.Empty;
            brand.TextAlign=mode.TextAlign=ContentAlignment.MiddleCenter;
            now.Font=new Font("Consolas",9F,FontStyle.Bold);
            header.Controls.Add(brand, 0, 0);
            header.Controls.Add(now, 1, 0);
            header.Controls.Add(mode, 2, 0);
            outputs.Text=Ui.T("المخارج");
            outputs.AccessibleName=Ui.T("المخارج والفحص");
            header.Controls.Add(outputs, 3, 0);
            header.Controls.Add(playlist, 4, 0);
            header.Controls.Add(deviceSettings, 5, 0);
            header.Controls.Add(fromMadar, 6, 0);
            header.Controls.Add(open, 7, 0);
            localLibrary.Text=Ui.T("المكتبة");
            localLibrary.AccessibleName=Ui.T("حفظ وفتح محلي");
            header.Controls.Add(localLibrary, 8, 0);
            header.Controls.Add(receive, 9, 0);
            header.Controls.Add(operatorSettings,10,0);
            languageSwitch.AccessibleName="Language / اللغة";
            languageSwitch.Click+=delegate { SwitchLanguage(); };
            header.Controls.Add(languageSwitch,11,0);
            foreach (Control b in header.Controls)
                if (b is Button) b.Margin=new Padding(3,5,3,5);
            FullRow(header,0);

            var context = Grid(new[] { -100, 178, 98, 207, 152 }, new[] { -100 });
            heading.Font = new Font(Font.FontFamily, 11F, FontStyle.Bold);
            heading.Margin = new Padding(8,7,8,7);
            heading.ForeColor = Color.White;
            context.Controls.Add(heading, 0, 0);
            workMode.DropDownWidth=250;
            context.Controls.Add(workMode, 1, 0);
            context.Controls.Add(Caption(Ui.T("مكان العرض")), 2, 0);
            screens.DropDownWidth=350;
            DarkList(screens);
            screens.Items.AddRange(DisplayLabels());
            screens.SelectedIndex = 0;
            var place = new Panel { Dock = DockStyle.Fill, Margin = Padding.Empty };
            screens.Dock = DockStyle.Top;
            place.Padding = new Padding(0,10,0,0);
            place.Controls.Add(screens);
            place.Controls.Add(destination);
            context.Controls.Add(place, 3, 0);
            InitMotion();
            context.Controls.Add(motionMode, 4, 0);
            AddOgrafLauncher(context);
            FullRow(context,1);
            followBar.Controls.Add(connection, 0, 0);
            followBar.Controls.Add(apply, 1, 0);
            followBar.Controls.Add(disconnect, 2, 0);
            followBar.Visible = false;
            BuildStudioBar();
            pair.RightToLeft=RightToLeft.No;
            pair.Controls.Add(Monitor(true), 0, 0);
            pair.Controls.Add(Monitor(false), 2, 0);
            body.Controls.Add(pair, 2, 3);
            var controls = Grid(new[] { -14,-18,-16,-16,-16,-20 }, new[] { -100 });
            Accent(take, Signal); Accent(apply, Signal); Accent(stop, Rgb(0xb23551));
            remove.FlatAppearance.BorderColor=Rgb(0x944756);
            remove.ForeColor=Red;
            remove.AccessibleName=Ui.T("قطع فوري للطبقة المحددة");
            animateOut.AccessibleName=Ui.T("خروج بحركة للطبقة المحددة");
            int column = 0;
            foreach (Button b in new[] { replay, take, sequence, animateOut, remove, stop }) controls.Controls.Add(b,column++,0);
            var compactFont=new Font(Font.FontFamily,9F);
            controls.Disposed+=delegate{compactFont.Dispose();};
            controls.SizeChanged+=delegate{ controls.Font=controls.ClientSize.Width<685?compactFont:Font; };
            body.Controls.Add(controls, 2, 4);
            var tables = Grid(new[] { -56,-44 }, new[] { -100 });
            var list = Grid(new[] { -100 }, new[] { 33,37,37,-100,45 });
            list.BackColor = Card;
            var tools = Grid(new[] { 81, -100 }, new[] { -100 });
            queueCount.Font = new Font(Font, FontStyle.Bold);
            queueCount.ForeColor = Color.White;
            list.Controls.Add(QueueHeader(),0,0);
            list.Controls.Add(BuildPlaylistTabs(),0,1);
            tools.Controls.Add(Caption(Ui.T("بحث")),0,0);
            search.Margin=new Padding(7,4,4,0);
            tools.Controls.Add(search,1,0);
            list.Controls.Add(tools,0,2);
            queue.ItemHeight=58;
            list.Controls.Add(queue,0,3);
            var step=Grid(new[]{-50,-50},new[]{-100});
            step.Controls.Add(previous,0,0);
            step.Controls.Add(next,1,0);
            list.Controls.Add(step,0,4);
            body.Controls.Add(list,0,3);
            body.SetRowSpan(list,3);
            tables.Controls.Add(BuildInlinePreview(),0,0);
            var stack = Grid(new[] { -100 }, new[] { 39,-100 });
            stack.BackColor = Card;
            stack.Margin = new Padding(0,0,7,0);
            var layerBar = Grid(new[] { -100, 119 }, new[] { -100 });
            layerBar.Controls.Add(Strong(Ui.T("الطبقات"),Color.White,10),0,0);
            layerTools.Margin=new Padding(4,3,4,3);
            layerBar.Controls.Add(layerTools,1,0);
            layerTools.Click += delegate { LayerPanel(); };
            layers.DoubleClick += delegate { LayerPanel(); };
            layers.KeyDown += delegate(object sender, KeyEventArgs e) {
                if (e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; LayerPanel(); }
            };
            animateOut.Click += delegate { AnimatedExit(); };
            stack.Controls.Add(layerBar,0,0);
            layers.ItemHeight=34;
            stack.Controls.Add(layers,0,1);
            tables.Controls.Add(stack,1,0);
            body.Controls.Add(tables,2,5);
            var footer = Grid(new[] { -50,-20,-30,105 }, new[] { -100 });
            footer.Controls.Add(status,0,0);
            footer.Controls.Add(continuity,1,0);
            footer.Controls.Add(outputIndicator,2,0);
            layoutButton.Margin = new Padding(3,2,3,2);
            layoutButton.Click += delegate { EditLayout(); };
            footer.Controls.Add(layoutButton,3,0);
            FullRow(footer,6);
            SetupDividers();
            RestoreLayout();
            queue.DrawItem += DrawQueue;
            layers.DrawItem += DrawLayer;
        }

        private void DarkList(ComboBox box)
        {
            box.DrawMode=DrawMode.OwnerDrawFixed;
            box.DrawItem+=delegate(object sender,DrawItemEventArgs e) {
                if(e.Index<0)return;
                bool highlighted=(e.State & DrawItemState.Selected)!=0;
                using(var fill=new SolidBrush(highlighted?Signal:Ink))e.Graphics.FillRectangle(fill,e.Bounds);
                Cell(e.Graphics,box.GetItemText(box.Items[e.Index]),e.Bounds,box.Enabled?Color.White:Pale,false);
                e.DrawFocusRectangle();
            };
        }

        private void Cell(Graphics g, string text, Rectangle rect, Color color, bool center,Font face=null)
        {
            TextRenderer.DrawText(g, text, face ?? Font, rect, color, TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis |
                TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter |
                (center ? TextFormatFlags.HorizontalCenter : Ui.TextDirection));
        }

        private void PaintRow(DrawItemEventArgs e, bool selected)
        {
            var b = e.Bounds;
            using (var fill = new SolidBrush(selected ? Rgb(0x123d49) : Card)) e.Graphics.FillRectangle(fill,b);
            using (var pen = new Pen(Border)) e.Graphics.DrawLine(pen,b.Left,b.Top,b.Right,b.Top);
            int edge=Ui.English?b.Left+2:b.Right-2;
            if (selected) using (var pen = new Pen(Mint,4)) e.Graphics.DrawLine(pen,edge,b.Top,edge,b.Bottom);
            if ((e.State & DrawItemState.Focus) != 0 && b.Width>6 && b.Height>6)
                using (var pen = new Pen(Mint,2)) e.Graphics.DrawRectangle(pen,b.Left+2,b.Top+2,b.Width-5,b.Height-5);
        }

        private void Chip(Graphics g, Rectangle bounds, string text, Color color)
        {
            var rect = new Rectangle(Ui.English?bounds.Width-85:9,bounds.Y+6,76,bounds.Height-12);
            using (var brush = new SolidBrush(Color.FromArgb(40,color))) g.FillRectangle(brush,rect);
            Cell(g,text,rect,color,true);
        }

        private void DrawQueue(object sender, DrawItemEventArgs e)
        {
            if (e.Index < 0 || e.Index >= queue.Items.Count || e.Bounds.Bottom<=0 || e.Bounds.Top>=queue.ClientSize.Height) return;
            var entry = (Entry)queue.Items[e.Index];
            var cue = entry.Cue;
            bool chosen = entry == Selection;
            var run = running.Find(r => r.Cue == cue && r.Current(clock.ElapsedMilliseconds));
            bool live = run != null;
            PaintRow(e,chosen);
            var b = e.Bounds;
            int y=b.Y, h=b.Height/2;
            System.Collections.Generic.Dictionary<string,string> pending=null;
            if(!AutomaticPreview) pendingText.TryGetValue(entry,out pending);
            var values=live ? run.Values : chosen ? draft : pending;
            var label=LabelOf(cue,values);
            if (label.StartsWith(cue.Title+" · ",StringComparison.Ordinal)) label=label.Substring(cue.Title.Length+3);
            Cell(e.Graphics,entry.DisplayNumber.ToString("00"),new Rectangle(Ui.English?8:b.Width-39,y,31,h),Pale,true);
            Cell(e.Graphics,label,new Rectangle(Ui.English?39:82,y,b.Width-121,h),Color.White,false,headlineFont);
            Cell(e.Graphics,TimeLabelOrHold(cue),new Rectangle(Ui.English?b.Width-83:4,y,79,h),Pale,true);
            Cell(e.Graphics,Ui.T("طبقة ")+cue.Layer+"  ·  "+entry.Story.Title,new Rectangle(Ui.English?11:85,y+h,b.Width-96,h),Pale,false);
            Cell(e.Graphics,live ? LayerBadge(run,clock.ElapsedMilliseconds) : chosen ? Ui.T("معاينة") : pending!=null ? Ui.T("مسودة") : completed.Contains(cue) ? Ui.T("انتهى") : Ui.T("جاهز"),
                new Rectangle(Ui.English?b.Width-82:5,y+h,77,h),live?Red:chosen || pending!=null?Mint:Pale,true);
            if (entry.Story==studioStory)
                using (var brush=new SolidBrush(Color.Gold))
                    e.Graphics.FillRectangle(brush,Ui.English?b.Right-5:b.Left,b.Y+2,5,b.Height-4);
        }

        private static string TimeLabelOrHold(Cue cue)
        {
            return cue.Duration==0?Ui.T("مستمر"):TimeLabel(cue.Duration);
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
            Cell(e.Graphics,layer.ToString(),new Rectangle(Ui.English?6:b.Width-46,b.Top,40,b.Height),Pale,true);
            Cell(e.Graphics,cue.Title,new Rectangle(Ui.English?48:90,b.Top,b.Width-138,b.Height),Color.White,false);
            Chip(e.Graphics,b,live != null ? LayerBadge(live,clock.ElapsedMilliseconds) :
                chosen ? Ui.T("معاينة") : Ui.T("جاهزة"), live != null ? Red : chosen ? Mint : Pale);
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

        private void PaintMonitor(Graphics g, Rectangle rect, bool isProgram,Surface surface=null)
        {
            if (rect.Width < 2 || rect.Height < 2) return;
            var panel=surface ?? (isProgram?program:preview);
            try
            {
                int w = Math.Min(rect.Width, rect.Height*16/9), h = Math.Min(rect.Height, rect.Width*9/16);
                var frame = new Rectangle((rect.Width-w)/2,(rect.Height-h)/2,w,h);
                if (isProgram ? !Active : Selected == null)
                {
                    Cell(g,isProgram ? Ui.T("الخرج المحلي متوقف") : entries.Count==0 ? Ui.T("افتح أو أسقط ملف ‎.madar.json هنا") :
                        search.TextLength>0 ? Ui.T("لا نتائج · غيّر عبارة البحث") : Ui.T("اختر عنصرًا من ترتيب التشغيل"),rect,Pale,true);
                    return;
                }
                if (frame.Width==0 || frame.Height==0) return;
                panel.PaintBackdrop(g,frame,backdrop);
                if (isProgram) DrawBatch(g,frame,clock.ElapsedMilliseconds);
                else if (Chasing) DrawTimecodePreview(g,frame);
                else Renderer.Draw(g,frame,Selected.Doc,PreviewValues(),PreviewTime());
                if (safeGuide)
                    using (var pen=new Pen(Color.FromArgb(140,Color.White)) { DashStyle=DashStyle.Dash })
                        g.DrawRectangle(pen,Rectangle.Inflate(frame,-frame.Width/10,-frame.Height/10));
                if (panel.PaintWarning!=null)
                {
                    if (status.Text==panel.PaintWarning) status.Text=Ui.T("عادت صورة المراقبة.");
                    panel.PaintWarning=null;
                }
            }
            catch (Exception)
            {
                // These are confidence monitors. A failed UI repaint cannot clear
                // a running scene or disarm an output. Output faults remain in TickPlayback.
                panel.PaintWarning=!isProgram ? Ui.T("تعذّرت معاينة العنصر. تحقّق من القالب.") :
                    panel==program ? Ui.T("تعذّر رسم شاشة المراقبة. تحقّق من المخرج.") :
                    Ui.T("تعذّر رسم شاشة المراقبة المنفصلة. تحقّق من المخرج.");
                status.Text=panel.PaintWarning;
            }
        }
    }
}
