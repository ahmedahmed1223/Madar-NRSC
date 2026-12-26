using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using Data = System.Collections.Generic.Dictionary<string, object>;

namespace MadarGraphics
{
    internal static class DesignerChecks
    {
        private static int Draw(Data doc, int time, int left, int right, int top, int bottom)
        {
            Renderer.Validate(doc);
            using (var surface = new Bitmap(1920,1080))
            {
                using (var g = Graphics.FromImage(surface))
                    Renderer.Draw(g, new Rectangle(0,0,1920,1080), doc, null, time);
                int count = 0;
                for(int x=left;x<right;++x)
                    for(int y=top;y<bottom;++y)
                        if(surface.GetPixel(x,y).A > 10) ++count;
                return count;
            }
        }
        private static void Reject(Data doc)
        {
            try { Renderer.Validate(doc); }
            catch (InvalidDataException) { return; }
            throw new InvalidOperationException("Unexpected designer data accepted");
        }
        internal static void Run()
        {
            var frame = new Data { {"at",100}, {"x",100}, {"y",100}, {"opacity",100}, {"rotation",180}, {"scale",200} };
            var row = new Data { {"id","box"}, {"kind","shape"}, {"color","#ffffff"}, {"x",100}, {"y",100},
                {"width",200}, {"height",80}, {"startMs",0}, {"endMs",2000}, {"easing","linear"}, {"frames",new[] { frame }} };
            var doc = new Data { {"schemaVersion",1}, {"aspectRatio","16:9"}, {"name","test"}, {"layers",new[] { row }} };
            if (Draw(doc,0,150,250,10,80) != 0 || Draw(doc,1000,150,250,10,80) < 6000)
                throw new InvalidOperationException("Rotation and scale missing from output");
            frame["scale"]=0; Reject(doc);
            row.Remove("frames"); row["kind"]="text"; row["fontSize"]=60; row["autoFit"]=true;
            row["direction"]="ltr"; row["alignment"]="left"; row["value"]="One TWO THREE";
            row["textMode"]="words"; row["textMs"]=1200;
            if(Draw(doc,50,100,300,100,180) >= Draw(doc,1400,100,300,100,180))
                throw new InvalidOperationException("Word reveal missing");
            row["textMode"]="ticker";
            if(Draw(doc,0,100,300,100,180) != 0 || Draw(doc,600,100,300,100,180)==0)
                throw new InvalidOperationException("Ticker did not cross the frame");
            row["textMode"]="clockUtc"; Reject(doc); row.Remove("textMs");
            if(Draw(doc,0,100,300,100,180)==0) throw new InvalidOperationException("Clock missing");
            row["field"]="guest"; Reject(doc);
            row.Remove("field"); row["textMode"]="url"; Reject(doc);
        }
    }
}
