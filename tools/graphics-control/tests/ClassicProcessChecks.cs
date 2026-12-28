using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Threading;
using Data = System.Collections.Generic.Dictionary<string,object>;

namespace MadarGraphics
{
    // This entry point is compiled only into CheckPortable, never MadarGraphics.exe.
    // Never initialize hardware, even if arguments or test data name a real device.
    internal static class ClassicProcessChecks
    {
        internal sealed class Probe : IFrameSink, INdiFeedback
        {
            readonly EventWaitHandle white, clear, released;
            readonly MemoryMappedFile stats;
            bool hadContent, empty;
            readonly bool stall;
            int frames, gaps, blank;
            int inspections;
            long last, worst;
            internal Probe(string id)
            {
                if (!id.StartsWith("MadarTest-",StringComparison.Ordinal)) throw new InvalidDataException();
                stall=id.StartsWith("MadarTest-Stall-",StringComparison.Ordinal);
                white = EventWaitHandle.OpenExisting(id+"-white");
                clear = EventWaitHandle.OpenExisting(id+"-clear");
                released = EventWaitHandle.OpenExisting(id+"-release");
                if (id.StartsWith("MadarTest-Soak-",StringComparison.Ordinal))
                    stats=MemoryMappedFile.OpenExisting(id+"-stats");
            }
            public string Name { get { return "probe-"+Process.GetCurrentProcess().Id; } }
            public int Interval { get { return 40; } }
            public void ReadNdiStatus(out string name,out int connections)
            {
                name="اسم تجريبي (QA)";
                connections=++inspections;
            }
            public void Present(Bitmap image)
            {
                if (stall && frames==1) { white.Set(); Thread.Sleep(10000); }
                empty=image.GetPixel(80,80).A==0;
                if (!empty) { hadContent=true; white.Set(); }
                if (empty && hadContent) clear.Set();
                long now=Stopwatch.GetTimestamp();
                if (!empty && last>0)
                {
                    long interval=now-last;
                    if (interval*1000>Stopwatch.Frequency*60) gaps++;
                    worst=Math.Max(worst,interval);
                }
                if (!empty) last=now;
                if (empty && hadContent) blank++;
                frames++;
            }
            public void Dispose()
            {
                if (stats!=null) using (stats)
                using (var view=stats.CreateViewAccessor())
                {
                    view.Write(0,frames);
                    view.Write(4,gaps);
                    view.Write(8,blank);
                    view.Write(16,worst);
                }
                if (empty) released.Set();
                white.Dispose(); clear.Dispose(); released.Dispose();
            }
        }
        internal static int Child()
        {
            return ControlWindow.RunClassicOutput((target,key,token)=>new Probe(target));
        }
        internal static void Run()
        {
            var sink=new SafetyChecks.FakeSink();
            using (var output=new FrameOutput(token=>sink))
            {
                output.Publish((g,rect,ms)=>g.Clear(Color.White),0);
                SafetyChecks.Assert(SpinWait.SpinUntil(()=>sink.SeenContent,3000),"No test frame");
                output.Publish((g,rect,ms)=>{ throw new InvalidOperationException("Simulated renderer failure"); },0);
                SafetyChecks.Assert(SpinWait.SpinUntil(()=>output.Failed,3000),"Unexpected renderer recovery");
            }
            SafetyChecks.Assert(sink.Cleared && sink.Disposed,"Uncleared last frame after draw failure");
            var broken=new SafetyChecks.FakeSink { FailOnContent=true };
            using (var output=new FrameOutput(token=>broken))
            {
                SafetyChecks.Assert(SpinWait.SpinUntil(()=>output.Ready,3000),"No initial clear frame");
                output.Publish((g,rect,ms)=>g.Clear(Color.White),0);
                SafetyChecks.Assert(SpinWait.SpinUntil(()=>output.Failed,3000),"Failure not detected");
            }
            SafetyChecks.Assert(broken.Disposed && broken.SeenContent && !broken.Cleared,
                "A driver that threw received a second send");
            ControlWindow.TestClassicDriverStall();
            ControlWindow.TestClassicOutputProcess();
            ControlWindow.TestClassicHandshake(false);
            ControlWindow.TestClassicHandshake(true);
            Console.WriteLine("PASS separate synthetic output process, no UI pump, timed clear, playback updates, disconnect, cancelled start, expired heartbeat, renderer failure clear, stalled driver");
        }
        internal static void Soak(string argument)
        {
            int seconds;
            if (!Int32.TryParse(argument,out seconds) || seconds<1 || seconds>28800)
                throw new ArgumentOutOfRangeException("seconds");
            ControlWindow.TestClassicOutputProcess(seconds);
        }
    }

    public sealed partial class ControlWindow
    {
        internal static void TestClassicDriverStall()
        {
            string id="MadarTest-Stall-"+Guid.NewGuid().ToString("N");
            using (var stalled=new EventWaitHandle(false,EventResetMode.ManualReset,id+"-white"))
            using (var clear=new EventWaitHandle(false,EventResetMode.ManualReset,id+"-clear"))
            using (var released=new EventWaitHandle(false,EventResetMode.ManualReset,id+"-release"))
            using (var output=new FrameOutput(new ClassicLink(id,false).Relay))
            {
                SafetyChecks.Assert(stalled.WaitOne(4000),"Synthetic driver did not stall");
                SafetyChecks.Assert(SpinWait.SpinUntil(()=>output.Failed,7000) && !output.Ready,
                    "Heartbeats alone kept a stalled output ready");
            }
        }

        // Simulate a client that opens the link then either cancels before arm
        // or stops sending heartbeats. Its process and pipes remain alive.
        internal static void TestClassicHandshake(bool arm)
        {
            string id="MadarTest-"+Guid.NewGuid().ToString("N"),path;
            using (var self=Process.GetCurrentProcess()) path=self.MainModule.FileName;
            using (var white=new EventWaitHandle(false,EventResetMode.ManualReset,id+"-white"))
            using (var clear=new EventWaitHandle(false,EventResetMode.ManualReset,id+"-clear"))
            using (var released=new EventWaitHandle(false,EventResetMode.ManualReset,id+"-release"))
            using (var child=Process.Start(new ProcessStartInfo(path,"--classic-output") {
                UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true }))
            using (var writer=new BinaryWriter(child.StandardInput.BaseStream,WireUtf8))
            using (var reader=new BinaryReader(child.StandardOutput.BaseStream,WireUtf8))
            {
                writer.Write(DeviceProtocol);
                writer.Write(Stopwatch.GetTimestamp());
                WriteBounded(writer,id,1024);
                writer.Write(false);
                writer.Flush();
                SafetyChecks.Assert(reader.ReadInt32()==DeviceProtocol,"Wrong worker version");
                writer.Write(arm ? ArmDevice : Finish);
                writer.Flush();
                SafetyChecks.Assert(child.WaitForExit(8000) && child.ExitCode==(arm?4:2),
                    "Worker did not close safely on lost heartbeat or rejected handshake");
                SafetyChecks.Assert(!white.WaitOne(0) && released.WaitOne(0)==arm,
                    "Unexpected device activity or unreleased sink");
            }
        }

        internal static void TestClassicOutputProcess(int seconds=0)
        {
            var shape=new Data {{"id","badge"},{"kind","shape"},{"color","#ffffff"},{"x",0},{"y",0},
                {"width",200},{"height",200},{"startMs",0},{"endMs",60000}};
            var doc=new Data {{"schemaVersion",1},{"name","synthetic"},{"aspectRatio","16:9"},{"layers",new[]{shape}}};
            Renderer.Validate(doc);
            var run=new Run {Cue=new Cue {Doc=doc,Layer=2},Values=new Dictionary<string,string>(),End=700};
            string id=(seconds>0?"MadarTest-Soak-":"MadarTest-")+Guid.NewGuid().ToString("N");
            using (var stats=seconds>0?MemoryMappedFile.CreateNew(id+"-stats",32):null)
            using (var white=new EventWaitHandle(false,EventResetMode.ManualReset,id+"-white"))
            using (var clear=new EventWaitHandle(false,EventResetMode.ManualReset,id+"-clear"))
            using (var released=new EventWaitHandle(false,EventResetMode.ManualReset,id+"-release"))
            {
                var link=new ClassicLink(id,false);
                var output=new FrameOutput(link.Relay);
                var elapsed=new Stopwatch();
                using (output)
                {
                    SafetyChecks.Assert(SpinWait.SpinUntil(()=>output.Ready || output.Failed,8000) && output.Ready,
                        "Synthetic worker failed to open: "+output.Failure);
                    SafetyChecks.Assert(output.Name.StartsWith("probe-") &&
                        output.Name!="probe-"+Process.GetCurrentProcess().Id,"Output did not run in its own process");
                    int before=output.Sent;
                    if (seconds>0)
                    {
                        run.End=long.MaxValue;
                        run.Loop=Renderer.Range(doc);
                        link.Publish(output,new[]{run},0);
                        SafetyChecks.Assert(white.WaitOne(3000),"No first frame");
                        Console.WriteLine("Synthetic soak started {0:O}, seconds={1}, worker={2}",DateTime.UtcNow,seconds,output.Name);
                        elapsed.Start();
                        long reportAt=60000;
                        while (elapsed.ElapsedMilliseconds<1000L*seconds)
                        {
                            Thread.Sleep((int)Math.Min(1000,Math.Max(1,1000L*seconds-elapsed.ElapsedMilliseconds)));
                            SafetyChecks.Assert(output.Ready && !clear.WaitOne(0),"Lost signal in soak");
                            if (elapsed.ElapsedMilliseconds>=reportAt)
                            {
                                Console.WriteLine("Progress {0:O}, elapsedMs={1}, frames={2}, late={3}",
                                    DateTime.UtcNow,elapsed.ElapsedMilliseconds,output.Sent,output.Late);
                                reportAt+=60000;
                            }
                        }
                        elapsed.Stop();
                    }
                    else
                    {
                        link.Publish(output,new[]{run},0);
                        SafetyChecks.Assert(white.WaitOne(1500),"Worker did not draw synthetic scene");
                        SafetyChecks.Assert(clear.WaitOne(1800) && output.Sent>=before+4,"Worker needed a GUI tick to expire");
                        white.Reset(); clear.Reset();
                        var loop=run.Copy();
                        loop.End=long.MaxValue;
                        loop.Loop=Renderer.Range(doc);
                        link.Publish(output,new[]{loop},0);
                        SafetyChecks.Assert(white.WaitOne(1500),"Cached, looping scene not displayed");
                        var hidden=loop.Copy(); hidden.Hidden=true;
                        link.Publish(output,new[]{hidden},0);
                        SafetyChecks.Assert(clear.WaitOne(1500),"Hidden layer remained visible");
                        white.Reset(); clear.Reset();
                        link.Publish(output,new[]{loop},0);
                        SafetyChecks.Assert(white.WaitOne(1500),"Shown layer not restored");
                        SafetyChecks.Assert(output.NdiSourceName==null && output.NdiConnections==-1 && output.RequestNdiStatus(),
                            "Diagnostics were not opt-in");
                        SafetyChecks.Assert(SpinWait.SpinUntil(()=>!output.NdiStatusPending,2000)
                            && output.NdiSourceName=="اسم تجريبي (QA)" && output.NdiConnections==1,
                            "Diagnostic source name and connection count did not cross process boundary");
                        SafetyChecks.Assert(output.RequestNdiStatus() && SpinWait.SpinUntil(()=>!output.NdiStatusPending,2000)
                            && output.NdiConnections==2,"Repeated monitoring returned stale data");
                        Thread.Sleep(3500); // Longer than the heartbeat lease; no WinForms message processing.
                        SafetyChecks.Assert(!clear.WaitOne(0) && output.Ready,"UI stall stopped the worker");
                    }
                }
                SafetyChecks.Assert(!output.Failed && released.WaitOne(1000) && clear.WaitOne(0),
                    "Final clear or release not confirmed: "+output.Failure);
                if (seconds>0) using (var view=stats.CreateViewAccessor())
                {
                    // FrameOutput counts frames before its final transparent disconnect frame.
                    int presented=view.ReadInt32(0)-1;
                    int dropped=output.Sent-presented;
                    Console.WriteLine("Synthetic 1080p25 {0} ms, sent={1}, received={2}, late={3}, dropped={4}, gaps>60ms={5}, maxGapMs={6:F1}, cleared=yes",
                        elapsed.ElapsedMilliseconds,output.Sent,presented,output.Late,dropped,view.ReadInt32(4),
                        view.ReadInt64(16)*1000.0/Stopwatch.Frequency);
                    SafetyChecks.Assert(dropped==0 && view.ReadInt32(8)==1 && presented>=seconds*25,
                        "Lost frame, unexpected clear or insufficient throughput");
                }
            }
        }
    }
}
