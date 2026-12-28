using System;
using System.Drawing;
using System.IO;
using System.Threading;

namespace MadarGraphics
{
    // No device enumeration, drivers, windows or live network in this test.
    internal static class OgrafChecks
    {
        private sealed class Fragments : MemoryStream
        {
            internal Fragments(byte[] bytes) : base(bytes,false) {}
            public override int Read(byte[] bytes,int offset,int count)
            {
                return base.Read(bytes,offset,Math.Min(32771,count));
            }
        }

        private sealed class Probe : IFrameSink
        {
            public int Interval { get { return 40; } }
            public string Name { get { return "synthetic"; } }
            public volatile bool Alpha, Cleared, Closed, Changed;
            public bool Stall;
            public int Count;
            public void Present(Bitmap frame)
            {
                if (Stall && Count==1) Thread.Sleep(2700);
                Color first = frame.GetPixel(0,0), last = frame.GetPixel(1919,1079);
                if (first.A==128 && first.R>=253 && first.G==0 && first.B==0 &&
                    last.A==255 && last.B==191 && frame.GetPixel(1,0).A==0) Alpha=true;
                if (Alpha && first.A==0 && last.A==0) Cleared=true;
                if (last.A==255 && last.B==66) Changed=true;
                Interlocked.Increment(ref Count);
            }
            public void Dispose() { Closed=true; }
        }

        private static void Require(bool ok,string message)
        {
            if (!ok) throw new Exception("OGraf: "+message);
        }
        internal static void Run()
        {
            string lease=@"Local\Madar.Test."+Guid.NewGuid().ToString("N");
            int attempts=0;
            Func<IFrameSink> create=()=>{ attempts++; return new Probe(); };
            using (var owner=new PhysicalOutput(lease,create))
            {
                bool busy=false;
                try { using (new PhysicalOutput(lease,create)) {} }
                catch (InvalidOperationException) { busy=true; }
                Require(busy && attempts==1,"second controller opened the same physical output");
            }
            using (new PhysicalOutput(lease,create)) Require(attempts==2,"clean close did not release the output");
            var bytes = new byte[1920*1080*4];
            bytes[2]=128; bytes[3]=128;
            bytes[bytes.Length-4]=191; bytes[bytes.Length-1]=255;
            var first = new Probe();
            var second = new Probe();
            int opens = 0;
            using (var pipe = new OgrafFrames())
            {
                Func<CancellationToken,IFrameSink> factory = token => Interlocked.Increment(ref opens)==1 ? first : second;
                Require(!pipe.Arm(0,factory),"armed without input");
                Require(pipe.ReadOne(new Fragments(new byte[bytes.Length])),"transparent frame rejected");
                Require(pipe.ReadOne(new Fragments(bytes)),"fragmented input rejected");
                using (var bitmap=new Bitmap(1920,1080))
                using (var canvas=Graphics.FromImage(bitmap))
                {
                    pipe.Preview(canvas,new Rectangle(0,0,1920,1080));
                    Require(bitmap.GetPixel(0,0).A==128 && bitmap.GetPixel(1919,1079).B==191,"preview did not show latest complete frame");
                }
                int permit = pipe.Ticket;
                Require(permit>0 && !pipe.Armed && opens==0,"preview started a device");
                Require(pipe.Arm(permit,factory),"confirmed preview failed");
                Require(SpinWait.SpinUntil(()=>first.Alpha,1000),"premultiplied red, transparent pixel or final blue pixel changed");
                using (var painting=new ManualResetEventSlim())
                using (var release=new ManualResetEventSlim())
                {
                    var painter=new Thread(()=>pipe.Preview(image=>{ painting.Set(); release.Wait(6500); }));
                    painter.Start();
                    try
                    {
                        Require(painting.Wait(1500),"preview did not start");
                        int before=first.Count;
                        bytes[bytes.Length-4]=66;
                        for (int i=0;i<13;i++)
                        {
                            Require(pipe.ReadOne(new Fragments(bytes)),"blocked preview interrupted input");
                            Thread.Sleep(90);
                        }
                        bytes[bytes.Length-4]=191;
                        Require(first.Changed && first.Count>=before+8 && pipe.Armed && pipe.Ticket==permit && painter.IsAlive,
                            "a frozen preview blocked or repeated output");
                        Require(SpinWait.SpinUntil(()=>first.Closed,3000) && painter.IsAlive,"stalled source remained armed while UI was blocked");
                    }
                    finally { release.Set(); painter.Join(); }
                }
                Require(first.Cleared && !pipe.Armed && pipe.Ticket==0,"stall did not clear output");
                Require(pipe.ReadOne(new Fragments(bytes)),"input did not recover");
                Require(!pipe.Arm(permit,factory) && !pipe.Armed && opens==1,"old confirmation reused after loss");
                Require(pipe.Arm(pipe.Ticket,factory),"explicit re-arm failed");
                Require(SpinWait.SpinUntil(()=>second.Alpha,1000),"re-armed preview incorrect");
                Require(!pipe.ReadOne(new Fragments(new byte[101])),"truncated frame was accepted");
                Require(pipe.Ended && !pipe.Armed && second.Cleared && second.Closed,"EOF did not disconnect");
                Require(!pipe.Arm(permit,factory) && opens==2,"device reopened after EOF");
            }
            using (var pipe = new OgrafFrames())
            {
                Require(pipe.ReadOne(new Fragments(bytes)),"initial frame missing");
                Require(!pipe.ReadOne(Stream.Null) && pipe.Ended && !pipe.Armed,"clean EOF ignored");
            }
            using (var pipe = new OgrafFrames())
            {
                var stalled=new Probe { Stall=true };
                Require(pipe.ReadOne(new Fragments(bytes)) && pipe.Arm(pipe.Ticket,token=>stalled),"stall setup failed");
                for(int i=0;i<55 && !pipe.Lost;i++) {
                    Thread.Sleep(90);
                    Require(pipe.ReadOne(new Fragments(bytes)),"unrelated input failure during output stall");
                }
                Require(pipe.Lost && !pipe.Armed && pipe.Blocked,"fresh input concealed a stalled sender");
                Require(!pipe.Arm(pipe.Ticket,token=>new Probe()),"automatic re-arm after failed output");
            }
            Console.WriteLine("PASS OGraf fragmented 1080p BGRA, straight alpha, latest preview, exclusive output, frozen preview continuity, stall clear, blocked driver, explicit re-arm, truncated and clean EOF. Synthetic sinks only.");
        }
    }
}
