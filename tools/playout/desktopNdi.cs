// Optional standalone bridge. Depends on the installed x64 NDI Tools runtime.
// Each pair contains one UYVY 1080p25 picture and 40 ms of 48 kHz s16le stereo.
// Both payloads have a one-byte tag (v then a) and a little-endian uint32 length.
using System;
using System.IO;
using System.Runtime.InteropServices;

namespace MadarPlayout
{
    internal static class NdiFrames
    {
        [StructLayout(LayoutKind.Sequential)]
        internal struct Video
        {
            internal int Width, Height, Format, Numerator, Denominator;
            internal float Aspect;
            internal int Scan;
            internal long Timecode;
            internal IntPtr Pixels;
            internal int Stride;
            internal IntPtr Metadata;
            internal long Timestamp;
        }
        [StructLayout(LayoutKind.Sequential)]
        internal struct Audio
        {
            internal int Rate, Channels, Samples;
            internal long Timecode;
            internal IntPtr Data;
            internal int Stride;
            internal IntPtr Metadata;
            internal long Timestamp;
        }
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] internal delegate void Picture(IntPtr sender,ref Video frame);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] internal delegate void Sound(IntPtr sender,ref Audio frame);

        private static void Fill(Stream input,byte[] bytes,int length) {
            for (int i=0;i<length;) {
                int read = input.Read(bytes,i,length-i);
                if (read<=0) throw new InvalidDataException();
                i+=read;
            }
        }
        internal static void Read(Stream input,IntPtr sender,Picture video,Sound audio) {
            const int rate=48000, fps=25, block=rate/fps;
            var header=new byte[4];
            var bytes=new byte[1920*1080*2];
            var pcm=new byte[block*4];
            var planes=new float[block*2];
            // Both v2 APIs consume buffers synchronously; no asynchronous buffer hand-off.
            var pixels=GCHandle.Alloc(bytes, GCHandleType.Pinned);
            var samples=GCHandle.Alloc(planes, GCHandleType.Pinned);
            try {
                var v = new Video { Width=1920, Height=1080, Format=0x59565955, Numerator=fps, Denominator=1,
                    Aspect=16f/9, Scan=1, Pixels=pixels.AddrOfPinnedObject(), Stride=3840 };
                var a = new Audio { Rate=rate, Channels=2, Samples=block, Stride=block*sizeof(float),
                    Data=samples.AddrOfPinnedObject() };
                long timecode=0;
                while (true) {
                    int tag=input.ReadByte();
                    if (tag<0) return;
                    if (tag!='v') throw new InvalidDataException();
                    Fill(input,header,4);
                    if (BitConverter.ToInt32(header,0)!=bytes.Length) throw new InvalidDataException();
                    Fill(input,bytes,bytes.Length);
                    if (input.ReadByte()!='a') throw new InvalidDataException();
                    Fill(input,header,4);
                    if (BitConverter.ToInt32(header,0)!=pcm.Length) throw new InvalidDataException();
                    Fill(input,pcm,pcm.Length);
                    // NDI planar float, SMPTE reference +4 dBu at -20 dBFS.
                    const float scale=10f/32768f;
                    for(int i=0;i<block;i++) {
                        planes[i]=BitConverter.ToInt16(pcm,i*4)*scale;
                        planes[i+block]=BitConverter.ToInt16(pcm,i*4+2)*scale;
                    }
                    // Buffer the whole pair before either callback. Only video clocks
                    // delivery. Both timecodes share one origin in 100 ns UTC ticks.
                    if (timecode==0) timecode=DateTime.UtcNow.Ticks-new DateTime(1970,1,1).Ticks;
                    v.Timecode=a.Timecode=timecode;
                    video(sender,ref v);
                    audio(sender,ref a);
                    timecode+=TimeSpan.TicksPerSecond/fps;
                }
            } finally { samples.Free(); pixels.Free(); }
        }
    }

    internal static class Program
    {
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] private static extern IntPtr LoadLibraryEx(string path,IntPtr file,int flags);
        [DllImport("kernel32.dll",ExactSpelling=true)] private static extern IntPtr GetProcAddress(IntPtr library,string name);
        [DllImport("kernel32.dll")] private static extern bool FreeLibrary(IntPtr library);
        [StructLayout(LayoutKind.Sequential)]
        private struct Settings { internal IntPtr Name, Groups; internal byte ClockVideo, ClockAudio; }
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate byte Init();
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate IntPtr Create(ref Settings settings);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void Destroy(IntPtr source);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void Shutdown();
        private static T Function<T>(IntPtr library,string name) where T:class {
            IntPtr address=GetProcAddress(library,"NDIlib_"+name);
            if (address==IntPtr.Zero) throw new EntryPointNotFoundException();
            return (T)(object)Marshal.GetDelegateForFunctionPointer(address,typeof(T));
        }
        private static int Main(string[] args) {
            bool rehearsal=args.Length==1 && args[0]=="--test-105";
            if (!Environment.Is64BitProcess || !Console.IsInputRedirected || (args.Length!=0 && !rehearsal)) return 2;
            string dir=Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            if (!Path.IsPathRooted(dir) || dir.StartsWith(@"\\")) return 3;
            string file=Path.Combine(dir,@"NDI\NDI 6 Tools\Runtime\Processing.NDI.Lib.x64.dll");
            if (!File.Exists(file)) return 3;
            IntPtr library=LoadLibraryEx(file,IntPtr.Zero,0x100|0x800);
            if (library==IntPtr.Zero) return 3;
            IntPtr name=IntPtr.Zero, sender=IntPtr.Zero, group=IntPtr.Zero;
            Shutdown shutdown=null;
            Destroy destroy=null;
            try {
                var close=Function<Shutdown>(library,"destroy");
                destroy=Function<Destroy>(library,"send_destroy");
                var create=Function<Create>(library,"send_create");
                var video=Function<NdiFrames.Picture>(library,"send_send_video_v2");
                var audio=Function<NdiFrames.Sound>(library,"send_send_audio_v2");
                if (Function<Init>(library,"initialize")()==0) return 3;
                shutdown=close;
                name=Marshal.StringToHGlobalAnsi(rehearsal ? "Madar TEST 105" : "Madar Playout");
                if(rehearsal)group=Marshal.StringToHGlobalAnsi("MadarTEST105");
                // WebM arrives in bursts. Clock video at its declared rate, never pace both streams.
                var settings=new Settings { Name=name, Groups=group, ClockVideo=1 };
                sender=create(ref settings);
                if (sender==IntPtr.Zero) return 3;
                Console.WriteLine("ready");
                using(var input=Console.OpenStandardInput()) NdiFrames.Read(input,sender,video,audio);
                return 0;
            } catch (InvalidDataException) {return 4;}
            catch (IOException) {return 5;}
            catch {return 3;}
            finally {
                if (sender!=IntPtr.Zero) destroy(sender);
                if (name!=IntPtr.Zero) Marshal.FreeHGlobal(name);
                if (group!=IntPtr.Zero) Marshal.FreeHGlobal(group);
                if (shutdown!=null) shutdown();
                FreeLibrary(library);
            }
        }
    }
}
