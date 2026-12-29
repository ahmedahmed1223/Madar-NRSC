// C# smoke test. Uses no network, drivers or hardware.
using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
namespace MadarPlayout {
    internal static class LiveInputWireTests {
        static void Check(bool value) {if(!value)throw new InvalidOperationException();}
        static void Main() {
            Check(Marshal.SizeOf(typeof(LiveInputNdi.Video))==72);
            Check(Marshal.SizeOf(typeof(LiveInputNdi.Audio))==56);
            var pixels=new byte[32*24*4];
            var samples=new float[3840];
            for(int i=0;i<pixels.Length;i+=4){
                pixels[i+1]=255;
                pixels[i+3]=125;
            }
            samples[0]=8; samples[1920]=-5; samples[1]=float.NaN;
            var p=GCHandle.Alloc(pixels,GCHandleType.Pinned);
            var s=GCHandle.Alloc(samples,GCHandleType.Pinned);
            try {
                var video=new LiveInputNdi.Video{Width=32,Height=24,Stride=128,Pixels=p.AddrOfPinnedObject()};
                var audio=new LiveInputNdi.Audio{Rate=48000,Channels=2,Samples=1920,Stride=7680,Data=s.AddrOfPinnedObject()};
                using(var writer=new LiveInputNdi.Writer()){
                    foreach(bool alpha in new[]{true,false}){
                        video.Format=alpha?0x41524742:0x58524742;
                        using(var body=new MemoryStream())
                        using(var pipe=new BinaryWriter(body)){
                            writer.Write(pipe,video,audio);
                            var bytes=body.ToArray();
                            Check(bytes[0]==(alpha?'a':'n'));
                            Check(bytes.Length==BitConverter.ToInt32(bytes,1)+5);
                            Check(BitConverter.ToSingle(bytes,5)==.8f&&BitConverter.ToSingle(bytes,5+7680)==-.5f);
                            Check(BitConverter.ToSingle(bytes,9)==0f);
                            using(var data=new MemoryStream(bytes,5+15360,bytes.Length-5-15360))
                            using(var image=new Bitmap(data)){
                                var pixel=image.GetPixel(8,8);
                                Check(image.Width==32&&image.Height==24&&pixel.G>250);
                                Check(pixel.A==(alpha?125:255));
                            }
                        }
                    }
                    try{
                        video.Stride=8;
                        writer.Write(new BinaryWriter(Stream.Null),video,audio);
                        throw new Exception("Invalid stride accepted");
                    } catch(InvalidDataException){}
                }
            } finally {p.Free();s.Free();}
            Console.WriteLine("PASS synthetic NDI receive packets, alpha, stereo, invalid stride");
        }
    }
}
