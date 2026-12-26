using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using Data = System.Collections.Generic.Dictionary<string,object>;

namespace MadarGraphics
{
    internal static class ClipChecks
    {
        private static Color Tile(int i) { return Color.FromArgb(12+15*i,220-12*i,110+4*i); }
        private static Data Doc(int duration,int width)
        {
            using (var sheet=new Bitmap(width,128,PixelFormat.Format32bppArgb))
            using (var stream=new MemoryStream())
            {
                using (var canvas=Graphics.FromImage(sheet))
                    for (int i=0;i<16;i++)
                        using (var brush=new SolidBrush(Tile(i)))
                            canvas.FillRectangle(brush,i%4*32,i/4*32,32,32);
                sheet.Save(stream,ImageFormat.Png);
                var layer=new Data { {"id","clip"}, {"kind","logo"}, {"x",0}, {"y",0}, {"width",320}, {"height",320},
                    {"startMs",120}, {"endMs",12000}, {"clipMs",duration}, {"png",Convert.ToBase64String(stream.ToArray())} };
                return new Data { {"schemaVersion",1},{"aspectRatio","16:9"},{"name","clip"},{"layers",new[]{layer}} };
            }
        }
        private static void Reject(Data doc)
        {
            try { Renderer.Validate(doc); }
            catch (InvalidDataException) { return; }
            throw new Exception("Invalid sprite sheet was accepted.");
        }
        internal static void Run()
        {
            Reject(Doc(639,128));
            Reject(Doc(4001,128));
            Reject(Doc(1200,127));
            using (var surface=new Bitmap(480,270))
            using (var g=Graphics.FromImage(surface))
                foreach (int duration in new[]{640,1367,4000})
                {
                    Data doc=Doc(duration,128);
                    Renderer.Validate(doc);
                    for (int i=0;i<32;i++)
                    {
                        long elapsed=120+((long)i*duration+15)/16;
                        g.Clear(Color.Transparent);
                        Renderer.Draw(g,new Rectangle(Point.Empty,surface.Size),doc,null,elapsed);
                        if (surface.GetPixel(40,40).ToArgb()!=Tile(i%16).ToArgb())
                            throw new Exception("Sprite frame "+i+" mismatch for "+duration);
                    }
                }
            Console.WriteLine("PASS 16-cell logo clip ordering, second loop, 640/1367/4000ms, bounds and malformed grid");
        }
    }
}
