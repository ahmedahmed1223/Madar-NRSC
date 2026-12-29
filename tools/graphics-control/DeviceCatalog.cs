using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace MadarGraphics
{
    internal sealed class CatalogEntry
    {
        internal readonly string Day,Kind,Id,Title,Time;
        internal readonly int Version;
        internal string Key {get {return Kind=="episode" ? "episode:"+Id : Id;}}
        internal string Selector {get {return new JavaScriptSerializer().Serialize(new {date=Day,kind=Kind,id=Id});}}
        internal CatalogEntry(string day,string kind,string id,string title,string time,int version)
        {
            Day=day; Kind=kind; Id=id; Title=title; Time=time; Version=version;
            if(!ValidDay(day) || (kind!="episode" && kind!="bulletin") || !ValidLabel(id,200) ||
                !ValidLabel(title,512) || version<1 || time==null || time!="" &&
                !Regex.IsMatch(time,@"\A(?:[01][0-9]|2[0-3]):[0-5][0-9]\z"))throw new InvalidDataException();
        }
        internal static bool ValidDay(string day)
        {
            DateTime parsed;
            return DateTime.TryParseExact(day,"yyyy-MM-dd",CultureInfo.InvariantCulture,DateTimeStyles.None,out parsed);
        }
        internal static bool ValidLabel(string value,int max)
        {
            return !String.IsNullOrWhiteSpace(value) && value.Length<=max &&
                !Regex.IsMatch(value,@"[\p{Cc}\u202a-\u202e\u2066-\u2069]");
        }
        public override string ToString() {return (Time==""?"—":Time)+"  ·  "+(Kind=="episode"?Ui.T("حلقة"):Ui.T("نشرة"))+"  ·  "+Title;}
    }

    internal sealed class DeviceCatalog
    {
        internal readonly List<CatalogEntry> Items=new List<CatalogEntry>();
        internal readonly string Zone;
        internal DeviceCatalog(string json,string day)
        {
            var root=new JavaScriptSerializer {MaxJsonLength=2*1024*1024,RecursionLimit=6}.DeserializeObject(json) as Dictionary<string,object>;
            if(root==null || (string)root["date"]!=day || !CatalogEntry.ValidDay(day))throw new InvalidDataException();
            Zone=root["timeZone"] as string;
            if(!CatalogEntry.ValidLabel(Zone,100))throw new InvalidDataException();
            var unique=new HashSet<string>();
            foreach(object item in (object[])root["items"]) {
                var row=(Dictionary<string,object>)item;
                var entry=new CatalogEntry(day,(string)row["kind"],(string)row["id"],(string)row["title"],(string)row["time"],(int)row["version"]);
                if(!unique.Add(entry.Key))throw new InvalidDataException();
                Items.Add(entry);
            }
        }
    }

    internal sealed partial class DeviceProfile
    {
        internal HttpWebRequest CatalogRequest(bool select)
        {
            if(!Enabled)throw new InvalidOperationException();
            var request=Transfer.Request(Origin,select?"devices/select":"devices/catalog");
            request.UseDefaultCredentials=false; request.CookieContainer=null;
            if(Origin.IsLoopback)request.Proxy=null;
            return request;
        }
        internal string ReadCatalog(HttpWebRequest request,string date,CatalogEntry selection)
        {
            bool select=selection!=null;
            if(!Enabled || !CatalogEntry.ValidDay(date) || select && date!=selection.Day ||
                request.RequestUri!=new Uri(Origin,"/api/v1/graphics-control/devices/"+(select?"select":"catalog")) ||
                request.AllowAutoRedirect || request.Method!="POST")throw new InvalidOperationException();
            var serializer=new JavaScriptSerializer();
            string body=select ? serializer.Serialize(new {token,date,kind=selection.Kind,id=selection.Id,version=selection.Version})
                : serializer.Serialize(new {token,date});
            string live,session;
            return Transfer.Post(request,body,false,(select?16:2)*1024*1024,out live,out session);
        }
    }

    public sealed partial class ControlWindow
    {
        // Reject a catalog list immediately. Replacing the connection prevents
        // a late 204 or a transient network failure from restoring its rights.
        // The default assignment has its own, independent authorization.
        private void RejectCatalog(DeviceConnection expected,int code,CatalogEntry item)
        {
            if(expected!=device || expected.Selection==null)return;
            if(code==409 && (item==null || expected.Selection.Selector!=item.Selector))return;
            if(code!=403 && code!=409)return;
            StopDevice();
            device=new DeviceConnection(expected.Profile,expected.Selection);
            device.Observe(code,null);
            RefreshControls();
            deviceTimer.Interval=device.Delay;
            deviceTimer.Start();
        }
        private void BrowseMadar()
        {
            if(ExitRisk || OgrafRunning || devicePath==null)return;
            if(device==null || !device.Profile.Enabled)ConfigureDevice();
            if(device==null || !device.Profile.Enabled || ExitRisk)return;
            var original=device;
            var profile=original.Profile;
            var picker=new ProgramCatalogDialog(this,profile);
            using(picker) {
                if(picker.ShowDialog(this)!=DialogResult.OK || device==null || device.Profile!=profile || ExitRisk || OgrafRunning)return;
                if(picker.DefaultAssignment) {
                    InstallDevice(profile);
                    status.Text=Ui.T("استُعيدت متابعة التعيين من إعدادات مدار. راجع الوارد قبل تحميله.");
                    return;
                }
                if(picker.Selected==null || picker.Result==null || picker.Result.BulletinId!=picker.Selected.Key)return;
                StopDevice();
                device=new DeviceConnection(profile,picker.Selected);
                device.Observe(200,picker.Result);
                LoadShow(picker.Result,null,true);
                deviceTimer.Interval=device.Delay;
                deviceTimer.Start();
                status.Text=Ui.T("حُمّلت القائمة دون تشغيل. راجع العناصر في المعاينة.");
            }
        }

        private sealed class ProgramCatalogDialog : Form
        {
            private readonly ControlWindow console;
            private readonly DeviceProfile profile;
            private readonly ListBox rows=new ListBox {Dock=DockStyle.Fill,AccessibleName=Ui.T("النشرات والحلقات"),IntegralHeight=false,
                BackColor=Card,ForeColor=Color.White,BorderStyle=BorderStyle.None,ItemHeight=40,DrawMode=DrawMode.OwnerDrawFixed};
            private readonly DateTimePicker date=new DateTimePicker {AccessibleName=Ui.T("تاريخ المحطة"),Format=DateTimePickerFormat.Custom,
                CustomFormat="dd'/'MM'/'yyyy",RightToLeft=RightToLeft.No,Dock=DockStyle.Fill,Margin=new Padding(6,9,6,0)};
            private readonly ComboBox kind=new ComboBox {AccessibleName=Ui.T("نوع القائمة"),Dock=DockStyle.Fill,
                DropDownStyle=ComboBoxStyle.DropDownList,BackColor=Card,FlatStyle=FlatStyle.Flat,Margin=new Padding(6,9,6,0)};
            private readonly TextBox search=new TextBox {AccessibleName=Ui.T("البحث بالعنوان"),BackColor=Card,ForeColor=Color.White,
                Dock=DockStyle.Fill,Margin=new Padding(4,9,4,0)};
            private readonly Label message=Caption(""),zone=Caption("");
            private readonly Button load=Action(Ui.T("تحميل دون تشغيل")),reload=Action(Ui.T("تحديث"));
            private DeviceCatalog catalog;
            private HttpWebRequest pending;
            internal bool DefaultAssignment;
            internal CatalogEntry Selected;
            internal MadarGraphics.Show Result;

            internal ProgramCatalogDialog(ControlWindow owner,DeviceProfile connection)
            {
                console=owner;
                profile=connection;
                Text=Ui.T("قوائم التشغيل من مدار"); Icon=ApplicationIcon; Font=owner.Font; StartPosition=FormStartPosition.CenterParent;
                ClientSize=new Size(780,496); MinimumSize=new Size(668,414);
                RightToLeft=Ui.Direction; RightToLeftLayout=!Ui.English; BackColor=Ink; ForeColor=Color.White;
                var root=Grid(new[]{-100},new[]{52,48,36,-100,60,52});
                root.Padding=new Padding(16,4,16,12);
                Controls.Add(root);
                root.Controls.Add(Strong(Ui.T("اختر نشرة أو حلقة برنامج"),Color.White,15),0,0);
                var filters=Grid(new[]{150,135,64,-100,92},new[]{-100});
                filters.Controls.Add(date,0,0);filters.Controls.Add(kind,1,0);
                filters.Controls.Add(Caption(Ui.T("بحث")),2,0);filters.Controls.Add(search,3,0);filters.Controls.Add(reload,4,0);
                root.Controls.Add(filters,0,1);root.Controls.Add(zone,0,2);root.Controls.Add(rows,0,3);root.Controls.Add(message,0,4);
                owner.DarkList(kind);kind.Items.AddRange(new[]{Ui.T("الكل"),Ui.T("النشرات"),Ui.T("الحلقات")});kind.SelectedIndex=0;
                var buttons=Grid(new[]{-38,-36,-26},new[]{-100});
                var back=Action(Ui.T("إلغاء")); CancelButton=back; back.DialogResult=DialogResult.Cancel;
                var reset=Action(Ui.T("متابعة تعيين الإدارة"));
                reset.Visible=owner.device!=null && owner.device.Selection!=null;
                reset.Click+=delegate {
                    if(pending!=null || !ConfirmSetting(this,Ui.T("إيقاف متابعة القائمة المحددة والعودة لتعيين الإدارة؟")))return;
                    DefaultAssignment=true;DialogResult=DialogResult.OK;
                };
                Accent(load,Signal);load.Enabled=false;
                buttons.Controls.Add(load,0,0);buttons.Controls.Add(reset,1,0);buttons.Controls.Add(back,2,0);
                root.Controls.Add(buttons,0,5);
                rows.DrawItem+=delegate(object sender,DrawItemEventArgs e) {
                    if(e.Index<0 || e.Index>=rows.Items.Count)return;
                    bool selected=(e.State&DrawItemState.Selected)!=0;
                    var entry=(CatalogEntry)rows.Items[e.Index];
                    var r=e.Bounds;
                    using(var brush=new SolidBrush(selected?Signal:e.Index%2==0?Card:Rgb(0x16283a)))e.Graphics.FillRectangle(brush,r);
                    owner.Cell(e.Graphics,entry.Time==""?"—":entry.Time,new Rectangle(r.Right-84,r.Top,78,r.Height),selected?Color.White:Pale,true);
                    owner.Cell(e.Graphics,entry.Kind=="episode"?Ui.T("حلقة"):Ui.T("نشرة"),new Rectangle(r.Right-164,r.Top,74,r.Height),
                        selected?Color.White:entry.Kind=="episode"?Mint:Rgb(0xa2ceff),true);
                    owner.Cell(e.Graphics,entry.Title,new Rectangle(r.Left+10,r.Top,r.Width-186,r.Height),Color.White,false);
                    e.DrawFocusRectangle();
                };
                rows.SelectedIndexChanged+=delegate {load.Enabled=pending==null && rows.SelectedItem!=null;};
                load.Click+=delegate {if(rows.SelectedItem!=null)Fetch((CatalogEntry)rows.SelectedItem);};
                reload.Click+=delegate {Fetch(null);};
                date.ValueChanged+=delegate {Fetch(null);};
                search.TextChanged+=delegate {FilterCatalog();};
                kind.SelectedIndexChanged+=delegate {FilterCatalog();};
                Shown+=delegate {Fetch(null);};
                FormClosed+=delegate {CancelRequest();};
            }
            private void CancelRequest()
            {
                var previous=pending;pending=null;
                if(previous!=null)previous.Abort();
            }
            private void FilterCatalog()
            {
                if(catalog==null || pending!=null)return;
                rows.BeginUpdate();
                try {
                    rows.Items.Clear();
                    string query=search.Text.Trim();
                    foreach(var item in catalog.Items) {
                        if(kind.SelectedIndex==1 && item.Kind!="bulletin" || kind.SelectedIndex==2 && item.Kind!="episode")continue;
                        if(query=="" || item.Title.IndexOf(query,StringComparison.CurrentCultureIgnoreCase)>=0)rows.Items.Add(item);
                    }
                } finally {rows.EndUpdate();}
                zone.Text=Ui.T("عدد القوائم ")+rows.Items.Count+Ui.T("     ·     توقيت المحطة  ‎")+catalog.Zone;
                load.Enabled=false;
                message.Text=rows.Items.Count==0?Ui.T("لا توجد نتائج مطابقة. جرّب تاريخًا آخر أو غيّر الفلاتر."):
                    Ui.T("اختر عنوانًا لتحميل رسوماته المعتمدة. سيحل محل الوارد الحالي للجهاز دون تغيير تعيين الإدارة.");
            }
            private async void Fetch(CatalogEntry selection)
            {
                CancelRequest();
                bool selecting=selection!=null;
                if(!selecting){catalog=null;rows.Items.Clear();zone.Text="";}
                date.Enabled=kind.Enabled=search.Enabled=rows.Enabled=reload.Enabled=!selecting;
                load.Enabled=false;
                message.Text=selecting?Ui.T("جارٍ التحقق من إصدار القائمة وصلاحياتها…"):Ui.T("جارٍ تحميل قوائم المحطة…");
                string day=date.Value.ToString("yyyy-MM-dd",CultureInfo.InvariantCulture);
                var requester=console.device;
                int refused=requester.Denials;
                HttpWebRequest request=null;
                try {
                    request=pending=profile.CatalogRequest(selecting);
                    var text=await Task.Run(()=>profile.ReadCatalog(request,day,selection));
                    if(pending!=request || IsDisposed)return;
                    if(selecting) {
                        var value=await Task.Run(()=>MadarGraphics.Show.Parse(text));
                        if(pending!=request || IsDisposed)return;
                        if(requester!=console.device || requester.Denials!=refused) {
                            catalog=null; rows.Items.Clear(); zone.Text="";
                            message.Text=Ui.T("تغيّر إذن الجهاز أثناء التحميل. أعد التحقّق من القوائم.");
                            return;
                        }
                        if(value.BulletinId!=selection.Key || value.Stories.Count==0)throw new InvalidDataException();
                        Selected=selection; Result=value; DialogResult=DialogResult.OK;
                    } else {
                        catalog=new DeviceCatalog(text,day);
                        pending=null;
                        FilterCatalog();
                    }
                } catch(WebException error) {
                    using(var response=error.Response as HttpWebResponse) {
                        if(IsDisposed || pending!=request)return;
                        int code=response==null?0:(int)response.StatusCode;
                        if(code==403 || code==409) {
                            catalog=null; rows.Items.Clear(); zone.Text="";
                            console.RejectCatalog(requester,code,selection);
                        }
                        message.Text=code==403?Ui.T("التصفّح غير مفعّل لهذا الجهاز أو خارج صلاحياته. راجع إعدادات أجهزة الجرافيك في مدار."):
                            code==409?Ui.T("تغيّر الإصدار أو لا توجد رسومات معتمدة قابلة للتحميل. حدّث القائمة."):
                            code==429?Ui.T("طلبات كثيرة. انتظر قليلًا ثم حدّث القائمة."):
                            code==404?Ui.T("تحقّق من تحديث مدار وتوفر القائمة المختارة."):Ui.T("تعذّر الاتصال بمدار. تأكد من الشبكة ثم أعد المحاولة.");
                    }
                } catch(Exception) {
                    if(!IsDisposed && pending==request)message.Text=Ui.T("تعذّر التحقّق من بيانات القائمة. حدّثها من مدار ثم حاول مجددًا.");
                } finally {
                    if(!IsDisposed && request==pending) {
                        pending=null;
                        date.Enabled=kind.Enabled=search.Enabled=rows.Enabled=reload.Enabled=true;
                        load.Enabled=rows.SelectedItem!=null;
                    }
                }
            }
        }
    }
}
