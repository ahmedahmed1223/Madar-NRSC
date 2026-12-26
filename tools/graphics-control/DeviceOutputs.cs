using System;
using System.IO;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;

namespace MadarGraphics
{
    // Load the installed x64 NDI Tools runtime from Program Files only. No probing
    // the working directory, no bundled vendor code and no initialize on launch.
    internal sealed class NdiOutput : IFrameSink
    {
        internal static readonly string Runtime = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            @"NDI\NDI 6 Tools\Runtime\Processing.NDI.Lib.x64.dll");
        internal static bool Installed { get { return Environment.Is64BitProcess && File.Exists(Runtime); } }
        public string Name { get { return "NDI · Madar Graphics · 1080p25"; } }
        public int Interval { get { return 40; } }
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] private static extern IntPtr LoadLibraryEx(string path,IntPtr file,int flags);
        [DllImport("kernel32.dll",ExactSpelling=true)] private static extern IntPtr GetProcAddress(IntPtr library,string name);
        [DllImport("kernel32.dll")] private static extern bool FreeLibrary(IntPtr library);
        [StructLayout(LayoutKind.Sequential)]
        private struct Settings { public IntPtr Name, Groups; public byte ClockVideo, ClockAudio; }
        [StructLayout(LayoutKind.Sequential)]
        internal struct Video
        {
            public int Width, Height, Format, Numerator, Denominator;
            public float Aspect;
            public int Scan;
            public long Timecode;
            public IntPtr Pixels;
            public int Stride;
            public IntPtr Metadata;
            public long Timestamp;
        }
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate byte Init();
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate IntPtr Create(ref Settings config);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void Send(IntPtr source,ref Video frame);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void Destroy(IntPtr source);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void Shutdown();
        private IntPtr library, source, name;
        private bool initialized;
        private Send send;
        private Destroy destroy;
        private Shutdown shutdown;
        private T Function<T>(string function) where T:class
        {
            IntPtr address = GetProcAddress(library,"NDIlib_" + function);
            if (address == IntPtr.Zero) throw new EntryPointNotFoundException();
            return (T)(object)Marshal.GetDelegateForFunctionPointer(address,typeof(T));
        }
        internal NdiOutput(CancellationToken token)
        {
            if (!Installed) throw new FileNotFoundException();
            try
            {
                token.ThrowIfCancellationRequested();
                library = LoadLibraryEx(Runtime,IntPtr.Zero,0x100|0x800);
                if (library == IntPtr.Zero) throw new DllNotFoundException();
                send = Function<Send>("send_send_video_v2");
                destroy = Function<Destroy>("send_destroy");
                shutdown = Function<Shutdown>("destroy");
                var create = Function<Create>("send_create");
                token.ThrowIfCancellationRequested();
                initialized = Function<Init>("initialize")() != 0;
                if (!initialized) throw new InvalidOperationException();
                name = Marshal.StringToHGlobalAnsi("Madar Graphics");
                var config = new Settings { Name = name };
                token.ThrowIfCancellationRequested();
                source = create(ref config);
                token.ThrowIfCancellationRequested();
                if (source == IntPtr.Zero) throw new InvalidOperationException();
            }
            catch { Dispose(); throw; }
        }
        public void Present(Bitmap frame)
        {
            var data = frame.LockBits(new Rectangle(Point.Empty,frame.Size),ImageLockMode.ReadOnly,PixelFormat.Format32bppArgb);
            try
            {
                if (data.Stride != frame.Width*4) throw new InvalidDataException();
                var video = new Video { Width = frame.Width, Height = frame.Height, Format = 0x41524742,
                    Numerator = 25, Denominator = 1, Aspect = 16f/9, Scan = 1, Timecode = Int64.MaxValue,
                    Pixels = data.Scan0, Stride = data.Stride };
                send(source,ref video);
            }
            finally { frame.UnlockBits(data); }
        }
        public void Dispose()
        {
            if (source != IntPtr.Zero) { destroy(source); source = IntPtr.Zero; }
            if (name != IntPtr.Zero) { Marshal.FreeHGlobal(name); name = IntPtr.Zero; }
            if (initialized) { shutdown(); initialized = false; }
            if (library != IntPtr.Zero) { FreeLibrary(library); library = IntPtr.Zero; }
        }
    }

    // Desktop Video 15+ ABI, full frame only. Match the installed IIDs and method
    // ordering; earlier versions fail QueryInterface before video output is enabled.
    internal sealed class SdiOutput : IFrameSink
    {
        [ComImport, Guid("50fb36cd-3063-4b73-bdbb-958087f2d8ba"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface Iterator { void Next(out Card device); }
        [ComImport, Guid("c418fbdd-0587-48ed-8fe5-640f0a14af91"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface Card
        {
            void GetModelName([MarshalAs(UnmanagedType.BStr)] out string name);
            void GetDisplayName([MarshalAs(UnmanagedType.BStr)] out string name);
        }
        [ComImport, Guid("17d4bf8e-4911-473a-80a0-731cf6ff345b"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface Attributes { void Reserved(); void GetInt(int code,out long value); }
        [ComImport, Guid("912f634b-2d4e-40a4-8aab-8d80b73f1289"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface Configuration { void Reserved1(); void Reserved2(); void Reserved3(); void GetInt(int code,out long value); }
        [ComImport, Guid("5f558200-4028-49bc-beac-db3fa4a96e46"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface Status { void Reserved(); void GetInt(int code,out long value); }
        [ComImport, Guid("6502091c-615f-4f51-baf6-45c4256dd5b0"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface Frame {}
        [ComImport, Guid("cf9eb134-0374-4c5b-95fa-1ec14819ff62"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface Mutable {}
        [ComImport, Guid("ccb4b64a-5c86-4e02-b778-885d352709fe"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface Buffer { void GetBytes(out IntPtr data); void StartAccess(int flags); void EndAccess(int flags); }
        [ComImport, Guid("1a8077f1-9fe2-4533-8147-2294305e253f"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface Output
        {
            void DoesSupportVideoMode(int connection,int mode,int format,int conversion,int flags,out int actual,out int supported);
            void GetDisplayMode(); void GetDisplayModeIterator(); void SetScreenPreviewCallback();
            void EnableVideoOutput(int mode,int flags);
            void DisableVideoOutput();
            void CreateVideoFrame(int w,int h,int stride,int format,int flags,out Mutable frame);
            void CreateVideoFrameWithBuffer();
            void RowBytesForPixelFormat(int format,int width,out int stride);
            void CreateAncillaryData();
            void DisplayVideoFrameSync(Frame frame);
        }
        private const int Hd25 = 1215312437, Bgra = 1111970369, NoConversion = 1852796517;
        private const int Sdi = 1, Write = 2, Width = 1920, Height = 1080, Stride = 7680;
        private readonly byte[] bytes = new byte[Stride*Height];
        private Card device;
        private Mutable image;
        private bool enabled;
        public string Name { get; private set; }
        public int Interval { get { return 40; } }
        internal static bool Installed { get { return Environment.Is64BitProcess && File.Exists(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),@"Blackmagic Design\Blackmagic Desktop Video\DeckLinkAPI64.dll")); } }
        private static Card Find(string wanted,List<string> names,CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            if (!Installed) throw new FileNotFoundException();
            var iterator = (Iterator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("ba6c6f44-6da5-4dce-94aa-ee2d1372a676"),true));
            Card selected = null;
            try
            {
                for (int n=0; n<64; n++)
                {
                    token.ThrowIfCancellationRequested();
                    Card card;
                    iterator.Next(out card);
                    if (card == null) break;
                    try
                    {
                        string name;
                        long id, connection, busy;
                        card.GetDisplayName(out name);
                        ((Attributes)card).GetInt(1885694308,out id);
                        ((Configuration)card).GetInt(1987011438,out connection);
                        ((Status)card).GetInt(1651864441,out busy);
                        if (connection != Sdi || busy != 0) continue;
                        int mode, supported, stride;
                        var output = (Output)card;
                        output.DoesSupportVideoMode(Sdi,Hd25,Bgra,NoConversion,0,out mode,out supported);
                        output.RowBytesForPixelFormat(Bgra,Width,out stride);
                        if (supported == 0 || mode != Hd25 || stride != Stride) continue;
                        string title = name + " · " + id.ToString("X");
                        if (names != null) names.Add(title);
                        if (wanted != null && wanted == title)
                        {
                            if (selected != null) throw new InvalidOperationException();
                            selected = card;
                            card = null;
                        }
                    }
                    catch (COMException) {}
                    catch (InvalidCastException) {}
                    finally { if (card != null) Marshal.ReleaseComObject(card); }
                }
                return selected;
            }
            catch { if (selected != null) Marshal.ReleaseComObject(selected); throw; }
            finally { Marshal.ReleaseComObject(iterator); }
        }
        internal static string[] Available()
        {
            var devices = new List<string>();
            Find(null,devices,CancellationToken.None);
            return devices.ToArray();
        }
        internal SdiOutput(string target,CancellationToken token)
        {
            device = Find(target,null,token);
            if (device == null) throw new InvalidOperationException();
            try
            {
                var output = (Output)device;
                token.ThrowIfCancellationRequested();
                output.EnableVideoOutput(Hd25,0);
                enabled = true;
                token.ThrowIfCancellationRequested();
                output.CreateVideoFrame(Width,Height,Stride,Bgra,0,out image);
                token.ThrowIfCancellationRequested();
                Name = "SDI · " + target + " · 1080p25";
            }
            catch { Dispose(); throw; }
        }
        public void Present(Bitmap frame)
        {
            if (frame.Width != Width || frame.Height != Height) throw new InvalidDataException();
            var data = frame.LockBits(new Rectangle(Point.Empty,frame.Size),ImageLockMode.ReadOnly,PixelFormat.Format32bppPArgb);
            try
            {
                if (data.Stride != Stride) throw new InvalidDataException();
                Marshal.Copy(data.Scan0,bytes,0,bytes.Length);
            }
            finally { frame.UnlockBits(data); }
            Buffer buffer = (Buffer)image;
            buffer.StartAccess(Write);
            try
            {
                IntPtr ptr;
                buffer.GetBytes(out ptr);
                if (ptr == IntPtr.Zero) throw new InvalidDataException();
                Marshal.Copy(bytes,0,ptr,bytes.Length);
            }
            finally { buffer.EndAccess(Write); }
            ((Output)device).DisplayVideoFrameSync((Frame)image);
        }
        public void Dispose()
        {
            try { if (enabled) ((Output)device).DisableVideoOutput(); }
            finally
            {
                enabled = false;
                if (image != null) { Marshal.ReleaseComObject(image); image = null; }
                if (device != null) { Marshal.ReleaseComObject(device); device = null; }
            }
        }
    }
}
