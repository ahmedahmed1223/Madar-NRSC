using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace MadarGraphics
{
    // One producer, one complete picture, no pending-frame queue. The reader never
    // holds the picture lock while waiting for bytes. Native sends use FrameOutput.
    internal sealed class OgrafFrames : IDisposable
    {
        private const int Width=1920, Height=1080;
        private byte[] staging = new byte[Width*Height*4], previewBytes = new byte[Width*Height*4];
        private readonly Bitmap latest = new Bitmap(Width,Height,PixelFormat.Format32bppPArgb);
        private readonly Bitmap display = new Bitmap(Width,Height,PixelFormat.Format32bppPArgb);
        private readonly object previewGate = new object();
        private bool pendingPreview;
        private readonly object picture = new object(), devices = new object();
        private readonly Stopwatch age = new Stopwatch();
        private readonly Timer watchdog;
        private FrameOutput output;
        private int generation, armedGeneration, routeRevision, scene;
        private readonly byte[] header = new byte[8];
        private bool disposed;
        internal volatile bool Ended, Blocked, Lost;

        internal OgrafFrames()
        {
            // The watchdog must keep running while the title bar is dragged or a
            // confirmation dialog is open. It never opens or switches an output.
            watchdog = new Timer(_ => CheckSignal(),null,40,40);
        }

        private bool Fresh { get { return !Ended && age.IsRunning && age.ElapsedMilliseconds<=1000; } }
        internal int Ticket { get { lock (picture) return Fresh ? generation : 0; } }
        internal int ArmTicket { get { lock (picture) return Fresh && scene==-1 ? generation : 0; } }
        internal bool Armed { get { lock (devices) return output!=null; } }
        internal FrameOutput CurrentOutput { get { lock (devices) return output; } }
        // Receiving a picture and opening a driver are not proof of delivery.
        // A new arm always invalidates a review, even for the same device.
        internal string Route
        {
            get
            {
                lock (devices)
                {
                    lock (picture)
                    {
                        if (!Fresh || Blocked || (output!=null && (!output.Ready || generation!=armedGeneration ||
                            (scene!=-1 && scene!=routeRevision)))) return "unknown";
                        return (output==null ? "local:" : "live:")+generation+":"+routeRevision;
                    }
                }
            }
        }
        internal string Description
        {
            get { lock (devices) return output==null ? "" : output.Name+" · "+output.Sent+Ui.T(" إطار · تأخير ")+output.Late; }
        }

        private bool ReadExact(Stream input,byte[] bytes)
        {
            int offset=0;
            while (offset<bytes.Length && !Ended)
            {
                int n=input.Read(bytes,offset,bytes.Length-offset);
                if (n<=0) { EndInput(); return false; }
                offset+=n;
            }
            return !Ended;
        }

        internal bool ReadOne(Stream input)
        {
            // The trusted compositor prefixes each BGRA picture with MDG1
            // and an Int32 scope. A local or stale frame never reaches Draw.
            if (!ReadExact(input,header)) return false;
            int scope=BitConverter.ToInt32(header,4);
            if (BitConverter.ToInt32(header,0)!=0x3147444d || scope < -1) { EndInput(); return false; }
            if (!ReadExact(input,staging)) return false;
            // Idle also requires a transparent picture. An invalidation
            // while a cleared layer is still compositing cannot unlock Arm.
            if (scope==-1)
                for (int i=3;i<staging.Length;i+=4) if (staging[i]!=0) { scope=0; break; }
            lock (picture)
            {
                if (Ended) return false;
                scene=scope;
                Copy(staging,latest);
                // Recovery before the next watchdog tick must also break the old permit.
                if (!Fresh) generation++;
                age.Restart();
            }
            // A frozen UI can cost a preview update but cannot hold up the reader,
            // output pump or watchdog. Exchange two bounded raw buffers without blocking.
            if (Monitor.TryEnter(previewGate))
            {
                try
                {
                    byte[] spare=previewBytes;
                    previewBytes=staging;
                    staging=spare;
                    pendingPreview=true;
                }
                finally { Monitor.Exit(previewGate); }
            }
            return true;
        }

        private static void Copy(byte[] bytes,Bitmap target)
        {
            var data=target.LockBits(new Rectangle(0,0,Width,Height),ImageLockMode.WriteOnly,PixelFormat.Format32bppPArgb);
            try
            {
                if (data.Stride!=Width*4) throw new InvalidDataException();
                Marshal.Copy(bytes,0,data.Scan0,bytes.Length);
            }
            finally { target.UnlockBits(data); }
        }

        internal void EndInput()
        {
            lock (picture) Ended=true;
            Stop();
        }

        internal void Preview(Graphics canvas,Rectangle bounds)
        {
            Preview(image=>canvas.DrawImage(image,bounds));
        }

        internal void Preview(Action<Bitmap> paint)
        {
            if (Ticket==0) return;
            lock (previewGate)
            {
                if (pendingPreview) Copy(previewBytes,display);
                pendingPreview=false;
            }
            paint(display);
        }

        private void Draw(Graphics canvas,int permit,int revision)
        {
            lock (picture)
            {
                if (!Fresh || generation!=permit || scene!=revision) return; // FrameOutput cleared the destination.
                // Electron sends premultiplied BGRA. SourceCopy to the straight
                // ARGB canvas preserves alpha for NDI and SDI Fill/Key.
                canvas.CompositingMode=CompositingMode.SourceCopy;
                canvas.DrawImageUnscaled(latest,0,0);
            }
        }

        internal bool Arm(int permit,Func<CancellationToken,IFrameSink> open)
        {
            lock (devices)
            {
                if (permit<=0 || ArmTicket!=permit || output!=null || Blocked || disposed) return false;
                Lost=false;
                armedGeneration=permit;
                int revision=++routeRevision;
                output=new FrameOutput(token=>{
                    token.ThrowIfCancellationRequested();
                    if (Ticket!=permit) throw new OperationCanceledException();
                    return open(token);
                });
                // One live drawing callback. Republishing on every read would
                // wake FrameOutput early and break the device's 40 ms cadence.
                output.Publish((g,b,t)=>Draw(g,permit,revision),0);
                return true;
            }
        }

        private void CheckSignal()
        {
            lock (devices)
            {
                if (output==null) return;
                if (!output.CheckDeviceProgress() || Ticket!=armedGeneration)
                {
                    Lost=true;
                    Stop();
                }
            }
        }

        internal void Stop()
        {
            lock (devices)
            {
                if (output==null) return;
                output.Dispose(); // Cancels initialization; clears an already active sink.
                Blocked=output.Failed || output.TimedOut;
                output=null;
            }
        }

        public void Dispose()
        {
            watchdog.Dispose();
            EndInput();
            lock (picture)
            {
                if (disposed) return;
                disposed=true;
                latest.Dispose();
                display.Dispose();
            }
        }
    }
}
