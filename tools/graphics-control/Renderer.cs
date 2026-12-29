// Native Madar templates only. No browser, plug-ins, downloaded fonts or media.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.RegularExpressions;
using Data = System.Collections.Generic.Dictionary<string, object>;

namespace MadarGraphics
{
    internal sealed class LoopRange
    {
        internal readonly int Start, End, Tail;
        internal readonly bool Hold;
        private readonly int holdStart;
        internal LoopRange(int start, int end, int tail, int? holdAt=null, bool hold=false)
        {
            Start = start; End = end; Tail = tail; Hold = hold;
            holdStart = holdAt ?? start;
        }
        internal LoopRange AsHold() { return new LoopRange(holdStart,End,Tail,holdStart,true); }
        internal bool Valid { get { return End - Start >= 40; } }
        internal long At(long elapsed)
        {
            if (!Valid) return elapsed;
            if (Hold) return Math.Min(elapsed,Start);
            return elapsed < End ? elapsed : Start + (elapsed - Start) % (End - Start);
        }
    }

    public static class Renderer
    {
        // A revision's drawing data is frozen when validated. Updating text does
        // not reload the template or its bitmaps. The controller owns the clock.
        private sealed class Scene
        {
            public int Width, Height, End;
            public readonly List<Layer> Layers = new List<Layer>();
        }

        private sealed class Layer
        {
            public readonly List<Keyframe> Frames = new List<Keyframe>();
            public RectangleF Box;
            public int Start, End, Duration, ExitMs, FontSize, Opacity, Scale, Rotation, TextMs;
            public string Entrance, Exit, Easing, Text, Field, TextMode;
            public Color Color;
            public Bitmap Logo;
            public int ClipMs;
            public StringAlignment Alignment;
            public bool Rtl, AutoFit;
        }
        private struct Keyframe { public int At, X, Y, Opacity, Scale, Rotation; }

        private static readonly ConditionalWeakTable<Data, Scene> Scenes = new ConditionalWeakTable<Data, Scene>();
        private const string Common = "id kind x y width height startMs endMs entrance entranceMs exit exitMs easing opacity group locked frames scale rotation ";

        private static void Require(bool valid, string field)
        {
            if (!valid) throw new InvalidDataException(Ui.T("قيمة غير صالحة في قالب مدار · ") + field);
        }

        private static void CheckKeys(Data data, string allowed)
        {
            Require(data != null, Ui.T("البيانات"));
            var permitted = new HashSet<string>(allowed.Split(' '), StringComparer.Ordinal);
            foreach (string key in data.Keys) Require(permitted.Contains(key), Ui.T("بنية القالب"));
        }

        private static int Number(Data data, string key, int min, int max)
        {
            object raw;
            Require(data.TryGetValue(key, out raw) && (raw is int || raw is long || raw is decimal || raw is double), key);
            double n = Convert.ToDouble(raw, CultureInfo.InvariantCulture);
            Require(n >= min && n <= max && n == Math.Floor(n) && (!(raw is decimal) || (decimal)raw == (int)n), key);
            return (int)n;
        }

        private static string Read(Data data, string key, int limit, string pattern = null)
        {
            object raw;
            data.TryGetValue(key, out raw);
            string value = raw as string;
            Require(!String.IsNullOrWhiteSpace(value) && value.Length <= limit &&
                !Regex.IsMatch(value, @"[\x00-\x1f\x7f]") && (pattern == null || Regex.IsMatch(value, pattern)), key);
            return value;
        }

        private static uint BigEndian(byte[] bytes, int offset)
        {
            return ((uint)bytes[offset] << 24) | ((uint)bytes[offset + 1] << 16) |
                ((uint)bytes[offset + 2] << 8) | bytes[offset + 3];
        }

        private static Bitmap ReadLogo(string encoded)
        {
            // Enforce the same bounded, single-image 8-bit PNG subset as the
            // native document parser before passing any bytes to GDI+.
            Require(encoded.Length % 4 == 0 && Regex.IsMatch(encoded, @"^[a-zA-Z0-9+/]+={0,2}$"), Ui.T("ترميز الشعار"));
            byte[] bytes = Convert.FromBase64String(encoded);
            Require(bytes.Length >= 57 && bytes.Length <= 262144 && BigEndian(bytes, 0) == 0x89504e47 &&
                BigEndian(bytes, 4) == 0x0d0a1a0a && BigEndian(bytes, 8) == 13, Ui.T("صيغة الشعار"));
            uint width = BigEndian(bytes, 16), height = BigEndian(bytes, 20);
            Require(width > 0 && width <= 1024 && height > 0 && height <= 1024 && bytes[24] == 8 &&
                (bytes[25] == 2 || bytes[25] == 6) && bytes[26] == 0 && bytes[27] == 0 && bytes[28] == 0, Ui.T("أبعاد الشعار"));
            bool pixels = false, ended = false;
            for (int pos = 8; pos <= bytes.Length - 12; )
            {
                uint size = BigEndian(bytes, pos);
                Require(size <= bytes.Length - pos - 12, Ui.T("حجم بيانات الشعار"));
                string type = Encoding.ASCII.GetString(bytes, pos + 4, 4);
                Require(pos == 8 ? type == "IHDR" : type == "IDAT" || type == "IEND" ||
                    type == "sRGB" || type == "pHYs" || type == "gAMA" || type == "cHRM", Ui.T("محتوى الشعار"));
                pos += (int)size + 12;
                if (type == "IDAT" && size > 0) pixels = true;
                if (type == "IEND") { ended = pixels && size == 0 && pos == bytes.Length; break; }
            }
            Require(ended, Ui.T("خاتمة الشعار"));
            using (var stream = new MemoryStream(bytes, false))
            using (var decoded = Image.FromStream(stream, false, true))
            {
                Require(decoded.RawFormat.Guid == ImageFormat.Png.Guid && decoded.Width == width && decoded.Height == height, Ui.T("صورة الشعار"));
                return new Bitmap(decoded);
            }
        }

        private static Scene Parse(Data doc)
        {
            CheckKeys(doc, "schemaVersion name aspectRatio layers");
            Number(doc, "schemaVersion", 1, 1);
            Read(doc, "name", 100);
            bool wide = Read(doc, "aspectRatio", 5, @"^(16:9|9:16)$") == "16:9";
            var result = new Scene { Width = wide ? 1920 : 1080, Height = wide ? 1080 : 1920 };
            object raw;
            doc.TryGetValue("layers", out raw);
            IList rows = raw as IList;
            Require(rows != null && rows.Count > 0 && rows.Count <= 48, Ui.T("عدد الطبقات"));
            var ids = new HashSet<string>(StringComparer.Ordinal);
            var fields = new HashSet<string>(StringComparer.Ordinal);
            var logos = new Dictionary<string, Bitmap>(StringComparer.Ordinal);
            try
            {
                foreach (object item in rows)
                {
                    Data row = item as Data;
                    Require(row != null, Ui.T("بيانات الطبقة"));
                    string kind = Read(row, "kind", 5, @"^(shape|text|logo)$");
                    CheckKeys(row, Common + (kind == "logo" ? "png clipMs" : kind == "shape" ? "color" :
                        "color fontSize value field direction alignment fieldLabel fieldMin fieldMax fieldRequired textMode autoFit textMs"));
                    if (row.ContainsKey("group")) Read(row, "group", 64, @"\A[A-Za-z0-9_-]{1,64}\z");
                    if (row.ContainsKey("locked")) Require(row["locked"] is bool, Ui.T("قفل الطبقة"));
                    Require(ids.Add(Read(row, "id", 64, @"^[a-zA-Z0-9][a-zA-Z0-9_-]*$")), Ui.T("معرّف طبقة مكرر"));
                    int x = Number(row, "x", 0, result.Width - 1), y = Number(row, "y", 0, result.Height - 1);
                    Layer layer = new Layer();
                    layer.Box = new RectangleF(x, y, Number(row, "width", 1, result.Width - x), Number(row, "height", 1, result.Height - y));
                    layer.Start = Number(row, "startMs", 0, 86399999);
                    layer.End = Number(row, "endMs", layer.Start + 1, 86400000);
                    if (row.ContainsKey("entrance"))
                    {
                        layer.Entrance = Read(row, "entrance", 10, @"^(fade|reveal|slideRight|slideUp)$");
                        layer.Duration = Math.Min(Number(row, "entranceMs", 80, 3000), layer.End - layer.Start);
                    }
                    else Require(!row.ContainsKey("entranceMs"), Ui.T("مدة الحركة"));
                    layer.Easing = row.ContainsKey("easing") ? Read(row,"easing",8,@"\A(linear|smooth|easeOut)\z") : "easeOut";
                    layer.Opacity = row.ContainsKey("opacity") ? Number(row,"opacity",0,100) : 100;
                    layer.Scale = row.ContainsKey("scale") ? Number(row,"scale",1,400) : 100;
                    layer.Rotation = row.ContainsKey("rotation") ? Number(row,"rotation",-720,720) : 0;
                    if (row.ContainsKey("frames"))
                    {
                        var frames = row["frames"] as IList;
                        Require(frames != null && frames.Count >= 1 && frames.Count <= 12,Ui.T("إطارات الحركة"));
                        int last = 0;
                        layer.Frames.Add(new Keyframe { X=x, Y=y, Opacity=layer.Opacity, Scale=layer.Scale, Rotation=layer.Rotation });
                        foreach (object part in frames)
                        {
                            var frame = part as Data;
                            CheckKeys(frame,"at x y opacity scale rotation");
                            last = Number(frame,"at",last+1,100);
                            var prior = layer.Frames[layer.Frames.Count-1];
                            layer.Frames.Add(new Keyframe { At=last, X=Number(frame,"x",0,result.Width-(int)layer.Box.Width),
                                Scale=frame.ContainsKey("scale") ? Number(frame,"scale",1,400) : prior.Scale,
                                Rotation=frame.ContainsKey("rotation") ? Number(frame,"rotation",-720,720) : prior.Rotation,
                                Y=Number(frame,"y",0,result.Height-(int)layer.Box.Height), Opacity=Number(frame,"opacity",0,100) });
                        }
                    }
                    if (row.ContainsKey("exit"))
                    {
                        layer.Exit = Read(row,"exit",10,@"\A(fade|reveal|slideRight|slideUp)\z");
                        layer.ExitMs = Number(row,"exitMs",80,3000);
                        Require(layer.Duration + layer.ExitMs <= layer.End - layer.Start, Ui.T("تداخل حركات الطبقة"));
                    }
                    else Require(!row.ContainsKey("exitMs"), Ui.T("مدة الخروج"));
                    if (kind == "logo")
                    {
                        string encoded = Read(row, "png", 349528);
                        if (!logos.TryGetValue(encoded, out layer.Logo))
                            logos[encoded] = layer.Logo = ReadLogo(encoded);
                        if (row.ContainsKey("clipMs"))
                        {
                            layer.ClipMs = Number(row, "clipMs", 640, 4000);
                            Require(layer.Logo.Width % 4 == 0 && layer.Logo.Height % 4 == 0, Ui.T("أبعاد إطارات الفيديو"));
                        }
                    }
                    else
                    {
                        string rgb = Read(row, "color", 7, @"^#[a-fA-F0-9]{6}$");
                        layer.Color = Color.FromArgb(255, Color.FromArgb(Convert.ToInt32(rgb.Substring(1), 16)));
                    }
                    if (kind == "text")
                    {
                        layer.Text = Read(row, "value", 240);
                        if (row.ContainsKey("textMode"))
                            layer.TextMode = Read(row,"textMode",10,@"\A(clockUtc|clockLocal|ticker|words)\z");
                        if (row.ContainsKey("autoFit"))
                        {
                            Require(row["autoFit"] is bool,Ui.T("ضبط الخط"));
                            layer.AutoFit = (bool)row["autoFit"];
                        }
                        if (layer.TextMode == "ticker" || layer.TextMode == "words")
                            layer.TextMs = row.ContainsKey("textMs") ? Number(row,"textMs",160,120000) :
                                layer.TextMode == "ticker" ? layer.End-layer.Start : Math.Min(1500,layer.End-layer.Start);
                        else Require(!row.ContainsKey("textMs"), Ui.T("مدة حركة النص"));
                        if (layer.TextMode == "clockUtc" || layer.TextMode == "clockLocal")
                            Require(!row.ContainsKey("field"),Ui.T("الساعة غير قابلة للربط"));
                        layer.FontSize = Number(row, "fontSize", 8, 240);
                        layer.Rtl = Read(row, "direction", 3, @"^(rtl|ltr)$") == "rtl";
                        string align = Read(row, "alignment", 6, @"^(left|center|right)$");
                        layer.Alignment = align == "center" ? StringAlignment.Center :
                            (align == "right") == layer.Rtl ? StringAlignment.Near : StringAlignment.Far;
                        if (row.ContainsKey("field"))
                        {
                            layer.Field = Read(row, "field", 32, @"^[a-zA-Z][a-zA-Z0-9_]*$");
                            fields.Add(layer.Field);
                            Require(fields.Count <= 16 && layer.Field != "prototype" && layer.Field != "constructor", Ui.T("حقل التحرير"));
                            if (row.ContainsKey("fieldLabel")) Read(row,"fieldLabel",80);
                            if (row.ContainsKey("fieldRequired")) Require(row["fieldRequired"] is bool,Ui.T("حقل إلزامي"));
                            int min = row.ContainsKey("fieldMin") ? Number(row,"fieldMin",0,240) : 1;
                            int max = row.ContainsKey("fieldMax") ? Number(row,"fieldMax",1,240) : 240;
                            Require(min <= max,Ui.T("طول الحقل"));
                        }
                        else Require(!row.ContainsKey("fieldLabel") && !row.ContainsKey("fieldRequired") &&
                            !row.ContainsKey("fieldMin") && !row.ContainsKey("fieldMax"),Ui.T("خصائص الحقل"));
                    }
                    result.End = Math.Max(result.End, layer.End);
                    result.Layers.Add(layer);
                }
                return result;
            }
            catch
            {
                foreach (Bitmap logo in logos.Values) logo.Dispose();
                throw;
            }
        }

        public static void Validate(Dictionary<string, object> doc)
        {
            Require(doc != null, Ui.T("القالب"));
            lock (Scenes)
            {
                Scenes.Remove(doc);
                Scenes.Add(doc, Parse(doc));
            }
        }

        private static void DrawLogo(Graphics g, Bitmap image, RectangleF box, float alpha, int frame)
        {
            float scale = Math.Min(box.Width / image.Width, box.Height / image.Height);
            float w = image.Width * scale, h = image.Height * scale;
            float x = box.X + (box.Width - w) / 2, y = box.Y + (box.Height - h) / 2;
            var destination = new[] { new PointF(x, y), new PointF(x + w, y), new PointF(x, y + h) };
            using (var attributes = new ImageAttributes())
            {
                attributes.SetColorMatrix(new ColorMatrix { Matrix33 = alpha });
                attributes.SetWrapMode(WrapMode.TileFlipXY);
                RectangleF source = frame < 0 ? new RectangleF(0, 0, image.Width, image.Height)
                    : new RectangleF(frame % 4 * (image.Width / 4), frame / 4 * (image.Height / 4), image.Width / 4, image.Height / 4);
                lock (image) g.DrawImage(image, destination, source, GraphicsUnit.Pixel, attributes);
            }
        }

        private static float Ease(float t, string easing)
        {
            return easing == "linear" ? t : easing == "smooth" ? t*t*(3-2*t) : 1-(1-t)*(1-t)*(1-t);
        }

        private static void DrawText(Graphics g, Layer layer, string text, RectangleF box, Brush brush, long time)
        {
            if (layer.TextMode == "clockLocal" || layer.TextMode == "clockUtc")
                text = (layer.TextMode == "clockUtc" ? DateTime.UtcNow : DateTime.Now).ToString("HH:mm:ss", CultureInfo.InvariantCulture);
            using (var format = new StringFormat(StringFormatFlags.NoWrap | StringFormatFlags.NoClip))
            {
                if (layer.Rtl) format.FormatFlags |= StringFormatFlags.DirectionRightToLeft;
                format.Alignment = layer.Alignment;
                format.LineAlignment = StringAlignment.Center;
                format.Trimming = StringTrimming.None;
                int size = layer.FontSize;
                bool ticker = layer.TextMode == "ticker";
                if (layer.AutoFit)
                {
                    // Measure the entire line before revealing words, keeping the point size stable.
                    using (var original = new Font("Segoe UI", size, FontStyle.Regular, GraphicsUnit.Pixel))
                    {
                        var extent = g.MeasureString(text, original, PointF.Empty, format);
                        float factor = Math.Min(1,box.Height/Math.Max(1,extent.Height));
                        if (!ticker) factor = Math.Min(factor,box.Width/Math.Max(1,extent.Width));
                        size = Math.Max(1,(int)Math.Floor(size*factor));
                    }
                }
                if (layer.TextMode == "words" && time < layer.TextMs)
                {
                    string[] words = Regex.Split(text.Trim(), @"\s+");
                    text = String.Join(" ",words,0,1+(int)(time*words.Length/layer.TextMs));
                }
                using (var font = new Font("Segoe UI", size, FontStyle.Regular, GraphicsUnit.Pixel))
                {
                    if (ticker)
                    {
                        format.Alignment = StringAlignment.Center;
                        float width = g.MeasureString(text,font,PointF.Empty,format).Width;
                        float progress = (time % layer.TextMs)/(float)layer.TextMs;
                        float x = box.X - width/2 + (layer.Rtl ? progress : 1-progress)*(box.Width + width);
                        g.DrawString(text,font,brush,new PointF(x,box.Y + box.Height/2),format);
                    }
                    else g.DrawString(text,font,brush,box,format);
                }
            }
        }

        private static void DrawLayer(Graphics g, Layer layer, Dictionary<string, string> values, long elapsed,
            long exitElapsed = -1)
        {
            if (elapsed < layer.Start || elapsed >= layer.End) return;
            bool leaving = layer.ExitMs > 0 && elapsed >= layer.End - layer.ExitMs;
            float t = leaving ? 1 - (layer.End - elapsed) / (float)layer.ExitMs : layer.Duration == 0 ? 1 :
                Math.Min(1, (elapsed - layer.Start) / (float)layer.Duration);
            float eased = Ease(t,layer.Easing);
            float remaining = leaving ? eased : 1 - eased;
            float priorAlpha = 1;
            if (exitElapsed >= 0)
            {
                int duration = layer.ExitMs == 0 ? 320 : layer.ExitMs;
                if (exitElapsed >= duration) return;
                priorAlpha = 1 - remaining;
                remaining = Ease(exitElapsed / (float)duration, layer.Easing);
                leaving = true;
            }
            RectangleF box = layer.Box;
            float opacity = layer.Opacity;
            float scale = layer.Scale, rotation = layer.Rotation;
            float percent = 100f*(elapsed-layer.Start)/(layer.End-layer.Start);
            for (int i=1; i<layer.Frames.Count; ++i)
            {
                var current = layer.Frames[i];
                var previous = layer.Frames[i-1];
                float fraction = Ease(Math.Min(1,(percent-previous.At)/(current.At-previous.At)),layer.Easing);
                box.X = previous.X + (current.X-previous.X)*fraction;
                box.Y = previous.Y + (current.Y-previous.Y)*fraction;
                opacity = previous.Opacity + (current.Opacity-previous.Opacity)*fraction;
                scale = previous.Scale + (current.Scale-previous.Scale)*fraction;
                rotation = previous.Rotation + (current.Rotation-previous.Rotation)*fraction;
                if (percent <= current.At) break;
            }
            float alpha = priorAlpha * (1 - remaining) * opacity / 100f;
            if (alpha <= 0) return;
            string motion = leaving ? layer.Exit : layer.Entrance;
            if (motion == "slideRight") box.X += box.Width * remaining;
            if (motion == "slideUp") box.Y += (leaving ? -1 : 1) * box.Height * remaining;
            RectangleF clip = box;
            if (motion == "reveal") { clip.X += box.Width * remaining; clip.Width *= 1 - remaining; }
            GraphicsState state = g.Save();
            try
            {
                if (rotation != 0 || scale != 100)
                {
                    float x = box.X + box.Width/2, y = box.Y + box.Height/2;
                    g.TranslateTransform(x,y);
                    g.RotateTransform(rotation);
                    g.ScaleTransform(scale/100,scale/100);
                    g.TranslateTransform(-x,-y);
                }
                g.SetClip(clip, CombineMode.Intersect);
                if (layer.Logo != null)
                {
                    int frame = layer.ClipMs > 0 ? (int)((elapsed - layer.Start) % layer.ClipMs * 16 / layer.ClipMs) : -1;
                    DrawLogo(g, layer.Logo, box, alpha, frame);
                    return;
                }
                using (var brush = new SolidBrush(Color.FromArgb((int)Math.Round(alpha * 255), layer.Color)))
                {
                    if (layer.Text == null) { g.FillRectangle(brush, box); return; }
                    string text;
                    if (layer.Field == null || values == null || !values.TryGetValue(layer.Field, out text) || String.IsNullOrEmpty(text))
                        text = layer.Text;
                    Require(text.Length <= 480 && !Regex.IsMatch(text, @"[\x00-\x1f\x7f]"), Ui.T("النص"));
                    DrawText(g,layer,text,box,brush,elapsed-layer.Start);
                }
            }
            finally { g.Restore(state); }
        }

        // Repeat only the shared body of the template. Never replay an entrance or an exit.
        internal static LoopRange Range(Data doc)
        {
            Scene scene;
            lock (Scenes) scene = Scenes.GetValue(doc, Parse);
            int start = 0, end = scene.End, exit = 0, holdAt = 0;
            foreach (Layer layer in scene.Layers)
            {
                start = Math.Max(start, layer.Start + layer.Duration);
                // A word reveal must finish before holding. A moving ticker has
                // no complete static frame, so require normal or looping playback.
                if (layer.TextMode == "words") holdAt = Math.Max(holdAt,layer.Start + layer.TextMs);
                if (layer.TextMode == "ticker") holdAt = scene.End;
                end = Math.Min(end, layer.End - layer.ExitMs);
                exit = Math.Max(exit, layer.ExitMs == 0 ? 320 : layer.ExitMs);
            }
            return new LoopRange(start, end, exit, Math.Max(start,holdAt));
        }

        // Compose on the caller's surface without clearing previously drawn layers.
        public static void Draw(Graphics g, Rectangle bounds, Dictionary<string, object> doc,
            Dictionary<string, string> values, long elapsedMs)
        {
            DrawPhase(g, bounds, doc, values, elapsedMs, -1);
        }

        internal static void DrawPhase(Graphics g, Rectangle bounds, Dictionary<string, object> doc,
            Dictionary<string, string> values, long elapsedMs, long exitElapsed)
        {
            if (g == null) throw new ArgumentNullException("g");
            Require(doc != null, Ui.T("القالب"));
            if (bounds.Width <= 0 || bounds.Height <= 0 || elapsedMs < 0) return;
            Scene scene;
            lock (Scenes) scene = Scenes.GetValue(doc, Parse);
            float scale = Math.Min((float)bounds.Width / scene.Width, (float)bounds.Height / scene.Height);
            GraphicsState state = g.Save();
            try
            {
                g.PageUnit = GraphicsUnit.Pixel;
                g.CompositingMode = CompositingMode.SourceOver;
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.TranslateTransform(bounds.X + (bounds.Width - scene.Width * scale) / 2,
                    bounds.Y + (bounds.Height - scene.Height * scale) / 2);
                g.ScaleTransform(scale, scale);
                g.SetClip(new Rectangle(0, 0, scene.Width, scene.Height), CombineMode.Intersect);
                // Match NativePlayback: hold the final frame until the controller takes it out.
                long time = Math.Min(elapsedMs, scene.End - 1L);
                foreach (Layer layer in scene.Layers) DrawLayer(g, layer, values, time, exitElapsed);
            }
            finally { g.Restore(state); }
        }
    }
}
