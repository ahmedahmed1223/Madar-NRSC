// Optional standalone bridge. Depends on the installed x64 NDI Tools runtime.
// Framing: ASCII v/a, LE uint32 length, UYVY 1080p25 or 48 kHz s16le stereo.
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
            const int rate=48000;
            var header=new byte[4];
            var bytes=new byte[1920*1080*2];
            var planes=new float[rate*2];
            // Both v2 APIs consume buffers synchronously; no asynchronous buffer hand-off.
            var pixels=GCHandle.Alloc(bytes, GCHandleType.Pinned);
            var samples=GCHandle.Alloc(planes, GCHandleType.Pinned);
            try {
                var v = new Video { Width=1920, Height=1080, Format=0x59565955, Numerator=25, Denominator=1,
                    Aspect=16f/9, Scan=1, Timecode=Int64.MaxValue, Pixels=pixels.AddrOfPinnedObject(), Stride=3840 };
                var a = new Audio { Rate=rate, Channels=2, Timecode=Int64.MaxValue, Data=samples.AddrOfPinnedObject() };
                while (true) {
                    int tag=input.ReadByte();
                    if (tag<0) return;
                    Fill(input,header,4);
                    int size=BitConverter.ToInt32(header,0);
                    if (tag=='v' && size==bytes.Length) {
                        Fill(input,bytes,size);
                        video(sender,ref v);
                    } else if (tag=='a' && size>0 && size<=rate*4 && size%4==0) {
                        Fill(input,bytes,size);
                        a.Samples=size/4;
                        a.Stride=a.Samples*sizeof(float);
                        // NDI planar float, SMPTE reference +4 dBu at -20 dBFS.
                        const float scale=10f/32768f;
                        for(int i=0;i<a.Samples;i++) {
                            planes[i]=BitConverter.ToInt16(bytes,i*4)*scale;
                            planes[i+a.Samples]=BitConverter.ToInt16(bytes,i*4+2)*scale;
                        }
                        audio(sender,ref a);
                    } else throw new InvalidDataException();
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
            if (!Environment.Is64BitProcess || !Console.IsInputRedirected || args.Length!=0) return 2;
            string dir=Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            if (!Path.IsPathRooted(dir) || dir.StartsWith(@"\\")) return 3;
            string file=Path.Combine(dir,@"NDI\NDI 6 Tools\Runtime\Processing.NDI.Lib.x64.dll");
            if (!File.Exists(file)) return 3;
            IntPtr library=LoadLibraryEx(file,IntPtr.Zero,0x100|0x800);
            if (library==IntPtr.Zero) return 3;
            IntPtr name=IntPtr.Zero, sender=IntPtr.Zero;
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
                name=Marshal.StringToHGlobalAnsi("Madar Playout");
                // The pipe is already clocked by the real-time host. Do not pace audio and video twice.
                var settings=new Settings { Name=name };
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
                if (shutdown!=null) shutdown();
                FreeLibrary(library);
            }
        }
    }
}
