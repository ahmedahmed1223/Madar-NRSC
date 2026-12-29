// Compile together with desktopNdi.cs and /main:MadarPlayout.FrameTests.
// Only delegates backed by memory are invoked, never the installed runtime.
using System;
using System.IO;
using System.Runtime.InteropServices;

namespace MadarPlayout
{
    internal static class FrameTests
    {
        private static int videos, audio;
        private static long lastTimecode;
        private static void Assert(bool pass) { if (!pass) throw new Exception("Bad NDI frame"); }
        private static void Image(IntPtr sender, ref NdiFrames.Video frame) {
            Assert(frame.Width == 1920 && frame.Height == 1080 && frame.Stride == 3840);
            Assert(frame.Format == 0x59565955 && frame.Numerator == 25 && frame.Denominator == 1 && frame.Scan == 1);
            Assert(Marshal.ReadByte(frame.Pixels, 0) == 122 && Marshal.ReadByte(frame.Pixels, 4147199) == 83);
            Assert(audio == videos && frame.Timecode > 0 && frame.Timecode < long.MaxValue);
            if (videos > 0) Assert(frame.Timecode - lastTimecode == 400000);
            lastTimecode = frame.Timecode;
            videos++;
        }
        private static void Sound(IntPtr sender, ref NdiFrames.Audio frame) {
            Assert(frame.Rate == 48000 && frame.Channels == 2 && frame.Samples == 1920);
            Assert(frame.Stride == 7680 && frame.Timecode == lastTimecode && videos == audio + 1);
            var values = new float[frame.Samples * 2];
            Marshal.Copy(frame.Data, values, 0, values.Length);
            Assert(values[0] == 5 && values[1] == -10 && values[1920] == -5 && values[1921] == 0);
            audio++;
        }
        private static void Invalid(byte[] input) {
            try { NdiFrames.Read(new MemoryStream(input), IntPtr.Zero,
                delegate(IntPtr sender, ref NdiFrames.Video frame) { throw new Exception("Partial video escaped"); },
                delegate(IntPtr sender, ref NdiFrames.Audio frame) { throw new Exception("Partial audio escaped"); }); }
            catch (InvalidDataException) {return;}
            throw new Exception("Accepted incomplete or invalid frame");
        }
        private static void Main() {
            Assert(Marshal.SizeOf(typeof(NdiFrames.Video)) == 72);
            Assert(Marshal.SizeOf(typeof(NdiFrames.Audio)) == 56);
            using(var buffer = new MemoryStream()) {
                var writer = new BinaryWriter(buffer);
                var frame = new byte[1920*1080*2];
                frame[0] = 122;
                frame[frame.Length-1] = 83;
                writer.Write((byte)'v'); writer.Write(frame.Length); writer.Write(frame);
                var pcm = new byte[1920*4];
                pcm[1] = 64;
                pcm[3] = 192;
                pcm[5] = 128;
                writer.Write((byte)'a'); writer.Write(pcm.Length); writer.Write(pcm);
                var pair = buffer.ToArray();
                writer.Write(pair);
                buffer.Position = 0;
                NdiFrames.Read(buffer,IntPtr.Zero,Image,Sound);
                BitConverter.GetBytes(pcm.Length-4).CopyTo(pair,frame.Length+6);
                Invalid(pair); // Even a complete, stereo-aligned 1,919-sample block is too short.
                BitConverter.GetBytes(pcm.Length).CopyTo(pair,frame.Length+6);
                Array.Resize(ref pair, pair.Length - 1);
                Invalid(pair); // Incomplete last stereo sample.
                Array.Resize(ref pair, frame.Length + 10);
                pair[frame.Length+5] = (byte)'v';
                Invalid(pair);
                Array.Resize(ref pair, frame.Length + 5);
                Invalid(pair); // Complete video with no matching PCM.
                var loneSound = new byte[pcm.Length+5];
                loneSound[0] = (byte)'a';
                BitConverter.GetBytes(pcm.Length).CopyTo(loneSound,1);
                Invalid(loneSound);
            }
            Assert(videos == 2 && audio == 2);
            Invalid(new byte[]{97, 3, 0, 0, 0, 0, 0, 0});
            Invalid(new byte[]{97, 4, 0, 0, 0, 0});
            Invalid(new byte[]{118, 0, 0, 0, 0});
            Invalid(new byte[]{118, 255, 255, 255, 255});
            Invalid(new byte[]{97, 255, 255, 255, 255});
            Invalid(new byte[]{98, 4, 0, 0, 0, 0, 1, 2, 3});
            Invalid(new byte[]{97});
            Console.WriteLine("PASS synthetic 1080p25 + 48 kHz stereo pairs, shared timecodes, ABI and invalid frames; no SDK loaded");
        }
    }
}
