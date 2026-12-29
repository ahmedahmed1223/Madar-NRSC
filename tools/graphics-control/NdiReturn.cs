using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Timer=System.Windows.Forms.Timer;
using Video=MadarGraphics.NdiOutput.Video;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private readonly ReturnSession ndiReturn=new ReturnSession();
        private const int MonitorProtocol=0x4D520103;

        // Receive only the local sender's exact name. Never enumerate sources,
        // ask for an address, send tally or open a device when displaying settings.
        private sealed class ReturnSession : IDisposable
        {
            private Process child;
            private FrameOutput target;
            private bool requested;
            internal string Notice { get; private set; }
            internal bool Running { get { return child!=null; } }
            internal bool Available(FrameOutput output)
            {
                return Running || !requested && output!=null && output.Ready && output.Name.StartsWith("NDI",StringComparison.Ordinal);
            }
            internal void Toggle(FrameOutput output)
            {
                if (Running) { Dispose(); return; }
                if(!Available(output) || !output.RequestNdiStatus())return;
                requested=true;
                target=output;
                Notice=Ui.T("جارٍ قراءة اسم مرسل NDI…");
            }
            internal void Refresh(FrameOutput output)
            {
                if(target==null)return;
                if(target!=output || !target.Ready) { Dispose(); return; }
                if(child!=null && child.HasExited){Dispose();return;}
                if(!requested || output.NdiStatusPending)return;
                requested=false;
                if(String.IsNullOrEmpty(output.NdiSourceName)) { Notice=Ui.T("تعذّر تحديد اسم مرسل NDI.");return; }
                try
                {
                    child=Process.Start(new ProcessStartInfo(Application.ExecutablePath,"--ndi-monitor") {
                        UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true });
                    var writer=new BinaryWriter(child.StandardInput.BaseStream,WireUtf8);
                    writer.Write(MonitorProtocol);
                    WriteBounded(writer,output.NdiSourceName,1024);
                    writer.Flush();
                    Notice=Ui.T("عودة محلية من ")+output.NdiSourceName+Ui.T("  ·  اتصالات SDK قبل الفتح ")+output.NdiConnections;
                }
                catch(Exception) { Dispose(); Notice=Ui.T("تعذّر فتح نافذة عودة الإشارة."); }
            }
            public void Dispose()
            {
                if(child!=null) {
                    try {child.StandardInput.Close();} catch(IOException){} catch(InvalidOperationException){}
                    child.Dispose();
                    child=null;
                }
                target=null; requested=false; Notice="";
            }
        }

        internal static int RunReturnMonitor()
        {
            int id;
            if(!NdiOutput.Installed || GetFileType(GetStdHandle(-10))!=3 ||
                !GetNamedPipeServerProcessId(GetStdHandle(-10),out id))return 2;
            try {
                using(var parent=Process.GetProcessById(id))
                using(var self=Process.GetCurrentProcess())
                using(var input=new BinaryReader(Console.OpenStandardInput(),WireUtf8)) {
                    if(parent.SessionId!=self.SessionId || parent.Id==self.Id ||
                        !String.Equals(parent.MainModule.FileName,self.MainModule.FileName,StringComparison.OrdinalIgnoreCase))return 2;
                    if(!ReadHeader(input,MonitorProtocol))return 2;
                    string source=ReadBounded(input,1024);
                    if(String.IsNullOrWhiteSpace(source) || Array.Exists(source.ToCharArray(),Char.IsControl))return 2;
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    using(var view=new ReturnWindow(source)) {
                        new Thread(delegate() {
                            try {input.ReadByte();} catch(Exception) {}
                            view.Done=true;
                        }){IsBackground=true}.Start();
                        Application.Run(view);
                    }
                    return 0;
                }
            } catch(Exception) {return 3;}
        }

        private sealed class ReturnWindow : Form
        {
            internal volatile bool Done;
            private volatile bool failed;
            private readonly Timer screen=new Timer {Interval=100};
            private readonly Surface image=new Surface();
            private readonly Label signal=Caption("");
            private readonly Stopwatch since=new Stopwatch();
            private Bitmap latest,display;
            private int total;
            private string format;
            [StructLayout(LayoutKind.Sequential)]
            private struct Receiver {public IntPtr Name,Url; public int Format,Bandwidth; public byte Fields; public IntPtr ReceiverName;}
            [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate IntPtr Create(ref Receiver r);
            [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int ReceiveFrame(IntPtr source,ref Video v,IntPtr a,IntPtr m,uint timeout);
            [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void Release(IntPtr source,ref Video v);
            [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void Destroy(IntPtr source);

            public ReturnWindow(string name)
            {
                Text=Ui.T("مدار · عودة NDI المحلية  |  ")+name;
                Icon=ApplicationIcon;
                BackColor=Ink; Font=new Font("Segoe UI",10); RightToLeft=Ui.Direction;
                MinimumSize=new Size(456,290); ClientSize=new Size(704,446);
                var layout=Grid(new[]{-100},new[]{-100,46});
                layout.Controls.Add(image,0,0);layout.Controls.Add(signal,0,1);
                Controls.Add(layout);
                image.Paint+=delegate(object s,PaintEventArgs e) {
                    var r=image.ClientRectangle;
                    if(display==null || r.Height<1 || r.Width<1)return;
                    float scale=Math.Min((float)r.Width/display.Width,(float)r.Height/display.Height);
                    int w=(int)(scale*display.Width),h=(int)(scale*display.Height);
                    var box=new Rectangle((r.Width-w)/2,(r.Height-h)/2,w,h);
                    using(var brush=new HatchBrush(HatchStyle.LargeCheckerBoard,Border,Card))e.Graphics.FillRectangle(brush,box);
                    e.Graphics.DrawImage(display,box);
                };
                screen.Tick+=delegate {
                    if(Done){ Close();return; }
                    var snap=Interlocked.Exchange(ref latest,null);
                    if(snap!=null || (display!=null && since.ElapsedMilliseconds>1200)) {
                        if(display!=null)display.Dispose();
                        display=snap;
                        if(snap!=null)since.Restart();
                        image.Invalidate();
                    }
                    signal.ForeColor=display!=null ? Mint : Pale;
                    signal.Text=display!=null ? format+"  ·  "+Interlocked.CompareExchange(ref total,0,0)+Ui.T(" إطارًا مستلمًا محليًا") :
                        failed?Ui.T("تعذّر تشغيل المستقبل المحلي. تحقّق من NDI 6."):since.IsRunning?Ui.T("انقطعت إشارة العودة"):Ui.T("بانتظار إطارات المرسل المحلي…");
                };
                Shown+=delegate {
                    screen.Start();
                    new Thread(delegate(){ Receive(name); }) {IsBackground=true, Name="NDI return"}.Start();
                };
            }
            private void Receive(string name)
            {
                IntPtr text=IntPtr.Zero,rx=IntPtr.Zero;
                try {
                    using(var library=new NdiOutput.NdiRuntime()) {
                        var create=library.Function<Create>("recv_create_v3");
                        var release=library.Function<Release>("recv_free_video_v2");
                        var destroy=library.Function<Destroy>("recv_destroy");
                        var capture=library.Function<ReceiveFrame>("recv_capture_v3");
                        byte[] bytes=WireUtf8.GetBytes(name+"\0");
                        text=Marshal.AllocHGlobal(bytes.Length);
                        Marshal.Copy(bytes,0,text,bytes.Length);
                        var settings=new Receiver {Name=text,Bandwidth=100};
                        rx=create(ref settings);
                        if(rx==IntPtr.Zero)throw new IOException();
                        var throttle=Stopwatch.StartNew();
                        try {
                            while(!Done) {
                                var frame=new Video();
                                int kind=capture(rx,ref frame,IntPtr.Zero,IntPtr.Zero,200);
                                if(kind==4)throw new IOException();
                                if(kind!=1)continue;
                                try {
                                    if(!ValidReturn(frame))continue;
                                    Interlocked.Increment(ref total);
                                    if(throttle.ElapsedMilliseconds<95)continue;
                                    throttle.Restart();
                                    var snap=new Bitmap(640,360,PixelFormat.Format32bppArgb);
                                    try {
                                        using(var original=new Bitmap(frame.Width,frame.Height,frame.Stride,
                                            frame.Format==0x41524742 ? PixelFormat.Format32bppArgb : PixelFormat.Format32bppRgb,frame.Pixels))
                                        using(var g=Graphics.FromImage(snap)) {
                                            g.CompositingMode=CompositingMode.SourceCopy;
                                            g.DrawImage(original,0,0,snap.Width,snap.Height);
                                        }
                                        format="NDI  ·  "+frame.Width+" × "+frame.Height+"  ·  "+(frame.Format==0x41524742?"BGRA":"BGRX");
                                        var old=Interlocked.Exchange(ref latest,snap);
                                        snap=null;
                                        if(old!=null)old.Dispose();
                                    } finally { if(snap!=null)snap.Dispose(); }
                                } finally { release(rx,ref frame); }
                            }
                        } finally {destroy(rx);}
                    }
                } catch(Exception) {failed=true;}
                finally { if(text!=IntPtr.Zero)Marshal.FreeHGlobal(text); }
            }
            protected override void Dispose(bool disposing)
            {
                if(disposing) {
                    Done=true;
                    screen.Dispose();
                    var snap=Interlocked.Exchange(ref latest,null);
                    if(snap!=null)snap.Dispose();
                    if(display!=null){display.Dispose();display=null;}
                }
                base.Dispose(disposing);
            }
        }
        internal static bool ValidReturn(Video frame)
        {
            return frame.Pixels!=IntPtr.Zero && frame.Width==1920 && frame.Height==1080 &&
                frame.Stride==7680 && (frame.Format==0x41524742 || frame.Format==0x58524742);
        }
    }
}
