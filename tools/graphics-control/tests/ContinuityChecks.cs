using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace MadarGraphics
{
    internal static class ContinuityChecks
    {
        private static void CheckNativeFormat()
        {
            bool called=false;
            using (var image=new Bitmap(1920,1080,PixelFormat.Format32bppArgb))
            {
                image.SetPixel(0,0,Color.FromArgb(116,242,86,30));
                image.SetPixel(1,0,Color.FromArgb(255,26,17,8));
                NdiOutput.SendFrame(image,IntPtr.Zero,delegate(IntPtr ignored,ref NdiOutput.Video v){
                    called=true;
                    var bytes=new byte[12];
                    Marshal.Copy(v.Pixels,bytes,0,12);
                    SafetyChecks.Assert(v.Format==0x41524742 && v.Stride==7680 && v.Width==1920 && v.Height==1080 &&
                        v.Numerator==25 && v.Denominator==1 && v.Scan==1 && bytes[0]==30 && bytes[1]==86 && bytes[2]==242 &&
                        bytes[3]==116 && bytes[4]==8 && bytes[7]==255 && bytes[11]==0,"NDI straight BGRA was modified.");
                });
            }
            SafetyChecks.Assert(called && SdiOutput.Eligible("DeckLink 8K Pro",1,0,true,true) &&
                !SdiOutput.Eligible("DeckLink 8K Pro",1,0,true,false) && !SdiOutput.Eligible("UltraStudio",1,0,false,false) &&
                !SdiOutput.Eligible("DeckLink Mini",2,0,false,true) && !SdiOutput.Eligible("DeckLink",1,1,false,true) &&
                !SdiOutput.Eligible("DeckLinkFake",1,0,true,true),"DeckLink eligibility.");
        }

        internal static bool Ink(string address)
        {
            using (var client=new WebClient{Proxy=null})
            using (var stream=new MemoryStream(client.DownloadData(address+"frame.png")))
            using (var image=new Bitmap(stream))
                return Ink(image);
        }
        internal static bool Ink(Bitmap image)
        {
            for(int y=0; y<image.Height; y+=10)
                for(int x=0;x<image.Width;x+=10)
                    if (image.GetPixel(x,y).A>0) return true;
            return false;
        }
        internal static void Run(string sample)
        {
            CheckNativeFormat();
            string folder=Path.Combine(Path.GetTempPath(),"mc-"+Guid.NewGuid().ToString("N").Substring(0,16));
            Directory.CreateDirectory(folder);
            try
            {
                string file=Path.Combine(folder,"tc.txt");
                File.WriteAllText(file,"00:00:01:13\r\n");
                SafetyChecks.Assert(Timecode25.Read(file)==1520 && Timecode25.Parse("23:59:59:24")==86399960 &&
                    Timecode25.Parse("00:00:00:25")==-1 && Timecode25.Parse("24:00:00:00")==-1,"Invalid 25fps code.");
                File.SetLastWriteTimeUtc(file,DateTime.UtcNow.AddSeconds(-30));
                SafetyChecks.Assert(Timecode25.Read(file)<0,"Stale timecode.");
                using (var window=new ControlWindow())
                {
                    window.Opacity=0;
                    window.ShowInTaskbar=false;
                    window.Show();
                    window.EnableJournal(folder);
                    window.LoadShow(Show.Read(Path.Combine(Path.GetDirectoryName(sample),"studio.madar.json")));
                    window.CheckContinuityModes(folder);
                }
                string log=File.ReadAllText(Directory.GetFiles(Path.Combine(folder,"Journal"),"*.jsonl")[0]);
                SafetyChecks.Assert(log.Contains("\"urgent\"") && log.Contains("\"cut\"") && log.Contains("\"output_failure\"") &&
                    !log.Contains("token") && !log.Contains("http") && !log.Contains("مستقبل"),"Incomplete or disclosing audit log.");
                string[] recordings=Directory.GetFiles(folder,"frames.csv",SearchOption.AllDirectories);
                SafetyChecks.Assert(recordings.Length==1 && File.ReadAllLines(recordings[0]).Length>1,"No recording.");
                bool content=false;
                foreach (string frame in Directory.GetFiles(Path.GetDirectoryName(recordings[0]),"*.png"))
                    using (var bitmap=new Bitmap(frame))
                        if (Ink(bitmap) && bitmap.GetPixel(0,0).A==0) { content=true; break; }
                SafetyChecks.Assert(content,"Missing transparent recording.");
            }
            finally { Directory.Delete(folder,true); }
            Console.WriteLine("PASS NDI straight BGRA bytes, synthetic DeckLink gate, timecode, urgent priority, isolated alpha feeds, warm failover, journal and transparent recording");
        }
    }

    public sealed partial class ControlWindow
    {
        internal void CheckContinuityModes(string folder)
        {
            var cue=Selected;
            next.PerformClick();
            var other=Selected;
            previous.PerformClick();
            StartChannel(-1);
            StartChannel(other.Layer);
            StartRecording(folder);
            var recorder=recording;
            StartOutput(token=>new SafetyChecks.FakeSink(),false);
            var primary=feed;
            DeviceChecks.Until(()=>channels[-1].Ready && channels[other.Layer].Ready && feed.Ready);
            int sent=channels[-1].Sent;
            workMode.SelectedIndex=1;
            ExerciseDialog(()=>take.PerformClick(),dialog=>
                ((Button)FindControl(dialog,c=>c is Button && c.Text=="تأكيد الدخول")).PerformClick());
            SafetyChecks.Assert(Active && Selected!=cue && running[0].Cue==cue,"Program mode failed to advance.");
            DeviceChecks.Until(()=>recorder.Failed || !Active || (channels[-1].Sent>=sent+4 && recorder.Sent>=3));
            SafetyChecks.Assert(!recorder.Failed && recording!=null && feed==primary,"Recorder failed: "+recorder.Failure+" / "+primary.Failure+" / "+status.Text);
            SafetyChecks.Assert(ContinuityChecks.Ink(channels[-1].Address) && !ContinuityChecks.Ink(channels[other.Layer].Address),"Isolated channel leaked another layer.");
            feed.Failed=true;
            MonitorOutput();
            SafetyChecks.Assert(Active && feed==null && channels[-1].Ready,"Synthetic primary failure stopped backup.");
            queue.SelectedIndex=1;
            workMode.SelectedIndex=2;
            StartConfirmed(new List<Cue>{other},false,null,Renderer.Range(other.Doc));
            SafetyChecks.Assert(other.Layer<cue.Layer && running.Count==2 && running[1].Priority &&
                running[1].Cue==other,"Urgent overlay did not have priority.");
            remove.PerformClick();
            StopPlayback("Done");
            SafetyChecks.Assert(recording==null && !Active,"Recording did not stop.");
        }
    }
}
