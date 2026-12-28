using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Data=System.Collections.Generic.Dictionary<string,object>;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        // The route exists only on an inherited private pipe, after confirmation.
        // A project/file, device API request or standalone command line cannot arm it.
        internal static int RunClassicOutput()
        {
            return RunClassicOutput((target,key,token)=>new PhysicalOutput(()=>
                target.Length==0 ? (IFrameSink)new NdiOutput(token) : new SdiOutput(target,token,key)));
        }

        [DllImport("kernel32.dll",SetLastError=true)]
        private static extern bool GetNamedPipeServerProcessId(IntPtr pipe,out int processId);

        internal static int RunClassicOutput(Func<string,bool,CancellationToken,IFrameSink> open)
        {
            if (Environment.OSVersion.Platform!=PlatformID.Win32NT || GetFileType(GetStdHandle(-10))!=3 ||
                GetFileType(GetStdHandle(-11))!=3) return 2;
            try
            {
                int parentId;
                int producerId;
                if (!GetNamedPipeServerProcessId(GetStdHandle(-11),out parentId) ||
                    !GetNamedPipeServerProcessId(GetStdHandle(-10),out producerId) || producerId!=parentId) return 2;
                using (var parent=Process.GetProcessById(parentId))
                using (var self=Process.GetCurrentProcess())
                {
                    if (parent.Id==self.Id || parent.SessionId!=self.SessionId ||
                        !String.Equals(parent.MainModule.FileName,self.MainModule.FileName,StringComparison.OrdinalIgnoreCase))
                        return 2;
                    using (var commands=new BinaryReader(new BufferedStream(Console.OpenStandardInput()),Encoding.UTF8))
                    using (var replies=new BinaryWriter(new BufferedStream(Console.OpenStandardOutput()),Encoding.UTF8))
                        return new ClassicWorker().Serve(parent,commands,replies,open);
                }
            }
            catch (Exception) { return 3; }
        }

        private const int DeviceProtocol=0x4D470103;
        // The .NET Framework's redirected stdin writer can emit a BOM even
        // before the first byte of a binary message. Require a distinct header.
        private static bool ReadHeader(BinaryReader command,int protocol)
        {
            byte first=command.ReadByte();
            if(first==0xef) {
                if(command.ReadByte()!=0xbb || command.ReadByte()!=0xbf)return false;
                first=command.ReadByte();
            } else if(first==0xff) {
                if(command.ReadByte()!=0xfe)return false;
                first=command.ReadByte();
            }
            return first==(protocol&255) && command.ReadByte()==((protocol>>8)&255)
                && command.ReadUInt16()==(protocol>>16);
        }
        private const byte Heartbeat=0, SceneChange=1, Finish=2, ArmDevice=3, InspectSender=4;
        private const int MaxDocument=16*1024*1024, MaxLayers=100, MaxPacket=32*1024*1024;
        private static readonly UTF8Encoding WireUtf8=new UTF8Encoding(false,true);

        private static long AgeMs(long stamp)
        {
            long now=Stopwatch.GetTimestamp();
            if (stamp<=0 || stamp>now) throw new InvalidDataException();
            return (long)((now-stamp)*1000.0/Stopwatch.Frequency);
        }

        private static string ReadBounded(BinaryReader input,int max)
        {
            int length=input.ReadInt32();
            if (length<0 || length>max) throw new InvalidDataException();
            var bytes=input.ReadBytes(length);
            if (bytes.Length!=length) throw new EndOfStreamException();
            return WireUtf8.GetString(bytes);
        }

        private static void WriteBounded(BinaryWriter writer,string text,int max)
        {
            byte[] bytes=WireUtf8.GetBytes(text);
            if (bytes.Length>max) throw new InvalidDataException();
            writer.Write(bytes.Length);
            writer.Write(bytes);
        }

        // Only changed frame plans cross the process boundary. Documents shared
        // across cues are serialized once, and released when no longer referenced.
        private sealed class ClassicLink
        {
            private sealed class Plan
            {
                internal Run[] Runs;
                internal long At, Stamp;
            }
            private volatile Plan latest;
            private readonly string target;
            private readonly bool key;
            private Dictionary<Data,int> existing=new Dictionary<Data,int>();
            private int id;
            internal ClassicLink(string target,bool key) { this.target=target; this.key=key; }

            internal void Publish(FrameOutput client,Run[] runs,long at)
            {
                latest=new Plan { Runs=runs, At=at, Stamp=Stopwatch.GetTimestamp() };
                client.Signal();
            }

            private void SendPlan(BinaryWriter command,Plan plan)
            {
                if (plan.Runs.Length>MaxLayers) throw new InvalidDataException();
                var used=new Dictionary<Data,int>();
                var serializer=new JavaScriptSerializer { MaxJsonLength=MaxDocument, RecursionLimit=18 };
                command.Write(plan.Stamp);
                command.Write(plan.At);
                command.Write(plan.Runs.Length);
                foreach (var run in plan.Runs)
                {
                    int index;
                    var doc=run.Cue.Doc;
                    bool fresh=!existing.TryGetValue(doc,out index) && !used.TryGetValue(doc,out index);
                    if (fresh) index=checked(++id);
                    used[doc]=index;
                    command.Write(fresh ? -index : index);
                    if (fresh) WriteBounded(command,serializer.Serialize(doc),MaxDocument);
                    command.Write(run.Begin);
                    command.Write(run.End);
                    command.Write(run.ExitAt);
                    command.Write(run.Hidden);
                    command.Write((byte)(run.Loop==null ? 0 : run.Loop.Hold ? 2 : 1));
                    command.Write(run.Values.Count);
                    foreach (var pair in run.Values)
                    {
                        WriteBounded(command,pair.Key,64);
                        WriteBounded(command,pair.Value,1024);
                    }
                }
                existing=used;
            }

            // This is a background thread independent of the WinForms message
            // pump. The UI never serializes documents or waits on individual frames.
            internal void Relay(FrameOutput client,CancellationToken token,WaitHandle wake)
            {
                string path;
                using (var self=Process.GetCurrentProcess()) path=self.MainModule.FileName;
                token.ThrowIfCancellationRequested();
                using (var child=Process.Start(new ProcessStartInfo(path,"--classic-output") {
                    UseShellExecute=false, CreateNoWindow=true, RedirectStandardInput=true, RedirectStandardOutput=true }))
                {
                    try
                    {
                        using (var writer=new BinaryWriter(new BufferedStream(child.StandardInput.BaseStream),WireUtf8))
                        using (var replies=new BinaryReader(new BufferedStream(child.StandardOutput.BaseStream),WireUtf8))
                        {
                            token.ThrowIfCancellationRequested();
                            writer.Write(DeviceProtocol);
                            long requested=Stopwatch.GetTimestamp();
                            writer.Write(requested);
                            WriteBounded(writer,target,1024);
                            writer.Write(key);
                            writer.Flush();
                            // Opening a pipe is not consent. Do not activate a
                            // device if the operator cancelled while bootstrapping.
                            if (replies.ReadInt32()!=DeviceProtocol || AgeMs(requested)>1500) throw new IOException();
                            token.ThrowIfCancellationRequested();
                            writer.Write(ArmDevice);
                            writer.Flush();
                            Plan sent=null;
                            bool inspecting=false;
                            while (!token.IsCancellationRequested)
                            {
                                var plan=latest;
                                if (plan!=sent)
                                {
                                    writer.Write(SceneChange);
                                    SendPlan(writer,plan);
                                    sent=plan;
                                }
                                else if (client.NdiStatusPending && !inspecting)
                                {
                                    inspecting=true;
                                    writer.Write(InspectSender);
                                }
                                else writer.Write(Heartbeat);
                                writer.Flush();
                                if (replies.ReadInt32()!=DeviceProtocol) throw new IOException();
                                client.Name=ReadBounded(replies,2048);
                                client.Late=replies.ReadInt32();
                                client.Sent=replies.ReadInt32();
                                if (replies.ReadBoolean())
                                {
                                    if (!inspecting) throw new InvalidDataException();
                                    client.CompleteNdiStatus(ReadBounded(replies,1024),replies.ReadInt32());
                                    inspecting=false;
                                }
                                wake.WaitOne(90);
                            }
                            writer.Write(Finish);
                            writer.Flush();
                            if (replies.ReadInt32()!=Finish) throw new IOException();
                            client.Sent=replies.ReadInt32();
                            client.Late=replies.ReadInt32();
                        }
                        if (!child.WaitForExit(1000) || child.ExitCode!=0) throw new IOException();
                    }
                    finally
                    {
                        // A broken pipe also makes the child clear and release.
                        // Never start a replacement on ambiguous shutdown.
                        if (!child.HasExited) child.StandardInput.Close();
                    }
                }
            }
        }

        // The only process touching a classic device. A stalled *UI* has no
        // bearing on timing. Losing the controller or its pipe ends the lease.
        private sealed class ClassicWorker
        {
            private Dictionary<int,Data> existing=new Dictionary<int,Data>();
            private long heartbeat=Stopwatch.GetTimestamp();
            private FrameOutput output;
            private int stopping;

            private Run[] ReadScene(BinaryReader command)
            {
                int count=command.ReadInt32();
                if (count<0 || count>MaxLayers) throw new InvalidDataException();
                var runs=new Run[count];
                var used=new Dictionary<int,Data>();
                var serializer=new JavaScriptSerializer {MaxJsonLength=MaxDocument, RecursionLimit=18};
                int budget=MaxPacket;
                for(int i=0;i<count;i++)
                {
                    int index=command.ReadInt32();
                    Data doc;
                    if (index<0)
                    {
                        index=checked(-index);
                        if (existing.ContainsKey(index) || used.ContainsKey(index)) throw new InvalidDataException();
                        string json=ReadBounded(command,Math.Min(budget,MaxDocument));
                        budget-=WireUtf8.GetByteCount(json);
                        doc=serializer.DeserializeObject(json) as Data;
                        Renderer.Validate(doc);
                    }
                    else if (!existing.TryGetValue(index,out doc) && !used.TryGetValue(index,out doc))
                        throw new InvalidDataException();
                    used[index]=doc;
                    var run=new Run {Cue=new Cue {Doc=doc}, Begin=command.ReadInt64(), End=command.ReadInt64(),
                        ExitAt=command.ReadInt64(), Hidden=command.ReadBoolean(), Values=new Dictionary<string,string>()};
                    if (run.Begin<0 || run.End<run.Begin || run.ExitAt< -1) throw new InvalidDataException();
                    byte motion=command.ReadByte();
                    if (motion>2) throw new InvalidDataException();
                    if (motion!=0)
                    {
                        run.Loop=Renderer.Range(doc);
                        if (motion==2) run.Loop=run.Loop.AsHold();
                        if (!run.Loop.Valid) throw new InvalidDataException();
                    }
                    int fields=command.ReadInt32();
                    if (fields<0 || fields>16) throw new InvalidDataException();
                    for (int n=0;n<fields;n++) run.Values.Add(ReadBounded(command,64),ReadBounded(command,1024));
                    runs[i]=run;
                }
                existing=used;
                return runs;
            }

            private bool Release()
            {
                if (Interlocked.Exchange(ref stopping,1)!=0) return false;
                if (output==null) return true;
                output.Dispose();
                return !output.Failed;
            }

            internal int Serve(Process parent,BinaryReader command,BinaryWriter reply,
                Func<string,bool,CancellationToken,IFrameSink> open)
            {
                using (var watchdog=new System.Threading.Timer(_=>{
                    if (Volatile.Read(ref stopping)!=0) return;
                    if (AgeMs(Interlocked.Read(ref heartbeat))<3000 && !parent.HasExited) return;
                    Release();
                    Environment.Exit(4);
                },null,200,200))
                {
                    try
                    {
                        if(!ReadHeader(command,DeviceProtocol))return 2;
                        long stamp=command.ReadInt64();
                        var target=ReadBounded(command,1024);
                        bool key=command.ReadBoolean();
                        if (key && target.Length==0 || AgeMs(stamp)>1500 || parent.HasExited) return 2;
                        reply.Write(DeviceProtocol);
                        reply.Flush();
                        if (command.ReadByte()!=ArmDevice || AgeMs(stamp)>1500 || parent.HasExited) return 2;
                        output=new FrameOutput(token=>open(target,key,token));
                        bool played=false,inspecting=false;
                        while (true)
                        {
                            byte kind=command.ReadByte();
                            if (kind==Finish) break;
                            if (kind==SceneChange)
                            {
                                long created=command.ReadInt64(), start=command.ReadInt64();
                                var plan=ReadScene(command);
                                long delay=AgeMs(created);
                                if (delay>2000 || start<0) return 3;
                                output.Publish(delegate(System.Drawing.Graphics g,System.Drawing.Rectangle bounds,long ms) {
                                    foreach (var run in plan) run.Draw(g,bounds,ms);
                                },checked(start+delay));
                                played|=plan.Length>0;
                            }
                            else if (kind==InspectSender)
                            {
                                inspecting=true;
                                if (!output.RequestNdiStatus()) output.CompleteNdiStatus("",-1);
                            }
                            else if (kind!=Heartbeat) return 2;
                            if (!output.CheckDeviceProgress() || (!played && AgeMs(stamp)>=60000)) return 3;
                            Interlocked.Exchange(ref heartbeat,Stopwatch.GetTimestamp());
                            reply.Write(DeviceProtocol);
                            WriteBounded(reply,output.Name,2048);
                            reply.Write(output.Late);
                            reply.Write(output.Sent);
                            bool report=inspecting && !output.NdiStatusPending;
                            reply.Write(report);
                            if (report)
                            {
                                WriteBounded(reply,output.NdiSourceName ?? "",1024);
                                reply.Write(output.NdiConnections);
                                inspecting=false;
                            }
                            reply.Flush();
                        }
                        if (!Release()) return 4;
                        reply.Write((int)Finish);
                        reply.Write(output.Sent);
                        reply.Write(output.Late);
                        reply.Flush();
                        return 0;
                    }
                    finally { Release(); }
                }
            }
        }
    }
}
