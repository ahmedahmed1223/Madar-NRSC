// Receive-only helper. Uses the station's installed NDI 6 runtime. Commands
// are explicit: --list discovers sources, --receive reads one name on stdin.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace MadarPlayout {
    internal static class LiveInputNdi {
        [StructLayout(LayoutKind.Sequential)] struct Finder {
            internal byte Local;
            internal IntPtr Groups, Extra;
        }
        [StructLayout(LayoutKind.Sequential)] struct Receiver {
            internal IntPtr Name, Url;
            internal int Format, Bandwidth;
            internal byte Fields;
            internal IntPtr ReceiverName;
        }
        [StructLayout(LayoutKind.Sequential)] internal struct Video {
            internal int Width, Height, Format, Numerator, Denominator;
            internal float Aspect;
            internal int Scan;
            internal long Timecode;
            internal IntPtr Pixels;
            internal int Stride;
            internal IntPtr Metadata;
            internal long Timestamp;
        }
        [StructLayout(LayoutKind.Sequential)] internal struct Audio {
            internal int Rate, Channels, Samples;
            internal long Timecode;
            internal IntPtr Data;
            internal int Stride;
            internal IntPtr Metadata;
            internal long Timestamp;
        }
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr LoadLibraryEx(string path,IntPtr file,int flags);
        [DllImport("kernel32.dll",ExactSpelling=true)] static extern IntPtr GetProcAddress(IntPtr library,string name);
        [DllImport("kernel32.dll")] static extern bool FreeLibrary(IntPtr library);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate byte Init();
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void Shutdown();
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr Find(ref Finder options);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr Names(IntPtr finder,out uint count);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr Create(ref Receiver options);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr Start(IntPtr rx);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void Destroy(IntPtr instance);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void CaptureVideo(IntPtr sync,ref Video video,int format);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void FreeVideo(IntPtr sync,ref Video video);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void CaptureAudio(IntPtr sync,ref Audio audio,int rate,int channels,int length);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void FreeAudio(IntPtr sync,ref Audio audio);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Connections(IntPtr rx);
        static T Bind<T>(IntPtr dll,string symbol) where T:class {
            IntPtr ptr=GetProcAddress(dll,"NDIlib_"+symbol);
            if(ptr==IntPtr.Zero)throw new EntryPointNotFoundException();
            return (T)(object)Marshal.GetDelegateForFunctionPointer(ptr,typeof(T));
        }

        static void Discover(IntPtr dll) {
            var free=Bind<Destroy>(dll,"find_destroy");
            var list=Bind<Names>(dll,"find_get_current_sources");
            var config=new Finder { Local=1 };
            var find=Bind<Find>(dll,"find_create_v2")(ref config);
            if(find==IntPtr.Zero)throw new InvalidOperationException();
            try {
                Thread.Sleep(1800);
                uint count;
                IntPtr sources=list(find,out count);
                if(sources==IntPtr.Zero)return;
                Console.OutputEncoding=new UTF8Encoding(false);
                var buffer=new byte[1024];
                for(int i=0;i<count&&i<128;i++){
                    IntPtr name=Marshal.ReadIntPtr(sources,i*2*IntPtr.Size);
                    if(name==IntPtr.Zero)continue;
                    int n=0;
                    while(n<buffer.Length&&(buffer[n]=Marshal.ReadByte(name,n))!=0)n++;
                    if(n==0||n==buffer.Length)continue;
                    string item=Encoding.UTF8.GetString(buffer,0,n);
                    if(item.Length<=250&&item.IndexOfAny(new[]{'\r','\n'})<0)Console.WriteLine(item);
                }
            } finally {free(find);}
        }
        // Reuse high-volume buffers. One picture and one paired stereo block
        // (48 kHz / 25) cross the pipe together, never two independently timed reads.
        internal sealed class Writer : IDisposable {
            readonly byte[] pcm=new byte[1920*8];
            readonly float[] planes=new float[1920*2];
            readonly MemoryStream buffer=new MemoryStream(256*1024);
            readonly ImageCodecInfo jpeg=Array.Find(ImageCodecInfo.GetImageEncoders(),c=>c.FormatID==ImageFormat.Jpeg.Guid);
            readonly EncoderParameters quality=new EncoderParameters(1);
            internal Writer(){quality.Param[0]=new EncoderParameter(System.Drawing.Imaging.Encoder.Quality,90L);}
            internal void Write(BinaryWriter pipe,Video video,Audio audio){
                bool alpha=video.Format==0x41524742; // BGRA or BGRX
                if((!alpha&&video.Format!=0x58524742)||video.Width<1||video.Height<1||
                   video.Width>4096||video.Height>2160||video.Stride<video.Width*4||
                   video.Stride>32768||video.Pixels==IntPtr.Zero) throw new InvalidDataException();
                if(audio.Data!=IntPtr.Zero){
                    if(audio.Rate!=48000||audio.Samples!=1920||audio.Channels!=2||
                       audio.Stride<1920*4||audio.Stride>1024*1024)throw new InvalidDataException();
                    Marshal.Copy(audio.Data,planes,0,1920);
                    Marshal.Copy(IntPtr.Add(audio.Data,audio.Stride),planes,1920,1920);
                    // Undo the SMPTE reference scaling used by the sender.
                    for(int i=0;i<planes.Length;i++){
                        float s=planes[i]*.1f;
                        planes[i]=Single.IsNaN(s)?0:Math.Max(-1f,Math.Min(1f,s));
                    }
                    Buffer.BlockCopy(planes,0,pcm,0,pcm.Length);
                } else Array.Clear(pcm,0,pcm.Length);
                buffer.SetLength(0);
                using(var image=new Bitmap(video.Width,video.Height,video.Stride,
                    alpha?PixelFormat.Format32bppArgb:PixelFormat.Format32bppRgb,video.Pixels)){
                    if(alpha)image.Save(buffer,ImageFormat.Png);
                    else image.Save(buffer,jpeg,quality);
                }
                int length=(int)buffer.Length;
                if(length<1||length>12*1024*1024-pcm.Length)throw new InvalidDataException();
                pipe.Write((byte)(alpha?'a':'n'));
                pipe.Write(length+pcm.Length);
                pipe.Write(pcm);
                pipe.Write(buffer.GetBuffer(),0,length);
                pipe.Flush();
            }
            public void Dispose(){quality.Dispose();buffer.Dispose();}
        }

        static void Receive(IntPtr dll,string name){
            var create=Bind<Create>(dll,"recv_create_v3");
            var destroy=Bind<Destroy>(dll,"recv_destroy");
            var start=Bind<Start>(dll,"framesync_create");
            var finish=Bind<Destroy>(dll,"framesync_destroy");
            var video=Bind<CaptureVideo>(dll,"framesync_capture_video");
            var sound=Bind<CaptureAudio>(dll,"framesync_capture_audio");
            var freeVideo=Bind<FreeVideo>(dll,"framesync_free_video");
            var freeSound=Bind<FreeAudio>(dll,"framesync_free_audio");
            var connections=Bind<Connections>(dll,"recv_get_no_connections");
            var bytes=Encoding.UTF8.GetBytes(name+"\0");
            var handle=GCHandle.Alloc(bytes,GCHandleType.Pinned);
            IntPtr receiver=IntPtr.Zero,sync=IntPtr.Zero;
            try {
                var config=new Receiver{Name=handle.AddrOfPinnedObject(),Bandwidth=100,Format=0,Fields=0};
                receiver=create(ref config);
                if(receiver==IntPtr.Zero)throw new InvalidOperationException();
                sync=start(receiver);
                if(sync==IntPtr.Zero)throw new InvalidOperationException();
                var clock=Stopwatch.StartNew();
                long due=0,last=0,stamp=0;
                using(var writer=new Writer())
                using(var pipe=new BinaryWriter(Console.OpenStandardOutput())){
                    while(true){
                        long now=clock.ElapsedMilliseconds;
                        if(now<due)Thread.Sleep((int)(due-now));
                        else if(now>due+80)due=now;
                        due+=40;
                        if(connections(receiver)<1)continue;
                        var frame=new Video();
                        video(sync,ref frame,1); // Progressive output
                        if(frame.Pixels==IntPtr.Zero)continue;
                        try {
                            long key=frame.Timestamp!=0&&frame.Timestamp!=Int64.MaxValue?frame.Timestamp:frame.Timecode;
                            if(key!=0&&key!=Int64.MaxValue){
                                if(stamp!=key){stamp=key;last=now;}
                                else if(now-last>1000)continue; // Let the engine mark this signal as stale.
                            }
                            var audio=new Audio();
                            sound(sync,ref audio,48000,2,1920);
                            try {writer.Write(pipe,frame,audio);}
                            finally {if(audio.Data!=IntPtr.Zero)freeSound(sync,ref audio);}
                        } finally {freeVideo(sync,ref frame);}
                    }
                }
            } finally {
                if(sync!=IntPtr.Zero)finish(sync);
                if(receiver!=IntPtr.Zero)destroy(receiver);
                handle.Free();
            }
        }
        static int Main(string[] args){
            if(!Environment.Is64BitProcess||args.Length!=1||!Console.IsOutputRedirected)return 2;
            string source=null;
            if(args[0]=="--receive"&&Console.IsInputRedirected){
                source=new StreamReader(Console.OpenStandardInput(),Encoding.UTF8).ReadLine();
                if(String.IsNullOrWhiteSpace(source)||source.Length>250)return 2;
            } else if(args[0]!="--list")return 2;
            string dir=Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            if(!Path.IsPathRooted(dir)||dir.StartsWith(@"\\"))return 3;
            string file=Path.Combine(dir,@"NDI\NDI 6 Tools\Runtime\Processing.NDI.Lib.x64.dll");
            if(!File.Exists(file))return 3;
            IntPtr library=LoadLibraryEx(file,IntPtr.Zero,0x100|0x800);
            if(library==IntPtr.Zero)return 3;
            Shutdown shutdown=null;
            try {
                var end=Bind<Shutdown>(library,"destroy");
                if(Bind<Init>(library,"initialize")()==0)return 3;
                shutdown=end;
                if(source==null)Discover(library);else Receive(library,source);
                return 0;
            } catch{return 4;}
            finally {if(shutdown!=null)shutdown();FreeLibrary(library);}
        }
    }
}
