using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        internal readonly string devicePath;
        private readonly Button deviceSettings = Action(Ui.T("اتصال مدار"));
        private readonly Button localLibrary = Action(Ui.T("حفظ وفتح محلي"));
        private readonly Timer deviceTimer = new Timer { Interval=10000 };
        private DeviceConnection device;
        private MadarGraphics.Show loaded;
        private string sourceFingerprint;
        private bool invalidProfile;

        private bool ConnectionOffline { get { return (session != null && session.Offline) ||
            (sourceFingerprint != null && device != null && device.Offline); } }
        private bool DeviceMatchesLoaded
        {
            get { return device != null && device.Latest != null && sourceFingerprint == device.Profile.Fingerprint &&
                loaded != null && loaded.BulletinId == device.Latest.BulletinId && loaded.Snapshot == device.Latest.Snapshot; }
        }
        private bool DeviceAllowsLoaded
        {
            get { return sourceFingerprint == null || (DeviceMatchesLoaded && (device.Connected || device.Offline)); }
        }
        private bool CanSaveLoaded { get { return loaded != null && !Active && !physical && Allowed; } }
        private bool CanReview { get { return !Active && !physical && device != null && device.Connected && !DeviceMatchesLoaded; } }
        private string DeviceMessage
        {
            get
            {
                if (invalidProfile) return Ui.T("تعذّر فتح إعدادات الجهاز بهذا الحساب. راجع «اتصال مدار».");
                if (device == null) return sourceFingerprint == null ? Ui.T("لم يُضبط اتصال مدار.") : Ui.T("أُلغي الربط المحلي. افتح نسخة محفوظة أو أعد الاتصال.");
                if (device.Connected && !DeviceMatchesLoaded)
                    return (Active ? Ui.T("نشرة واردة بعد انتهاء العرض · ") : Ui.T("نشرة بانتظار المراجعة · ")) + device.Latest.Title + " · " + device.Latest.Stories.Count + Ui.T(" أخبار");
                return device.Message;
            }
        }
        private void ConnectControls()
        {
            fromMadar.Click+=delegate { BrowseMadar(); };
            localLibrary.Click += delegate { LibraryPanel(); };
            deviceSettings.Click += delegate { ConfigureDevice(); };
            deviceTimer.Tick += delegate { PollDevice(); };
            // Only Program.Main provides the production profile path. Hidden test
            // windows without an explicit temporary profile never load settings.
            if (devicePath != null) Shown += delegate {
                try { InstallDevice(DeviceProfile.Load(devicePath)); }
                catch { invalidProfile = true; RefreshControls(); }
            };
        }

        private void StopDevice()
        {
            deviceTimer.Stop();
            if (device != null) device.Stop();
            device = null;
        }

        private void InstallDevice(DeviceProfile profile)
        {
            StopDevice();
            invalidProfile = false;
            if (profile != null)
            {
                device = new DeviceConnection(profile);
                if (profile.Enabled) PollDevice();
            }
            RefreshControls();
        }

        private string SnapshotDeviceState()
        {
            if (!DeviceMatchesLoaded || !device.Connected || loaded.FromFile || session != null) return null;
            var visible = new System.Collections.Generic.SortedSet<int>();
            long milliseconds = clock.ElapsedMilliseconds;
            foreach (var run in running) if (run.Visible(milliseconds)) visible.Add(run.Cue.Layer);
            return new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(new {
                bulletinId=loaded.BulletinId, snapshot=loaded.Snapshot, layers=visible, mode=Active ? "output" : "preview"
            });
        }

        private async void PollDevice()
        {
            var current = device;
            if (current == null || !current.Profile.Enabled || current.Busy) return;
            deviceTimer.Stop();
            var result = await current.Request(SnapshotDeviceState()).ConfigureAwait(false);
            try
            {
                BeginInvoke((MethodInvoker)delegate {
                    if (IsDisposed || current != device) return;
                    current.Finish(result);
                    FollowLiveStory();
                    RefreshControls();
                    deviceTimer.Interval = FollowingStory && current.Connected ? 2000 : current.Delay;
                    deviceTimer.Start();
                });
            }
            catch (InvalidOperationException) { /* Closing while a request was in flight. */ }
        }

        private void RefreshDeviceBar()
        {
            fromMadar.Enabled=devicePath!=null && !ExitRisk && !OgrafRunning;
            bool visible = session != null || device != null || invalidProfile || sourceFingerprint != null;
            followBar.Visible = visible;
            body.RowStyles[2].Height = visible ? 44 : 0;
            deviceSettings.Text = session != null && CanReview ? Ui.T("وارد مدار") : Ui.T("اتصال مدار");
            apply.Text = session == null ? Ui.T("مراجعة الوارد") : Ui.T("تطبيق التحديث");
            disconnect.Text = session == null ? Ui.T("تعطيل الاتصال") : Ui.T("قطع الاتصال");
            if (session != null) return;
            apply.Enabled = CanReview;
            disconnect.Enabled = !Active && !physical && device != null && device.Profile.Enabled;
            connection.Text = DeviceMessage;
            connection.ForeColor = device != null && device.Connected ? Mint : Pale;
        }

        private void ReviewIncoming()
        {
            if (!CanReview) return;
            var request = device;
            var candidate = request.Latest;
            string warning = session != null && session.Following ? Ui.T("سيُفصل التسليم السابق. ") : "";
            string message = warning + Ui.T("تحميل قائمة التشغيل الواردة؟ لن يبدأ التشغيل ولن تتغير ملفاتك المحلية.");
            var details = new StringBuilder(candidate.Title);
            foreach (var story in candidate.Stories)
            {
                details.Append("\r\n\r\n").Append(story.Title);
                foreach (var cue in story.Cues)
                    details.Append("\r\n   ·  ").Append(cue.Layer).Append("   ").Append(LabelOf(cue));
                if (details.Length > 100000)
                {
                    details.Append(Ui.T("\r\n… تعرض القائمة بعد التحميل باقي العناصر."));
                    break;
                }
            }
            using (var dialog = new OperatorDialog(this) { Text=Ui.T("مراجعة قائمة التشغيل من مدار"), StartPosition=FormStartPosition.CenterParent,
                RightToLeft=Ui.Direction, RightToLeftLayout=!Ui.English, Font=Font, BackColor=Ink, ClientSize=new Size(670,410) })
            {
                var layout = Grid(new[] { -100 },new[] { 64,-100,54 });
                layout.Padding = new Padding(10);
                dialog.Controls.Add(layout);
                layout.Controls.Add(Caption(message),0,0);
                layout.Controls.Add(new TextBox { AccessibleName=Ui.T("النشرة الواردة"), ReadOnly=true, Multiline=true,
                    Dock=DockStyle.Fill, ScrollBars=ScrollBars.Vertical, ForeColor=Color.White, BackColor=Card, Text=details.ToString() },0,1);
                var buttons = Grid(new[] { -50,-50 },new[] { -100 });
                Button confirm=Action(Ui.T("تحميل القائمة دون تشغيل")), cancel=Action(Ui.T("الاحتفاظ بالقائمة الحالية"));
                Accent(confirm,Signal);
                confirm.DialogResult=DialogResult.OK;
                cancel.DialogResult=DialogResult.Cancel;
                dialog.CancelButton=cancel;
                buttons.Controls.Add(confirm,0,0);
                buttons.Controls.Add(cancel,1,0);
                layout.Controls.Add(buttons,0,2);
                dialog.Shown += delegate { cancel.Focus(); };
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
            }
            // Polling continues inside the modal message loop. Never substitute a
            // newer response behind the operator's already-open confirmation.
            if (!CanReview || request != device || candidate != device.Latest)
            {
                status.Text = Ui.T("تغيّرت النشرة أو حالة الاتصال. افتح المراجعة من جديد.");
                return;
            }
            LoadShow(candidate,null,true);
        }

        private bool SaveProfile(DeviceProfile profile,Form owner)
        {
            try
            {
                if (profile == null) File.Delete(devicePath);
                else profile.Save(devicePath);
            }
            catch
            {
                MessageBox.Show(owner,Ui.T("تعذّر حفظ إعدادات الجهاز محليًا. لم يتغيّر الاتصال."),Ui.T("اتصال مدار"));
                return false;
            }
            InstallDevice(profile);
            return true;
        }

        private static bool ConfirmSetting(Form owner,string message)
        {
            return MessageBox.Show(owner,message,Ui.T("اتصال مدار"),MessageBoxButtons.YesNo,MessageBoxIcon.Warning,
                MessageBoxDefaultButton.Button2,MessageBoxOptions.RtlReading|MessageBoxOptions.RightAlign) == DialogResult.Yes;
        }

        private void DisableDevice()
        {
            if (device == null || Active || physical || !device.Profile.Enabled) return;
            if (ConfirmSetting(this,Ui.T("تعطيل الاتصال التلقائي مع الاحتفاظ ببصمة الجهاز؟ احفظ نسخة محلية قبل التعطيل إن كنت تحتاجها.")))
                SaveProfile(device.Profile.Configure(device.Profile.Origin,false),this);
        }

        private void ConfigureDevice()
        {
            if (devicePath == null || Active || physical) return;
            using (var dialog=DeviceDialog())
            {
                if (dialog.ShowDialog(this)==DialogResult.Retry) ReviewIncoming();
            }
        }

        private OperatorDialog DeviceDialog()
        {
                var dialog = new OperatorDialog(this) { Text=Ui.T("اتصال مدار"), StartPosition=FormStartPosition.CenterParent, BackColor=Ink,
                RightToLeft=Ui.Direction, RightToLeftLayout=!Ui.English, Font=Font, FormBorderStyle=FormBorderStyle.FixedDialog,
                ClientSize=new Size(760,536), MinimizeBox=false, MaximizeBox=false };
                var update = new Timer { Interval=500 };
                var layout = Grid(new[] { -100 },new[] { 40,36,50,42,36,48,40,52,61,44,57 });
                layout.Padding = new Padding(14);
                dialog.Controls.Add(layout);
                layout.Controls.Add(Strong(Ui.T("خادم مدار وربط الجهاز بالمحطة"),Color.White,12),0,0);
                layout.Controls.Add(Caption(Ui.T("أدخل عنوان الخادم عبر HTTPS. يُقبل HTTP على هذا الكمبيوتر فقط.")),0,1);
                var server=Grid(new[]{ -100,178 },new[]{ -100 });
                Uri suggested;
                var initialServer = device != null ? device.Profile.Origin.GetLeftPart(UriPartial.Authority) :
                    DeviceProfile.TryOrigin(MadarInstall.Source, out suggested) ? suggested.GetLeftPart(UriPartial.Authority) : "";
                var address = new TextBox { AccessibleName=Ui.T("عنوان خادم مدار"), BackColor=Card, ForeColor=Color.White,
                    Text=initialServer, Dock=DockStyle.Fill,
                    MaxLength=320, RightToLeft=RightToLeft.No, Margin=new Padding(6,10,6,0) };
                var test=Action(Ui.T("فحص الخادم"));
                server.Controls.Add(address,0,0); server.Controls.Add(test,1,0);
                layout.Controls.Add(server,0,2);
                string description=Ui.T("يفحص جاهزية الخادم فقط، دون إرسال مفتاح الجهاز أو حالة الطبقات.");
                var readiness=Caption(description);
                readiness.AccessibleName=Ui.T("نتيجة فحص الخادم");
                layout.Controls.Add(readiness,0,3);
                var enabled = new CheckBox { Text=Ui.T("تفعيل المزامنة عند الحفظ وعند تشغيل البرنامج"), Dock=DockStyle.Fill, ForeColor=Color.White,
                    Checked=device != null && device.Profile.Enabled };
                layout.Controls.Add(enabled,0,4);
                var instructions = Caption(Ui.T("احفظ العنوان ثم سجّل البصمة العامة في إعدادات مدار. يحدّد حساب التسجيل المحطة والصلاحيات."));
                layout.Controls.Add(instructions,0,5);
                var fingerprint = new TextBox { ReadOnly=true, AccessibleName=Ui.T("بصمة الجهاز العامة"), BackColor=Card, ForeColor=Mint,
                    Dock=DockStyle.Fill, RightToLeft=RightToLeft.No, Font=new Font("Consolas",10), Margin=new Padding(6,6,6,0) };
                layout.Controls.Add(fingerprint,0,6);
                var tools = Grid(new[] { -34,-33,-33 },new[] { -100 });
                Button copy=Action(Ui.T("نسخ البصمة العامة")), retry=Action(Ui.T("مزامنة الآن")), review=Action(Ui.T("مراجعة الوارد"));
                tools.Controls.Add(copy,0,0); tools.Controls.Add(retry,1,0); tools.Controls.Add(review,2,0);
                layout.Controls.Add(tools,0,7);
                var info = Caption(DeviceMessage);
                layout.Controls.Add(info,0,8);
                layout.Controls.Add(Caption(Ui.T("حالة الربط لا تؤكّد وصول صورة الطبقات. للمعاينة بلا شبكة اختر «حفظ وفتح محلي» من الكنترول.")),0,9);
                var actions = Grid(new[] { -34,-33,-33 },new[] { -100 });
                Button save=Action(Ui.T("حفظ الإعدادات")), forget=Action(Ui.T("نسيان هذا الجهاز")), close=Action(Ui.T("عودة"));
                Accent(save,Signal);
                close.DialogResult=DialogResult.Cancel;
                dialog.CancelButton=close;
                actions.Controls.Add(save,0,0); actions.Controls.Add(forget,1,0); actions.Controls.Add(close,2,0);
                layout.Controls.Add(actions,0,10);
                ServerProbe checking=null;
                DateTime? checkedAt=null;
                System.Action refreshPanel = delegate {
                    Uri parsed;
                    bool valid = DeviceProfile.TryOrigin(address.Text.Trim(),out parsed);
                    bool same = valid && device != null && parsed == device.Profile.Origin;
                    test.Enabled = valid && checking==null;
                    if (checkedAt.HasValue && DateTime.UtcNow-checkedAt.Value>TimeSpan.FromSeconds(30)) {
                        checkedAt=null;
                        readiness.Text=Ui.T("فحص الخادم السابق قديم. أعد الفحص عند الحاجة.");
                        readiness.ForeColor=Pale;
                    }
                    save.Enabled = valid && (!same || enabled.Checked != device.Profile.Enabled);
                    forget.Enabled = device != null || invalidProfile;
                    string key = same ? device.Profile.Fingerprint : "";
                    if (fingerprint.Text != key) fingerprint.Text = key;
                    copy.Enabled = same;
                    retry.Enabled = same && device.Profile.Enabled && enabled.Checked && !device.Busy;
                    review.Enabled = same && CanReview;
                    info.Text = address.TextLength > 0 && !valid ? Ui.T("أدخل عنوانًا بلا مسار أو معاملات مثل https://madar.example.org") :
                        valid && !same ? Ui.T("احفظ العنوان لإنشاء بصمة جديدة.") :
                        invalidProfile ? DeviceMessage :
                        !same ? Ui.T("أدخل عنوان الخادم ثم اختر «فحص الخادم».") :
                        device.Describe(DeviceMessage,DateTime.UtcNow);
                };
                test.Click += async delegate {
                    Uri origin;
                    if (checking!=null || !DeviceProfile.TryOrigin(address.Text.Trim(),out origin)) return;
                    ServerProbe request=null;
                    try {
                        request=checking=new ServerProbe(origin);
                        checkedAt=null;
                        readiness.Text=Ui.T("جارٍ فحص جاهزية الخادم فقط…");
                        readiness.ForeColor=Pale;
                        refreshPanel();
                        var reply=await Task.Run(()=>request.Check());
                        if (dialog.IsDisposed || checking!=request) return;
                        checkedAt=DateTime.UtcNow;
                        readiness.Text=ServerProbe.Explain(reply)+" · "+DateTime.Now.ToString("HH:mm:ss");
                        readiness.ForeColor=reply==ServerProbe.Result.Ready ? Mint : Pale;
                    }
                    catch (Exception) {
                        if (dialog.IsDisposed || checking!=request) return;
                        readiness.Text=Ui.T("تعذّر إجراء الفحص. راجع العنوان وإعدادات الشبكة.");
                    }
                    checking=null;
                    refreshPanel();
                };
                save.Click += delegate {
                    Uri parsed;
                    if (!DeviceProfile.TryOrigin(address.Text.Trim(),out parsed)) return;
                    bool changed = invalidProfile || (device != null && device.Profile.Origin != parsed);
                    if (changed && !ConfirmSetting(dialog,Ui.T("تغيير عنوان مدار ينشئ مفتاحًا وبصمة جديدين. سجّل البصمة الجديدة وألغِ السابقة في مدار. متابعة؟"))) return;
                    if (!changed && device != null && device.Profile.Enabled && !enabled.Checked &&
                        !ConfirmSetting(dialog,Ui.T("تعطيل الاتصال مع الاحتفاظ بالبصمة؟ احفظ نسخة محلية قبل التعطيل إن كنت تحتاجها."))) return;
                    var next = device == null ? DeviceProfile.Create(parsed,enabled.Checked) : device.Profile.Configure(parsed,enabled.Checked);
                    if (SaveProfile(next,dialog)) instructions.Text = Ui.T("تم الحفظ. سجّل البصمة في حساب المحطة في مدار، ثم اربط بها نشرة معتمدة.");
                    refreshPanel();
                };
                forget.Click += delegate {
                    if (!ConfirmSetting(dialog,Ui.T("حذف مفتاح الجهاز من حساب ويندوز؟ سيتطلب الاتصال بصمة جديدة. ألغِ التسجيل السابق من إعدادات مدار أيضًا."))) return;
                    if (SaveProfile(null,dialog)) { address.Clear(); enabled.Checked=false; instructions.Text=Ui.T("حُذف المفتاح المحلي. لم تُحذف ملفات النشرات."); }
                    refreshPanel();
                };
                copy.Click += delegate {
                    try { Clipboard.SetText(fingerprint.Text); instructions.Text=Ui.T("نُسخت البصمة العامة فقط. ألصقها في إعدادات مدار."); }
                    catch { fingerprint.SelectAll(); fingerprint.Focus(); instructions.Text=Ui.T("انسخ البصمة المحدّدة يدويًا."); }
                };
                retry.Click += delegate { PollDevice(); refreshPanel(); };
                review.Click += delegate { dialog.DialogResult=DialogResult.Retry; };
                address.TextChanged += delegate {
                    if (checking!=null) checking.Cancel();
                    checking=null;
                    checkedAt=null;
                    readiness.Text=description;
                    readiness.ForeColor=Pale;
                    refreshPanel();
                };
                enabled.CheckedChanged += delegate { refreshPanel(); };
                update.Tick += delegate { refreshPanel(); };
                refreshPanel();
                dialog.Shown += delegate { update.Start(); };
                dialog.Disposed += delegate { update.Dispose(); if (checking!=null) checking.Cancel(); };
                return dialog;
        }
    }
}
