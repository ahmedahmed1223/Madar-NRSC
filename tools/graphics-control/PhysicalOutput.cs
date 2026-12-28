using System;
using System.Drawing;
using System.Threading;

namespace MadarGraphics
{
    // Both controllers can be opened independently. Hold a single session-local
    // handle for the lifetime of any native sink, including a blocked driver call.
    internal sealed class PhysicalOutput : IFrameSink, INdiFeedback
    {
        private readonly Mutex lease;
        private readonly IFrameSink device;

        internal PhysicalOutput(Func<IFrameSink> open) : this(@"Local\MadarGraphics.PhysicalOutput.v1",open) {}

        internal PhysicalOutput(string name,Func<IFrameSink> open)
        {
            bool first;
            lease=new Mutex(false,name,out first);
            try
            {
                if (!first) throw new InvalidOperationException("An output is already open.");
                device=open();
            }
            catch { lease.Dispose(); throw; }
        }

        public string Name { get { return device.Name; } }
        public int Interval { get { return device.Interval; } }
        public void Present(Bitmap frame) { device.Present(frame); }
        public void ReadNdiStatus(out string sourceName,out int connections)
        {
            var sender=device as INdiFeedback;
            if (sender==null) { sourceName=""; connections=-1; return; }
            sender.ReadNdiStatus(out sourceName,out connections);
        }
        public void Dispose()
        {
            try { device.Dispose(); }
            finally { lease.Dispose(); }
        }
    }
}
