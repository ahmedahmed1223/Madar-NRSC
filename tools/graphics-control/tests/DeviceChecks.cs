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

        internal static Task ReadyResponse(TcpListener server,int code,string body,string type="application/json")
        {
            return Task.Run(delegate {
                using (var peer=server.AcceptTcpClient())
                using (var stream=peer.GetStream())
                using (var reader=new StreamReader(stream,Encoding.ASCII))
                {
                    peer.ReceiveTimeout=4000;
                    Require(reader.ReadLine()=="GET /api/ready HTTP/1.1");
                    string header;
                    while (!String.IsNullOrEmpty(header=reader.ReadLine()))
                    {
                        string key=header.Split(':')[0].ToLowerInvariant();
                        Require(key!="cookie" && key!="authorization" && key!="content-length" &&
                            key!="proxy-authorization" && key!="x-nrcs-client" && key!="transfer-encoding");
                    }
                    string redirect=code==302 ? "Location: /unexpected\r\n" : "";
                    var bytes=Encoding.ASCII.GetBytes("HTTP/1.1 "+code+" Synthetic\r\n"+redirect+
                        "Content-Type: "+type+"\r\nConnection: close\r\nContent-Length: "+body.Length+"\r\n\r\n"+body);
                    stream.Write(bytes,0,bytes.Length);
                }
            });
        }

        internal static void CheckReadiness(string sample)
        {
            var server=new TcpListener(IPAddress.Loopback,0);
            server.Start();
            try
            {
                var origin=new Uri("http://127.0.0.1:"+((IPEndPoint)server.LocalEndpoint).Port);
                string ready="{\"status\":\"ready\",\"database\":true}";
                Func<int,string,string,ServerProbe.Result> probe=(code,body,type)=>{
                    var request=new ServerProbe(origin);
                    Require(!server.Pending());
                    var sent=ReadyResponse(server,code,body,type);
                    var result=request.Check();
                    sent.GetAwaiter().GetResult();
                    Require(!server.Pending());
                    return result;
                };
                Require(probe(200,ready,"application/json; charset=utf-8")==ServerProbe.Result.Ready);
                Require(probe(200,ready,"text/html")==ServerProbe.Result.Unexpected);
                Require(probe(200,"{\"status\":\"ready\",\"database\":false}","application/json")==ServerProbe.Result.Unexpected);
                Require(probe(200,"{\"status\":\"ready\"}","application/json")==ServerProbe.Result.Unexpected);
                Require(probe(503,"{\"status\":\"unavailable\",\"database\":false}","application/json")==ServerProbe.Result.Unavailable);
                Require(probe(302,ready,"application/json")==ServerProbe.Result.Redirect);
                Require(probe(200,ready+new string(' ',4096),"application/json")==ServerProbe.Result.Unexpected);
                var connection=new DeviceConnection(DeviceProfile.Create(origin,true));
                Require(!connection.LastConfirmed.HasValue);
                connection.Observe(200,Show.Parse(File.ReadAllText(sample)));
                var confirmed=connection.LastConfirmed;
                Require(confirmed.HasValue && connection.Connected);
                Require(connection.Describe(connection.Message,confirmed.Value.AddSeconds(31)).Contains("قديمة"));
                Require(!connection.Describe(connection.Message,confirmed.Value.AddSeconds(20)).Contains("قديمة"));
                connection.Observe(-1,null);
                Require(connection.Offline && connection.LastConfirmed==confirmed && !connection.Connected);
                Require(connection.Describe(connection.Message,DateTime.UtcNow).Contains("محلية"));
                connection.Observe(403,null);
                Require(!connection.Connected && !connection.Offline && connection.Latest==null);
                Require(connection.Describe(connection.Message,DateTime.UtcNow).Contains("صلاحية"));
                using (var window=new ControlWindow()) window.CheckDeviceSettings(server,origin,ready);
                Require(!server.Pending());
            }
            finally { server.Stop(); }
            Console.WriteLine("PASS anonymous readiness, no redirects or credentials, pairing and offline states, isolated settings");
        }

        private static void RunIsolated(string sample)
        {
            CheckReadiness(sample);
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
        internal void CheckDeviceSettings(TcpListener server,Uri origin,string ready)
        {
            using (var dialog=DeviceDialog())
            {
                var address=(TextBox)FindControl(dialog,c=>c.AccessibleName=="عنوان خادم مدار");
                var enabled=(CheckBox)FindControl(dialog,c=>c is CheckBox);
                var probe=(Button)FindControl(dialog,c=>c.Text=="فحص الخادم");
                var sync=(Button)FindControl(dialog,c=>c.Text=="مزامنة الآن");
                var hint=(Label)FindControl(dialog,c=>c.AccessibleName=="نتيجة فحص الخادم");
                DeviceChecks.Require(!enabled.Checked && !probe.Enabled && !sync.Enabled);
                address.Text=origin.AbsoluteUri;
                DeviceChecks.Require(probe.Enabled && !sync.Enabled && !server.Pending());
                var sent=DeviceChecks.ReadyResponse(server,200,ready);
                typeof(Button).GetMethod("OnClick",System.Reflection.BindingFlags.Instance|System.Reflection.BindingFlags.NonPublic)
                    .Invoke(probe,new object[]{EventArgs.Empty});
                DeviceChecks.Until(()=>sent.IsCompleted && probe.Enabled);
                sent.GetAwaiter().GetResult();
                DeviceChecks.Require(hint.Text.Contains("الخادم جاهز") && device==null && loaded==null && !Active);
                address.Text=origin.AbsoluteUri+"private";
                DeviceChecks.Require(!probe.Enabled && !hint.Text.Contains("الخادم جاهز"));
            }
        }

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
