using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace MadarPrompter
{
    internal sealed class CommandButton : Button
    {
        internal string Action { get; private set; }
        internal CommandButton()
        {
            FlatStyle = FlatStyle.Flat;
            FlatAppearance.BorderSize = 0;
            Cursor = Cursors.Hand;
            DoubleBuffered = true;
        }
        internal void SetAction(string action, string label)
        {
            if (action == Action && Text == label) return;
            Text = AccessibleName = label;
            Action = action;
            Invalidate();
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            bool primary = Name == "play" || Action == "madar";
            bool hover = Enabled && ClientRectangle.Contains(PointToClient(Cursor.Position));
            var fill = !Enabled ? Color.FromArgb(18, 29, 41) :
                primary ? (hover ? Color.FromArgb(111, 236, 229) : Color.FromArgb(84, 221, 213)) :
                hover ? Color.FromArgb(34, 53, 73) : Color.FromArgb(22, 34, 48);
            var ink = !Enabled ? Color.FromArgb(117, 135, 152) :
                primary ? Color.FromArgb(3, 36, 45) : Action == "show" || Action == "auto" ? Color.FromArgb(255, 209, 81) :
                Action == "quit" ? Color.FromArgb(255, 171, 171) : ForeColor;
            g.Clear(fill);
            using (var outline = new Pen(Focused ? Color.FromArgb(255, 209, 81) :
                primary ? fill : Color.FromArgb(53, 70, 88), Focused ? 3 : 1))
                g.DrawRectangle(outline, 0, 0, Width-1, Height-1);
            int size = (int)(17 * g.DpiX / 96);
            int gap = size / 3;
            int width = TextRenderer.MeasureText(g, Text, Font, Size.Empty, TextFormatFlags.NoPadding).Width;
            int text = System.Math.Min(width + 3, Width - size - 3 * gap);
            int x = (Width - text - gap - size) / 2;
            bool rtl = RightToLeft == RightToLeft.Yes;
            TextRenderer.DrawText(g, Text, Font, new Rectangle(rtl ? x : x + gap + size, 0, text, Height), ink,
                TextFormatFlags.VerticalCenter | TextFormatFlags.HorizontalCenter | TextFormatFlags.SingleLine |
                (rtl ? TextFormatFlags.RightToLeft : 0) | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding);
            var saved = g.Save();
            g.TranslateTransform(rtl ? x + text + gap : x, (Height - size) / 2);
            g.ScaleTransform(size / 20f, size / 20f);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (var brush = new SolidBrush(ink))
            using (var pen = new Pen(ink, 2) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
            {
                switch (Action)
                {
                    case "play": g.FillPolygon(brush, new[] {new Point(4,1), new Point(18,10), new Point(4,19)}); break;
                    case "pause": g.FillRectangle(brush,4,2,4,16); g.FillRectangle(brush,12,2,4,16); break;
                    case "prev": case "next":
                        if ((Action == "prev") == rtl) { g.TranslateTransform(20, 0); g.ScaleTransform(-1, 1); }
                        g.DrawLine(pen,3,3,3,17); g.DrawLine(pen,7,10,16,3); g.DrawLine(pen,7,10,16,17); break;
                    case "faster": case "slower":
                        g.DrawLine(pen,3,10,17,10);
                        if (Action == "faster") g.DrawLine(pen,10,3,10,17);
                        break;
                    case "lineUp": case "lineDown":
                        if (Action == "lineUp") { g.TranslateTransform(0,20); g.ScaleTransform(1,-1); }
                        g.DrawLine(pen,10,3,10,16);
                        g.DrawLines(pen,new[] {new Point(4,10),new Point(10,16),new Point(16,10)});
                        break;
                    case "manual": case "auto":
                        g.DrawArc(pen,1,4,12,12,90,180); g.DrawArc(pen,7,4,12,12,-90,180);
                        g.DrawLine(pen,7,4,13,4); g.DrawLine(pen,7,16,13,16);
                        g.FillEllipse(brush,Action == "auto" ? 10 : 4,7,6,6);
                        break;
                    case "fontUp": case "fontDown":
                        g.DrawLine(pen,1,4,11,4); g.DrawLine(pen,6,4,6,17);
                        g.DrawLine(pen,11,12,19,12);
                        if (Action == "fontUp") g.DrawLine(pen,15,8,15,16);
                        break;
                case "refreshUpcoming":
                    g.DrawArc(pen,2,2,16,16,295,295);
                    g.DrawLines(pen,new[] {new Point(1,5),new Point(3,0),new Point(7,4)}); break;
                case "restart":
                        g.DrawArc(pen,3,3,14,14,215,285); g.DrawLine(pen,3,2,3,8); g.DrawLine(pen,3,8,9,8); break;
                    case "black": case "show":
                        g.DrawBezier(pen,1,10,6,1,14,1,19,10); g.DrawBezier(pen,1,10,6,19,14,19,19,10);
                        g.FillEllipse(brush,7,7,6,6);
                        if (Action == "black") g.DrawLine(pen,2,2,18,18);
                        break;
                    case "web":
                        g.DrawRectangle(pen,2,3,16,11); g.DrawLine(pen,6,18,14,18); g.DrawLine(pen,10,14,10,18); break;
                    case "madar":
                        g.DrawArc(pen,2,2,16,16,32,296); g.FillEllipse(brush,7,7,6,6);
                        g.DrawLine(pen,17,10,12,10); break;
                    case "tray":
                        g.DrawLine(pen,3,17,17,17); g.DrawLine(pen,10,2,10,12);
                        g.DrawLine(pen,5,7,10,12); g.DrawLine(pen,10,12,15,7); break;
                    case "quit": g.DrawArc(pen,3,3,14,14,305,290); g.DrawLine(pen,10,1,10,10); break;
                }
            }
            g.Restore(saved);
        }
    }
}
