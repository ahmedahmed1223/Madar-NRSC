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
            private readonly byte[] header={77,68,71,49,0,0,0,0};
            private int sent;
            internal Fragments(byte[] bytes,int scope=0) : base(bytes,false)
            {
                BitConverter.GetBytes(scope).CopyTo(header,4);
            }
            public override int Read(byte[] bytes,int offset,int count)
            {
                if (sent<header.Length)
                {
                    int n=Math.Min(3,Math.Min(header.Length-sent,count));
                    Buffer.BlockCopy(header,sent,bytes,offset,n);
                    sent+=n;
                    return n;
                }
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
            var blank = new byte[bytes.Length];
            bytes[2]=128; bytes[3]=128;
            bytes[bytes.Length-4]=191; bytes[bytes.Length-1]=255;
            var first = new Probe();
            var second = new Probe();
            int opens = 0;
            using (var pipe = new OgrafFrames())
            {
                Func<CancellationToken,IFrameSink> factory = token => Interlocked.Increment(ref opens)==1 ? first : second;
                Require(!pipe.Arm(0,factory),"armed without input");
                Require(pipe.Route=="unknown","missing input reported as ready");
                Require(pipe.ReadOne(new Fragments(blank)) && pipe.ArmTicket==0 && !pipe.Arm(pipe.Ticket,factory),
                    "transparent frame of pending rehearsal unlocked the device");
                Require(pipe.ReadOne(new Fragments(bytes,-1)) && pipe.ArmTicket==0,
                    "last painted local scene was mistaken for a cleared stage");
                Require(pipe.ReadOne(new Fragments(bytes)),"fragmented input rejected");
                using (var bitmap=new Bitmap(1920,1080))
                using (var canvas=Graphics.FromImage(bitmap))
                {
                    pipe.Preview(canvas,new Rectangle(0,0,1920,1080));
                    Require(bitmap.GetPixel(0,0).A==128 && bitmap.GetPixel(1919,1079).B==191,"preview did not show latest complete frame");
                }
                Require(!pipe.Arm(pipe.Ticket,factory),"local graphic permitted activation");
                Require(pipe.ReadOne(new Fragments(blank,-1)),"idle stage rejected");
                int permit = pipe.ArmTicket;
                Require(permit>0 && !pipe.Armed && opens==0,"preview started a device");
                Require(pipe.Route.StartsWith("local:"),"preview reported live without a sink");
                Require(pipe.Arm(permit,factory),"confirmed preview failed");
                Require(pipe.ReadOne(new Fragments(bytes)) && SpinWait.SpinUntil(()=>first.Count>=3,1000) && !first.Alpha,
                    "late rehearsal frame escaped onto the armed sink");
                Require(pipe.ReadOne(new Fragments(bytes,1)),"authorized picture rejected");
                Require(SpinWait.SpinUntil(()=>first.Alpha,1000),"premultiplied red, transparent pixel or final blue pixel changed");
                Require(SpinWait.SpinUntil(()=>pipe.Route.StartsWith("live:"),500),"accepted frame missing live status");
                string firstRoute=pipe.Route;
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
                            Require(pipe.ReadOne(new Fragments(bytes,1)),"blocked preview interrupted input");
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
                Require(pipe.Route=="unknown","stalled input reported ready");
                Require(pipe.ReadOne(new Fragments(blank,-1)),"input did not recover");
                Require(!pipe.Arm(permit,factory) && !pipe.Armed && opens==1,"old confirmation reused after loss");
                Require(pipe.Arm(pipe.Ticket,factory),"explicit re-arm failed");
                Require(pipe.ReadOne(new Fragments(bytes,1)) && SpinWait.SpinUntil(()=>second.Count>=3,1000) && !second.Alpha,
                    "old session frame reached re-armed device");
                Require(pipe.ReadOne(new Fragments(bytes,2)),"fresh scene after re-arm rejected");
                Require(SpinWait.SpinUntil(()=>second.Alpha,1000),"re-armed preview incorrect");
                Require(SpinWait.SpinUntil(()=>pipe.Route.StartsWith("live:"),500) && pipe.Route!=firstRoute,"stale route after recovery");
                Require(!pipe.ReadOne(new Fragments(new byte[101])),"truncated frame was accepted");
                Require(pipe.Ended && !pipe.Armed && second.Cleared && second.Closed,"EOF did not disconnect");
                Require(pipe.Route=="unknown","EOF left live status");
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
                Require(pipe.ReadOne(new Fragments(blank,-1)) && pipe.Arm(pipe.Ticket,token=>stalled),"stall setup failed");
                for(int i=0;i<55 && !pipe.Lost;i++) {
                    Thread.Sleep(90);
                    Require(pipe.ReadOne(new Fragments(bytes,1)),"unrelated input failure during output stall");
                }
                Require(pipe.Lost && !pipe.Armed && pipe.Blocked,"fresh input concealed a stalled sender");
                Require(!pipe.Arm(pipe.Ticket,token=>new Probe()),"automatic re-arm after failed output");
            }
            Console.WriteLine("PASS OGraf device gate rejects pending/local/stale-session frames, fragmented 1080p BGRA, straight alpha, latest preview, exclusive output, frozen preview continuity, stall clear, blocked driver, explicit re-arm, truncated and clean EOF. Synthetic sinks only.");
        }
    }
}
