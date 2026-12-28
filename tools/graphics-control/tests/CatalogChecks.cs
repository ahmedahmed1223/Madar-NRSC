using System;
using System.Drawing;
using System.IO;
using System.Net.Sockets;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Globalization;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        internal void CheckCatalog(TcpListener server,DeviceProfile profile,string sample)
        {
            deviceTimer.Stop();
            string day=DateTime.Today.ToString("yyyy-MM-dd",CultureInfo.InvariantCulture);
            string date="\"date\":\""+day+"\"";
            string catalog="{"+date+",\"timeZone\":\"Asia/Hebron\",\"items\":["+
                "{\"kind\":\"bulletin\",\"id\":\"graf-control-test\",\"time\":\"09:00\",\"title\":\"نشرة الصباح\",\"version\":1},"+
                "{\"kind\":\"episode\",\"id\":\"water\",\"time\":\"17:30\",\"title\":\"حقول · حلقة ترشيد المياه\",\"version\":2}]}";
            var episode=new DeviceCatalog(catalog,day).Items[1];
            string data=sample.Replace("\"graf-control-test\"","\"episode:water\"");
            string select=date+",\"kind\":\"episode\",\"id\":\"water\",\"version\":2";
            DeviceChecks.Require(!CatalogEntry.ValidDay("2026-02-29") && CatalogEntry.ValidDay("2028-02-29"));
            var previous=loaded;
            var request=DeviceChecks.Serve(server,profile,null,200,catalog,null,null,"catalog",date);
            Task response=null;
            Exception failed=null;
            using(var driver=new Timer {Interval=50}) {
                var deadline=System.Diagnostics.Stopwatch.StartNew();
                driver.Tick+=delegate {
                    var form=Application.OpenForms[Application.OpenForms.Count-1] as ProgramCatalogDialog;
                    if(form==null)return;
                    try {
                        if(deadline.ElapsedMilliseconds>8000)throw new TimeoutException("Device catalog was not ready");
                        var results=(ListBox)FindControl(form,c=>c.AccessibleName=="النشرات والحلقات");
                        if(response!=null || results.Items.Count==0)return;
                        request.GetAwaiter().GetResult();
                        DeviceChecks.Require(results.Items.Count==2 && !Active && loaded==previous);
                        form.Update();
                        string path=Environment.GetEnvironmentVariable("MADAR_CATALOG_PNG");
                        if(!String.IsNullOrEmpty(path))using(var image=new Bitmap(form.Width,form.Height)){
                            form.DrawToBitmap(image,new Rectangle(Point.Empty,form.Size));
                            image.Save(path,System.Drawing.Imaging.ImageFormat.Png);
                        }
                        ((ComboBox)FindControl(form,c=>c.AccessibleName=="نوع القائمة")).SelectedIndex=2;
                        var searchBox=(TextBox)FindControl(form,c=>c.AccessibleName=="البحث بالعنوان");
                        searchBox.Text="نشرة";
                        DeviceChecks.Require(results.Items.Count==0);
                        searchBox.Text="ترشيد";DeviceChecks.Require(results.Items.Count==1);
                        results.SelectedIndex=0;
                        response=DeviceChecks.Serve(server,profile,null,200,data,null,null,"select",select);
                        ((Button)FindControl(form,c=>c.Text=="تحميل دون تشغيل")).PerformClick();
                    } catch(Exception ex) {failed=ex; form.Close();}
                };
                driver.Start();
                fromMadar.PerformClick();
                driver.Stop();
            }
            if(failed!=null)throw failed;
            DeviceChecks.Require(response!=null);
            response.GetAwaiter().GetResult();
            DeviceChecks.Require(loaded.BulletinId==episode.Key && DeviceMatchesLoaded && !Active && !physical && Allowed);
            deviceTimer.Stop();
            string selector="\"selector\":"+episode.Selector;
            foreach(var status in new[]{204,403}) {
                var reply=DeviceChecks.Serve(server,profile,loaded.Snapshot,status,null,SnapshotDeviceState(),null,"sync",selector);
                PollDevice();
                DeviceChecks.Until(()=>reply.IsCompleted && !device.Busy);
                reply.GetAwaiter().GetResult();
                deviceTimer.Stop();
                DeviceChecks.Require(Allowed==(status==204) && !Active && !physical);
            }
            device.Observe(200,MadarGraphics.Show.Parse(sample));
            DeviceChecks.Require(!Allowed && !take.Enabled && device.Latest==null);
            device.Observe(200,loaded);
            RefreshControls();
            DeviceChecks.Require(Allowed);
            var old=device;
            var rejected=DeviceChecks.Serve(server,profile,null,403,null,null,null,"catalog",date);
            using(var wait=new Timer {Interval=45}) {
                var limit=System.Diagnostics.Stopwatch.StartNew();
                wait.Tick+=delegate {
                    var d=Application.OpenForms[Application.OpenForms.Count-1] as ProgramCatalogDialog;
                    if(d!=null && (old!=device || limit.ElapsedMilliseconds>6000))d.Close();
                };
                wait.Start();
                fromMadar.PerformClick();
            }
            DeviceChecks.Require(rejected.IsCompleted && old!=device);
            rejected.GetAwaiter().GetResult();
            deviceTimer.Stop();
            old.Finish(new DeviceConnection.Reply(200,loaded));
            device.Observe(-1,null);
            DeviceChecks.Require(!Allowed && !take.Enabled && old.Latest==null && device.Latest==null && !Active);
            device=new DeviceConnection(profile);
            device.Observe(200,loaded);
            RejectCatalog(device,403,null);
            DeviceChecks.Require(device.Connected && Allowed);
            Console.WriteLine("PASS authorized date catalog, filter, episode selection, sync, permission withdrawal, wrong-list rejection.");
        }
    }
}
