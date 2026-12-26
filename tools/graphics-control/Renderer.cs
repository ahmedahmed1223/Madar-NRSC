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
            public RectangleF Box;
            public int Start, End, Duration, FontSize;
            public string Entrance, Text, Field;
            public Color Color;
            public Bitmap Logo;
            public StringAlignment Alignment;
            public bool Rtl;
        }

        private static readonly ConditionalWeakTable<Data, Scene> Scenes = new ConditionalWeakTable<Data, Scene>();
        private const string Common = "id kind x y width height startMs endMs entrance entranceMs ";

        private static void Require(bool valid, string field)
        {
            if (!valid) throw new InvalidDataException("قيمة غير صالحة في قالب مدار · " + field);
        }

        private static void CheckKeys(Data data, string allowed)
        {
            Require(data != null, "البيانات");
            var permitted = new HashSet<string>(allowed.Split(' '), StringComparer.Ordinal);
            foreach (string key in data.Keys) Require(permitted.Contains(key), "بنية القالب");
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
            Require(encoded.Length % 4 == 0 && Regex.IsMatch(encoded, @"^[a-zA-Z0-9+/]+={0,2}$"), "ترميز الشعار");
            byte[] bytes = Convert.FromBase64String(encoded);
            Require(bytes.Length >= 57 && bytes.Length <= 262144 && BigEndian(bytes, 0) == 0x89504e47 &&
                BigEndian(bytes, 4) == 0x0d0a1a0a && BigEndian(bytes, 8) == 13, "صيغة الشعار");
            uint width = BigEndian(bytes, 16), height = BigEndian(bytes, 20);
            Require(width > 0 && width <= 1024 && height > 0 && height <= 1024 && bytes[24] == 8 &&
                (bytes[25] == 2 || bytes[25] == 6) && bytes[26] == 0 && bytes[27] == 0 && bytes[28] == 0, "أبعاد الشعار");
            bool pixels = false, ended = false;
            for (int pos = 8; pos <= bytes.Length - 12; )
            {
                uint size = BigEndian(bytes, pos);
                Require(size <= bytes.Length - pos - 12, "حجم بيانات الشعار");
                string type = Encoding.ASCII.GetString(bytes, pos + 4, 4);
                Require(pos == 8 ? type == "IHDR" : type == "IDAT" || type == "IEND" ||
                    type == "sRGB" || type == "pHYs" || type == "gAMA" || type == "cHRM", "محتوى الشعار");
                pos += (int)size + 12;
                if (type == "IDAT" && size > 0) pixels = true;
                if (type == "IEND") { ended = pixels && size == 0 && pos == bytes.Length; break; }
            }
            Require(ended, "خاتمة الشعار");
            using (var stream = new MemoryStream(bytes, false))
            using (var decoded = Image.FromStream(stream, false, true))
            {
                Require(decoded.RawFormat.Guid == ImageFormat.Png.Guid && decoded.Width == width && decoded.Height == height, "صورة الشعار");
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
            Require(rows != null && rows.Count > 0 && rows.Count <= 48, "عدد الطبقات");
            var ids = new HashSet<string>(StringComparer.Ordinal);
            var fields = new HashSet<string>(StringComparer.Ordinal);
            var logos = new Dictionary<string, Bitmap>(StringComparer.Ordinal);
            try
            {
                foreach (object item in rows)
                {
                    Data row = item as Data;
                    Require(row != null, "بيانات الطبقة");
                    string kind = Read(row, "kind", 5, @"^(shape|text|logo)$");
                    CheckKeys(row, Common + (kind == "logo" ? "png" : kind == "shape" ? "color" :
                        "color fontSize value field direction alignment"));
                    Require(ids.Add(Read(row, "id", 64, @"^[a-zA-Z0-9][a-zA-Z0-9_-]*$")), "معرّف طبقة مكرر");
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
                    else Require(!row.ContainsKey("entranceMs"), "مدة الحركة");
                    if (kind == "logo")
                    {
                        string encoded = Read(row, "png", 349528);
                        if (!logos.TryGetValue(encoded, out layer.Logo))
                            logos[encoded] = layer.Logo = ReadLogo(encoded);
                    }
                    else
                    {
                        string rgb = Read(row, "color", 7, @"^#[a-fA-F0-9]{6}$");
                        layer.Color = Color.FromArgb(255, Color.FromArgb(Convert.ToInt32(rgb.Substring(1), 16)));
                    }
                    if (kind == "text")
                    {
                        layer.Text = Read(row, "value", 240);
                        layer.FontSize = Number(row, "fontSize", 8, 240);
                        layer.Rtl = Read(row, "direction", 3, @"^(rtl|ltr)$") == "rtl";
                        string align = Read(row, "alignment", 6, @"^(left|center|right)$");
                        layer.Alignment = align == "center" ? StringAlignment.Center :
                            (align == "right") == layer.Rtl ? StringAlignment.Near : StringAlignment.Far;
                        if (row.ContainsKey("field"))
                        {
                            layer.Field = Read(row, "field", 32, @"^[a-zA-Z][a-zA-Z0-9_]*$");
                            fields.Add(layer.Field);
                            Require(fields.Count <= 16 && layer.Field != "prototype" && layer.Field != "constructor", "حقل التحرير");
                        }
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
            Require(doc != null, "القالب");
            lock (Scenes)
            {
                Scenes.Remove(doc);
                Scenes.Add(doc, Parse(doc));
            }
        }

        private static void DrawLogo(Graphics g, Bitmap image, RectangleF box, float alpha)
        {
            float scale = Math.Min(box.Width / image.Width, box.Height / image.Height);
            float w = image.Width * scale, h = image.Height * scale;
            float x = box.X + (box.Width - w) / 2, y = box.Y + (box.Height - h) / 2;
            var destination = new[] { new PointF(x, y), new PointF(x + w, y), new PointF(x, y + h) };
            using (var attributes = new ImageAttributes())
            {
                attributes.SetColorMatrix(new ColorMatrix { Matrix33 = alpha });
                attributes.SetWrapMode(WrapMode.TileFlipXY);
                lock (image) g.DrawImage(image, destination, new RectangleF(0, 0, image.Width, image.Height), GraphicsUnit.Pixel, attributes);
            }
        }

        private static void DrawLayer(Graphics g, Layer layer, Dictionary<string, string> values, long elapsed)
        {
            if (elapsed < layer.Start || elapsed >= layer.End) return;
            float remaining = layer.Duration == 0 ? 0 :
                (float)Math.Pow(1 - Math.Min(1, (elapsed - layer.Start) / (double)layer.Duration), 3);
            if (remaining >= 1) return;
            RectangleF box = layer.Box;
            if (layer.Entrance == "slideRight") box.X += box.Width * remaining;
            if (layer.Entrance == "slideUp") box.Y += box.Height * remaining;
            RectangleF clip = box;
            if (layer.Entrance == "reveal") { clip.X += box.Width * remaining; clip.Width *= 1 - remaining; }
            GraphicsState state = g.Save();
            try
            {
                g.SetClip(clip, CombineMode.Intersect);
                if (layer.Logo != null) { DrawLogo(g, layer.Logo, box, 1 - remaining); return; }
                using (var brush = new SolidBrush(Color.FromArgb((int)Math.Round((1 - remaining) * 255), layer.Color)))
                {
                    if (layer.Text == null) { g.FillRectangle(brush, box); return; }
                    string text;
                    if (layer.Field == null || values == null || !values.TryGetValue(layer.Field, out text) || String.IsNullOrEmpty(text))
                        text = layer.Text;
                    Require(text.Length <= 480 && !Regex.IsMatch(text, @"[\x00-\x1f\x7f]"), "النص");
                    using (var font = new Font("Segoe UI", layer.FontSize, FontStyle.Regular, GraphicsUnit.Pixel))
                    using (var format = new StringFormat(StringFormatFlags.NoWrap | StringFormatFlags.NoClip))
                    {
                        if (layer.Rtl) format.FormatFlags |= StringFormatFlags.DirectionRightToLeft;
                        format.Alignment = layer.Alignment;
                        format.LineAlignment = StringAlignment.Center;
                        format.Trimming = StringTrimming.None;
                        g.DrawString(text, font, brush, box, format);
                    }
                }
            }
            finally { g.Restore(state); }
        }

        // Compose on the caller's surface without clearing previously drawn layers.
        public static void Draw(Graphics g, Rectangle bounds, Dictionary<string, object> doc,
            Dictionary<string, string> values, long elapsedMs)
        {
            if (g == null) throw new ArgumentNullException("g");
            Require(doc != null, "القالب");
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
                foreach (Layer layer in scene.Layers) DrawLayer(g, layer, values, time);
            }
            finally { g.Restore(state); }
        }
    }
}
