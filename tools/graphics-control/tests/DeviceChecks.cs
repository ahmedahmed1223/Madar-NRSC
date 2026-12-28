using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace MadarGraphics
{
    internal static class DeviceChecks
    {
        internal static void Require(bool ok, [System.Runtime.CompilerServices.CallerLineNumber] int line=0)
        {
            if (!ok) throw new InvalidOperationException("Device check at line " + line);
        }

        internal static void Until(Func<bool> ready)
        {
            var timer = Stopwatch.StartNew();
            while (!ready() && timer.ElapsedMilliseconds < 6000)
            {
                Application.DoEvents();
                Thread.Sleep(5);
            }
            Require(ready());
        }

        internal static Task Serve(TcpListener server,DeviceProfile profile,string snapshot,int status,string json,string expectedState=null,string live=null,string endpoint="sync",string extra=null)
        {
            return Task.Run(delegate {
                using (var peer = server.AcceptTcpClient())
                using (var stream = peer.GetStream())
                using (var reader = new StreamReader(stream,Encoding.ASCII))
                {
                    peer.ReceiveTimeout = 5000;
                    Require(reader.ReadLine()=="POST /api/v1/graphics-control/devices/"+endpoint+" HTTP/1.1");
                    bool header=false, contentType=false;
                    int length=0;
                    string row;
                    while (!String.IsNullOrEmpty(row=reader.ReadLine()))
                    {
                        string lower = row.ToLowerInvariant();
                        Require(!lower.StartsWith("cookie:") && !lower.StartsWith("authorization:"));
                        if (lower == "x-nrcs-client: web") header=true;
                        if (lower == "content-type: application/json") contentType=true;
                        if (lower.StartsWith("content-length: ")) length=Int32.Parse(row.Substring(16));
                        if (lower == "expect: 100-continue")
                        {
                            var ack = Encoding.ASCII.GetBytes("HTTP/1.1 100 Continue\r\n\r\n");
                            stream.Write(ack,0,ack.Length);
                        }
                    }
                    Require(header && contentType && length>=76 && length<2000);
                    var body = new char[length];
                    Require(reader.ReadBlock(body,0,body.Length)==length);
                    string payload = new string(body);
                    string token = payload.Substring(10,64);
                    string expected = Transfer.Payload(token,snapshot);
                    if (expectedState != null) expected = expected.TrimEnd('}') + ",\"state\":" + expectedState + "}";
                    if(extra!=null)expected=expected.Substring(0,expected.Length-1)+","+extra+"}";
                    Require(payload==expected);
                    using (var hash=SHA256.Create())
                        Require(BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(token))).Replace("-","").ToLowerInvariant()==profile.Fingerprint);
                    var bytes = Encoding.UTF8.GetBytes(json ?? "");
                    var response=Encoding.ASCII.GetBytes("HTTP/1.1 "+status+" Test\r\nContent-Type: application/json\r\nSet-Cookie: test=notallowed\r\nConnection: close\r\n"+
                        (live==null?"":"X-Madar-Live-Story: "+live+"\r\n")+"Content-Length: "+bytes.Length+"\r\n\r\n");
                    stream.Write(response,0,response.Length);
                    stream.Write(bytes,0,bytes.Length);
                }
            });
        }

        internal static void Run(string sample)
        {
            var previousContext = SynchronizationContext.Current;
            using (var context = new WindowsFormsSynchronizationContext())
            {
                SynchronizationContext.SetSynchronizationContext(context);
                try { RunIsolated(sample); }
                finally { SynchronizationContext.SetSynchronizationContext(previousContext); }
            }
        }

        private static void RunIsolated(string sample)
        {
            Uri origin;
            foreach (var valid in new[] { "https://madar.example.org", "https://192.168.1.2:9443/", "https://[2001:db8::2]",
                "http://localhost:3010","http://127.0.0.1:3010","http://[::1]:3010" })
                if (!DeviceProfile.TryOrigin(valid,out origin)) throw new Exception("Synthetic URL rejected: " + valid + " normalized to " + new Uri(valid).GetLeftPart(UriPartial.Authority));
            foreach (var invalid in new[] { "http://madar.example.org","http://127.0.0.1.example.org","http://192.168.1.2",
                "https://a@test","https://madar.example.org/other","https://example.org?key=1","https://example.org/#abc",
                "https://example.org:0","https://host\\foo","http://127.1" })
                Require(!DeviceProfile.TryOrigin(invalid,out origin));
            string path = Path.Combine(Path.GetTempPath(),"MadarDevice-"+Guid.NewGuid().ToString("N")+".dpapi");
            var server = new TcpListener(IPAddress.Loopback,0);
            server.Start();
            try
            {
                origin = new Uri("http://127.0.0.1:"+((IPEndPoint)server.LocalEndpoint).Port);
                var profile = DeviceProfile.Create(origin,true);
                Require(Transfer.Hex(profile.Fingerprint));
                profile.Save(path);
                var restored=DeviceProfile.Load(path);
                Require(restored.Fingerprint==profile.Fingerprint && restored.Enabled && restored.Origin==origin);
                Require(!Encoding.UTF8.GetString(File.ReadAllBytes(path)).Contains(origin.AbsoluteUri));
                var other=profile.Configure(new Uri("https://madar.example.org"),true);
                Require(other.Fingerprint!=profile.Fingerprint);
                string data=File.ReadAllText(sample);
                var recovery = new DeviceConnection(profile);
                recovery.Observe(204,null);
                Require(!recovery.Connected && recovery.Latest==null);
                for(int i=0;i<10;i++) recovery.Observe(-1,null);
                Require(recovery.Delay==120000 && recovery.Offline);
                recovery.Observe(409,null);
                Require(recovery.Delay==10000 && !recovery.Offline);
                recovery.Stop();
                recovery.Finish(new DeviceConnection.Reply(200,Show.Parse(data)));
                Require(!recovery.Connected && recovery.Latest==null);
                using (var window=new ControlWindow(path))
                {
                    var first = Serve(server,profile,null,403,null);
                    window.Opacity=0; window.ShowInTaskbar=false;
                    window.Show();
                    window.CheckInitialSync(first,server,profile,data,sample);
                    window.CheckCatalog(server,profile,data);
                }
                profile.Configure(origin,false).Save(path);
                Require(!DeviceProfile.Load(path).Enabled && DeviceProfile.Load(path).Fingerprint==profile.Fingerprint);
                using (var window = new ControlWindow(path))
                {
                    window.Opacity=0; window.ShowInTaskbar=false; window.Show(); Application.DoEvents();
                    Require(!server.Pending());
                }
                var encrypted=File.ReadAllBytes(path);
                encrypted[encrypted.Length-1]^=1;
                File.WriteAllBytes(path,encrypted);
                bool rejected=false;
                try { DeviceProfile.Load(path); } catch(CryptographicException) { rejected=true; }
                Require(rejected);
            }
            finally { server.Stop(); if (File.Exists(path)) File.Delete(path); }
            Console.WriteLine("PASS DPAPI profile, fingerprint, origin rotation, automatic sync, isolated loopback POST, staging, revocation, offline file independence");
        }
    }

    public sealed partial class ControlWindow
    {
        internal void CheckInitialSync(Task first,TcpListener server,DeviceProfile profile,string data,string sample)
        {
            DeviceChecks.Until(()=>first.IsCompleted && device!=null && !device.Busy && deviceTimer.Enabled);
            first.GetAwaiter().GetResult();
            DeviceChecks.Require(device.Status==403 && loaded==null && !apply.Enabled);
            string expectedState = null;
            string live = null;
            System.Action<int,string> poll = (code,body) => {
                string snapshot=device.Latest == null ? null : device.Latest.Snapshot;
                Task reply=DeviceChecks.Serve(server,profile,snapshot,code,body,expectedState,live);
                PollDevice();
                DeviceChecks.Until(()=>reply.IsCompleted && !device.Busy && deviceTimer.Enabled);
                reply.GetAwaiter().GetResult();
                DeviceChecks.Require(device.Status==code);
            };
            poll(409,null);
            DeviceChecks.Require(!apply.Enabled && loaded==null);
            poll(200,data);
            DeviceChecks.Require(loaded==null && apply.Enabled && !Active);
            var original=device.Latest;
            // Confirm through the real review dialog, never via a playback entry point.
            ExerciseDialog(()=>apply.PerformClick(),dialog=>dialog.DialogResult=DialogResult.OK);
            DeviceChecks.Require(loaded==original && !Active && !apply.Enabled && CanSaveLoaded && Allowed);
            string prefix = "{\"bulletinId\":\"" + original.BulletinId + "\",\"snapshot\":\"" + original.Snapshot + "\",\"layers\":";
            expectedState = prefix + "[],\"mode\":\"preview\"}";
            poll(204,null);
            DeviceChecks.Require(loaded==original && !apply.Enabled);
            poll(503,null);
            DeviceChecks.Require(device.Delay==20000 && loaded==original && ConnectionOffline && !CanArm);
            expectedState = null;
            poll(204,null);
            DeviceChecks.Require(device.Delay==10000 && CanArm);
            string changed=data.Replace(original.Snapshot,new string('a',64)).Replace(original.BulletinId,"another-bulletin");
            StartConfirmed(new System.Collections.Generic.List<Cue>{Selected},false,null,Renderer.Range(Selected.Doc));
            DeviceChecks.Require(ChangeLayer(LayerTarget(),LayerChange.Hide,0));
            expectedState = prefix + "[],\"mode\":\"output\"}";
            poll(204,null);
            DeviceChecks.Require(ChangeLayer(LayerTarget(),LayerChange.Show,0));
            expectedState = prefix + "[3],\"mode\":\"output\"}";
            poll(200,changed);
            DeviceChecks.Require(Active && loaded==original && !apply.Enabled && !Allowed);
            DeviceChecks.Require(ChangeLayer(LayerTarget(),LayerChange.Hide,0));
            DeviceChecks.Require(!ChangeLayer(LayerTarget(),LayerChange.Show,0) && Active);
            stop.PerformClick();
            DeviceChecks.Require(!Active && apply.Enabled && loaded==original);
            expectedState = null;
            poll(403,null);
            DeviceChecks.Require(!Allowed && !CanSaveLoaded && !apply.Enabled && loaded==original);
            var local = MadarGraphics.Show.Read(sample);
            LoadShow(local);
            poll(200,changed);
            DeviceChecks.Require(loaded==local && Allowed && apply.Enabled && CanSaveLoaded);
            ExerciseDialog(()=>apply.PerformClick(),dialog=>{
                poll(200,data);
                dialog.DialogResult=DialogResult.OK;
            });
            DeviceChecks.Require(loaded==local && apply.Enabled);
            poll(409,null);
            DeviceChecks.Require(loaded==local && Allowed && !apply.Enabled);
            string studio = File.ReadAllText(Path.Combine(Path.GetDirectoryName(sample),"studio.madar.json"));
            live="demo%31";
            poll(200,studio);
            DeviceChecks.Require(device.LiveStory=="demo1" && loaded==local);
            ExerciseDialog(()=>apply.PerformClick(),dialog=>dialog.DialogResult=DialogResult.OK);
            DeviceChecks.Require(Selection.Story.Id=="demo0" && !Active);
            workMode.SelectedIndex=3;
            DeviceChecks.Require(Selection.Story.Id=="demo1" && !Active && !take.Enabled && !sequence.Enabled && !CanArm);
            StartConfirmed(new System.Collections.Generic.List<Cue>{Selected},false);
            DeviceChecks.Require(!Active);
            expectedState="{\"bulletinId\":\""+loaded.BulletinId+"\",\"snapshot\":\""+loaded.Snapshot+"\",\"layers\":[],\"mode\":\"preview\"}";
            live="demo4";
            poll(204,null);
            DeviceChecks.Require(Selection.Story.Id=="demo4" && !Active && deviceTimer.Interval==2000);
            DeviceChecks.Require(status.Text.Contains("متابعة الخبر الحي") && !previewInfo.Text.Contains("معاينة سابقة"));
            queue.SelectedIndex=0;
            DeviceChecks.Require(device.LiveStory=="demo4" && Selection.Story.Id!="demo4" &&
                previewInfo.Text.Contains("معاينة سابقة") && !status.Text.Contains("متابعة الخبر الحي") && !take.Enabled);
            poll(204,null);
            DeviceChecks.Require(Selection.Story.Id=="demo4" && !previewInfo.Text.Contains("معاينة سابقة"));
            live="outside";
            poll(204,null);
            DeviceChecks.Require(device.LiveStory==null && Selection.Story.Id=="demo4" && previewInfo.Text.Contains("معاينة سابقة"));
            poll(429,null);
            DeviceChecks.Require(!take.Enabled && deviceTimer.Interval==20000);
            expectedState=null;
            poll(204,null);
            workMode.SelectedIndex=0;
            DeviceChecks.Require(take.Enabled && !Active && deviceTimer.Interval==10000 && !previewInfo.Text.Contains("معاينة سابقة"));
        }
    }
}
