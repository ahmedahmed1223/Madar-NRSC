using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        internal readonly string devicePath;
        private readonly Button deviceSettings = Action("اتصال مدار");
        private readonly Button localLibrary = Action("حفظ وفتح محلي");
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
                if (invalidProfile) return "تعذّر فتح إعدادات الجهاز بهذا الحساب. راجع «اتصال مدار».";
                if (device == null) return sourceFingerprint == null ? "لم يُضبط اتصال مدار." : "أُلغي الربط المحلي. افتح نسخة محفوظة أو أعد الاتصال.";
                if (device.Connected && !DeviceMatchesLoaded)
                    return (Active ? "نشرة واردة بعد انتهاء العرض · " : "نشرة بانتظار المراجعة · ") + device.Latest.Title + " · " + device.Latest.Stories.Count + " أخبار";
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
            deviceSettings.Text = session != null && CanReview ? "وارد مدار" : "اتصال مدار";
            apply.Text = session == null ? "مراجعة الوارد" : "تطبيق التحديث";
            disconnect.Text = session == null ? "تعطيل الاتصال" : "قطع الاتصال";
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
            string warning = session != null && session.Following ? "سيُفصل التسليم السابق. " : "";
            string message = warning + "تحميل قائمة التشغيل الواردة؟ لن يبدأ التشغيل ولن تتغير ملفاتك المحلية.";
            var details = new StringBuilder(candidate.Title);
            foreach (var story in candidate.Stories)
            {
                details.Append("\r\n\r\n").Append(story.Title);
                foreach (var cue in story.Cues)
                    details.Append("\r\n   ·  ").Append(cue.Layer).Append("   ").Append(LabelOf(cue));
                if (details.Length > 100000)
                {
                    details.Append("\r\n… تعرض القائمة بعد التحميل باقي العناصر.");
                    break;
                }
            }
            using (var dialog = new OperatorDialog(this) { Text="مراجعة قائمة التشغيل من مدار", StartPosition=FormStartPosition.CenterParent,
                RightToLeft=RightToLeft.Yes, RightToLeftLayout=true, Font=Font, BackColor=Ink, ClientSize=new Size(670,410) })
            {
                var layout = Grid(new[] { -100 },new[] { 64,-100,54 });
                layout.Padding = new Padding(10);
                dialog.Controls.Add(layout);
                layout.Controls.Add(Caption(message),0,0);
                layout.Controls.Add(new TextBox { AccessibleName="النشرة الواردة", ReadOnly=true, Multiline=true,
                    Dock=DockStyle.Fill, ScrollBars=ScrollBars.Vertical, ForeColor=Color.White, BackColor=Card, Text=details.ToString() },0,1);
                var buttons = Grid(new[] { -50,-50 },new[] { -100 });
                Button confirm=Action("تحميل القائمة دون تشغيل"), cancel=Action("الاحتفاظ بالقائمة الحالية");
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
                status.Text = "تغيّرت النشرة أو حالة الاتصال. افتح المراجعة من جديد.";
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
                MessageBox.Show(owner,"تعذّر حفظ إعدادات الجهاز محليًا. لم يتغيّر الاتصال.","اتصال مدار");
                return false;
            }
            InstallDevice(profile);
            return true;
        }

        private static bool ConfirmSetting(Form owner,string message)
        {
            return MessageBox.Show(owner,message,"اتصال مدار",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,
                MessageBoxDefaultButton.Button2,MessageBoxOptions.RtlReading|MessageBoxOptions.RightAlign) == DialogResult.Yes;
        }

        private void DisableDevice()
        {
            if (device == null || Active || physical || !device.Profile.Enabled) return;
            if (ConfirmSetting(this,"تعطيل الاتصال التلقائي مع الاحتفاظ ببصمة الجهاز؟ احفظ نسخة محلية قبل التعطيل إن كنت تحتاجها."))
                SaveProfile(device.Profile.Configure(device.Profile.Origin,false),this);
        }

        private void ConfigureDevice()
        {
            if (devicePath == null || Active || physical) return;
            using (var dialog = new Form { Text="اتصال مدار", StartPosition=FormStartPosition.CenterParent, BackColor=Ink,
                RightToLeft=RightToLeft.Yes, RightToLeftLayout=true, Font=Font, FormBorderStyle=FormBorderStyle.FixedDialog,
                ClientSize=new Size(760,500), MinimizeBox=false, MaximizeBox=false })
            using (var update = new Timer { Interval=500 })
            {
                var layout = Grid(new[] { -100 },new[] { 48,42,44,46,62,42,50,63,56 });
                layout.Padding = new Padding(18);
                dialog.Controls.Add(layout);
                layout.Controls.Add(Strong("اتصال تلقائي بحساب ويندوز الحالي",Color.White,12),0,0);
                layout.Controls.Add(Caption("أدخل عنوان مدار الأساسي على شبكة المحطة أو الإنترنت عبر HTTPS. يُقبل HTTP على هذا الكمبيوتر فقط."),0,1);
                var address = new TextBox { AccessibleName="عنوان خادم مدار", BackColor=Card, ForeColor=Color.White,
                    Text=device == null ? "" : device.Profile.Origin.GetLeftPart(UriPartial.Authority), Dock=DockStyle.Fill,
                    MaxLength=320, RightToLeft=RightToLeft.No, Margin=new Padding(6,6,6,0) };
                layout.Controls.Add(address,0,2);
                var enabled = new CheckBox { Text="تفعيل الاتصال الآن وعند تشغيل البرنامج", Dock=DockStyle.Fill, ForeColor=Color.White,
                    Checked=device == null || device.Profile.Enabled };
                layout.Controls.Add(enabled,0,3);
                var instructions = Caption("بعد الحفظ، انسخ البصمة العامة وسجّلها مرة واحدة في إعدادات مدار. يمكنك ربط نشرة أخرى بالبصمة نفسها دون إعادة ضبط البرنامج.");
                layout.Controls.Add(instructions,0,4);
                var fingerprint = new TextBox { ReadOnly=true, AccessibleName="بصمة الجهاز العامة", BackColor=Card, ForeColor=Mint,
                    Dock=DockStyle.Fill, RightToLeft=RightToLeft.No, Font=new Font("Consolas",10), Margin=new Padding(6,6,6,0) };
                layout.Controls.Add(fingerprint,0,5);
                var tools = Grid(new[] { -34,-33,-33 },new[] { -100 });
                Button copy=Action("نسخ البصمة العامة"), retry=Action("فحص الاتصال الآن"), review=Action("مراجعة الوارد");
                tools.Controls.Add(copy,0,0); tools.Controls.Add(retry,1,0); tools.Controls.Add(review,2,0);
                layout.Controls.Add(tools,0,6);
                var info = Caption(DeviceMessage);
                layout.Controls.Add(info,0,7);
                var actions = Grid(new[] { -34,-33,-33 },new[] { -100 });
                Button save=Action("حفظ الإعدادات"), forget=Action("نسيان هذا الجهاز"), close=Action("عودة");
                Accent(save,Signal);
                close.DialogResult=DialogResult.Cancel;
                dialog.CancelButton=close;
                actions.Controls.Add(save,0,0); actions.Controls.Add(forget,1,0); actions.Controls.Add(close,2,0);
                layout.Controls.Add(actions,0,8);
                System.Action refreshPanel = delegate {
                    Uri parsed;
                    bool valid = DeviceProfile.TryOrigin(address.Text.Trim(),out parsed);
                    bool same = valid && device != null && parsed == device.Profile.Origin;
                    save.Enabled = valid && (!same || enabled.Checked != device.Profile.Enabled);
                    forget.Enabled = device != null || invalidProfile;
                    string key = same ? device.Profile.Fingerprint : "";
                    if (fingerprint.Text != key) fingerprint.Text = key;
                    copy.Enabled = same;
                    retry.Enabled = same && device.Profile.Enabled && !device.Busy;
                    review.Enabled = same && CanReview;
                    info.Text = address.TextLength > 0 && !valid ? "أدخل عنوانًا بلا مسار أو معاملات مثل https://madar.example.org" :
                        valid && !same ? "احفظ العنوان لإنشاء بصمة جديدة." : DeviceMessage;
                };
                save.Click += delegate {
                    Uri parsed;
                    if (!DeviceProfile.TryOrigin(address.Text.Trim(),out parsed)) return;
                    bool changed = invalidProfile || (device != null && device.Profile.Origin != parsed);
                    if (changed && !ConfirmSetting(dialog,"تغيير عنوان مدار ينشئ مفتاحًا وبصمة جديدين. سجّل البصمة الجديدة وألغِ السابقة في مدار. متابعة؟")) return;
                    if (!changed && device != null && device.Profile.Enabled && !enabled.Checked &&
                        !ConfirmSetting(dialog,"تعطيل الاتصال مع الاحتفاظ بالبصمة؟ احفظ نسخة محلية قبل التعطيل إن كنت تحتاجها.")) return;
                    var next = device == null ? DeviceProfile.Create(parsed,enabled.Checked) : device.Profile.Configure(parsed,enabled.Checked);
                    if (SaveProfile(next,dialog)) instructions.Text = "تم الحفظ. سجّل البصمة العامة في إعدادات مدار، ثم اربط بها نشرة معتمدة.";
                    refreshPanel();
                };
                forget.Click += delegate {
                    if (!ConfirmSetting(dialog,"حذف مفتاح الجهاز من حساب ويندوز؟ سيتطلب الاتصال بصمة جديدة. ألغِ التسجيل السابق من إعدادات مدار أيضًا.")) return;
                    if (SaveProfile(null,dialog)) { address.Clear(); enabled.Checked=true; instructions.Text="حُذف المفتاح المحلي. لم تُحذف ملفات النشرات."; }
                    refreshPanel();
                };
                copy.Click += delegate {
                    try { Clipboard.SetText(fingerprint.Text); instructions.Text="نُسخت البصمة العامة فقط. ألصقها في إعدادات مدار."; }
                    catch { fingerprint.SelectAll(); fingerprint.Focus(); instructions.Text="انسخ البصمة المحدّدة يدويًا."; }
                };
                retry.Click += delegate { PollDevice(); refreshPanel(); };
                review.Click += delegate { dialog.DialogResult=DialogResult.Retry; };
                address.TextChanged += delegate { refreshPanel(); };
                enabled.CheckedChanged += delegate { refreshPanel(); };
                update.Tick += delegate { refreshPanel(); };
                refreshPanel();
                update.Start();
                if (dialog.ShowDialog(this)==DialogResult.Retry) ReviewIncoming();
            }
        }
    }
}
