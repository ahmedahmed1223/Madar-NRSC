using System;
using System.Drawing;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private readonly Button outputs = Action("المخارج والفحص"), playlist = Action("قائمتي");
        private readonly Label outputIndicator = Caption("المخارج الاختيارية متوقفة");
        private FrameOutput feed;
        private ClassicLink deviceLink;
        private bool ready, physical, blocked, scanningDevices;
        private readonly System.Diagnostics.Stopwatch armed = new System.Diagnostics.Stopwatch();
        private bool CanArm { get { return !OgrafRunning && !AutomaticPreview && entries.Count > 0 && Allowed && !ConnectionOffline && (session == null || session.Following); } }
        private readonly Timer outputHealth = new Timer { Interval = 400 };
        private void MonitorOutput()
        {
            if (feed == null) return;
            if (physical && !Active && (!CanArm || armed.ElapsedMilliseconds >= 60000))
            {
                CloseOutput();
                RefreshControls();
                status.Text = "فُصل المخرج الفعلي لانتهاء مهلة البدء أو تعذّر تأكيد النشرة.";
                return;
            }
            if (feed.Failed)
            {
                Audit("output_failure");
                CloseOutput();
                RefreshControls();
                status.Text = channels.ContainsKey(-1) && channels[-1].Ready ? "فشل الخرج الأساسي · يستمر الاحتياطي المحلي." :
                    "فشل الخرج الإضافي · تحقق من الجهاز والمكتبات. لم يُشغّل بديل تلقائيًا.";
                return;
            }
            if (ready != feed.Ready)
            {
                ready = feed.Ready;
                RefreshControls();
            }
            outputIndicator.Text = feed.Name + " · " + feed.Sent;
        }

        private void PushScene()
        {
            PushChannels();
            if (feed == null) return;
            if (deviceLink != null)
            {
                deviceLink.Publish(feed,Active ? running.ToArray() : new Run[0],clock.ElapsedMilliseconds);
                return;
            }
            if (!Active) { feed.Publish(null,0); return; }
            Run[] runs = running.ToArray();
            feed.Publish(delegate(Graphics g, Rectangle bounds, long ms) {
                foreach (var run in runs) run.Draw(g, bounds, ms);
            },clock.ElapsedMilliseconds);
        }

        private void CloseOutput()
        {
            ndiReturn.Dispose();
            outputHealth.Stop();
            if (feed != null) feed.Dispose();
            // The native worker can return promptly yet fail to disable the device.
            // Keep the interlock until restart if a physical release is uncertain.
            if (feed != null && (feed.TimedOut || (physical && feed.Failed))) blocked = true;
            bool failed = feed != null && feed.Failed;
            feed = null;
            deviceLink = null;
            physical = ready = false;
            armed.Reset();
            mode.Text = blocked ? "افحص الجهاز" : "●  معاينة محلية";
            mode.ForeColor = blocked ? Red : Mint;
            outputIndicator.Text = blocked ? "افحص المخرج قبل إعادة تشغيل البرنامج" :
                failed ? "تعذّر تشغيل المخرج المحلي" : "المخارج الاختيارية متوقفة";
            outputIndicator.ForeColor = blocked || failed ? Red : Pale;
        }

        private void StartOutput(Func<System.Threading.CancellationToken,IFrameSink> factory, bool device, ClassicLink link=null)
        {
            if (blocked || feed != null || Active || (device && !CanArm)) return;
            screens.SelectedIndex = 0;
            deviceLink = link;
            feed = link == null ? new FrameOutput(factory) : new FrameOutput(link.Relay);
            Audit(device?"external_requested":"browser_requested");
            physical = device;
            if (device) armed.Restart();
            mode.Text = device ? "●  مخرج فعلي" : "●  متصفح";
            mode.ForeColor = device ? Red : Mint;
            ready = false;
            outputIndicator.ForeColor = device ? Red : Mint;
            outputHealth.Start();
            RefreshControls();
        }

        private string Report()
        {
            string runtime = NdiOutput.Installed ? "مكتبة NDI 6 موجودة" : "مكتبة NDI 6 غير متوفرة";
            string driver = SdiOutput.Installed ? "ملف DeckLink موجود" : "لم يُعثر على DeckLink";
            return runtime + "   ·   " + driver + "   ·   شاشات ويندوز " + displays.Length +
                "\n" + (feed == null ? outputIndicator.Text : feed.Name + "   ·   إطارات " + feed.Sent + "   ·   متأخرة " + feed.Late) +
                "\n" + (session == null ? "لا توجد متابعة للنشرة" : session.Message);
        }

        private void OutputPanel()
        {
            using (var dialog = new OperatorDialog(this) { Text = "مدار · المخارج والفحص", StartPosition = FormStartPosition.CenterParent,
                FormBorderStyle = FormBorderStyle.FixedDialog, Font = Font, RightToLeft = RightToLeft.Yes,
                BackColor = Ink, RightToLeftLayout = true, MinimizeBox = false, MaximizeBox = false, ClientSize = new Size(740,544) })
            using (var update = new Timer { Interval = 400 })
            {
                var layout = Grid(new[] { -100 }, new[] { 44, 88, 48, 44, 56, 50, 48, 62, 52 });
                layout.Padding = new Padding(15);
                dialog.Controls.Add(layout);
                layout.Controls.Add(Strong("مخرَج أساسي واحد وقنوات محلية  ·  1920 × 1080  ·  دون صوت",Color.White,12),0,0);
                var report = Caption(Report());
                layout.Controls.Add(report,0,1);
                var web = Action("بدء خرج متصفح محلي شفاف");
                Accent(web,Signal);
                var local=Grid(new[]{-53,-47},new[]{-100});
                var extra=Action("قنوات وتسجيل وسجل");
                local.Controls.Add(web,0,0); local.Controls.Add(extra,1,0);
                extra.Click+=delegate { SidePanel(); };
                layout.Controls.Add(local,0,2);
                var address = new TextBox { ReadOnly=true, Dock=DockStyle.Fill, RightToLeft=RightToLeft.No, BackColor=Card, ForeColor=Mint,
                    AccessibleName="عنوان المتصفح المحلي", Margin=new Padding(5,8,5,0) };
                var copy = Action("نسخ الرابط");
                var link = Grid(new[] { -100,130 },new[] { -100 });
                link.Controls.Add(address,0,0); link.Controls.Add(copy,1,0);
                layout.Controls.Add(link,0,3);
                var ndi = Action("إرسال NDI على الشبكة  ·  Madar Graphics  ·  BGRA + Alpha 1080p25");
                layout.Controls.Add(ndi,0,4);
                var scan = Action("فحص أجهزة SDI");
                var cards = new ComboBox { Dock=DockStyle.Fill, AccessibleName="اختيار جهاز SDI", DropDownStyle=ComboBoxStyle.DropDownList,
                    Margin=new Padding(5,12,5,0), BackColor=Card, ForeColor=Color.White, RightToLeft=RightToLeft.No };
                var devices = Grid(new[] { 170,-100 },new[] { -100 });
                devices.Controls.Add(scan,0,0); devices.Controls.Add(cards,1,0);
                layout.Controls.Add(devices,0,5);
                var sdi = Action("إرسال DeckLink SDI  ·  صورة كاملة على الأسود 1080p25");
                var key = new CheckBox { Text="فصل Fill/Key خارجي", ForeColor=Color.White, Dock=DockStyle.Fill };
                var delivery = Grid(new[] { 182,-100 },new[] { -100 });
                delivery.Controls.Add(key,0,0); delivery.Controls.Add(sdi,1,0);
                key.CheckedChanged += delegate {
                    cards.Items.Clear();
                    sdi.Text = key.Checked ? "إرسال DeckLink SDI · Fill/Key · 1080p25" : "إرسال DeckLink SDI · صورة كاملة على الأسود 1080p25";
                };
                layout.Controls.Add(delivery,0,6);
                var hint = Caption("وجود ملفات التشغيل لا يؤكد جاهزية الأجهزة. ابدأ بخرج المتصفح. اختر جهازًا معزولًا للاختبار قبل أي خرج خارجي.");
                layout.Controls.Add(hint,0,7);
                var actions = Grid(new[] { -50,-50 },new[] { -100 });
                Button off = Action("فصل المخرج"), close = Action("العودة إلى الكنترول");
                Accent(off,Rgb(0xb23551));
                close.DialogResult=DialogResult.Cancel;
                dialog.CancelButton=close;
                actions.Controls.Add(off,0,0); actions.Controls.Add(close,1,0);
                layout.Controls.Add(actions,0,8);

                System.Action refreshPanel = delegate {
                    report.Text = Report();
                    string url = feed == null ? "" : feed.Address ?? "";
                    if (address.Text != url) address.Text = url;
                    copy.Enabled = url.Length > 0;
                    bool idle = !blocked && feed == null && !Active;
                    web.Enabled = idle;
                    ndi.Enabled = idle && NdiOutput.Installed && CanArm;
                    scan.Enabled = idle && !scanningDevices && SdiOutput.Installed;
                    key.Enabled = cards.Enabled = scan.Enabled;
                    sdi.Enabled = scan.Enabled && cards.SelectedIndex >= 0 && CanArm;
                    off.Enabled = feed != null;
                };
                copy.Click += delegate {
                    try { Clipboard.SetText(address.Text); hint.Text = "نُسخ الرابط. استخدمه في مصدر متصفح على هذا الجهاز فقط."; }
                    catch (Exception) { address.SelectAll(); address.Focus(); hint.Text = "انسخ الرابط المحدد يدويًا."; }
                };
                web.Click += delegate {
                    StartOutput(token => new BrowserOutput(),false);
                    hint.Text = "أضف الرابط كمصدر متصفّح على الجهاز نفسه بأبعاد 1920 × 1080. ينتهي الرابط عند فصل المخرج.";
                    refreshPanel();
                };
                scan.Click += async delegate {
                    if (scanningDevices || !scan.Enabled) return;
                    scanningDevices=true;
                    bool keyed=key.Checked;
                    cards.Items.Clear();
                    hint.Text="جارٍ فحص أجهزة DeckLink دون تفعيل الخرج…";
                    refreshPanel();
                    try
                    {
                        var available=await System.Threading.Tasks.Task.Run(()=>SdiOutput.Available(keyed));
                        if (dialog.IsDisposed || !dialog.Visible || key.Checked!=keyed || feed!=null) return;
                        cards.Items.AddRange(available);
                        hint.Text = cards.Items.Count == 0 ? "لم يُعثر على مخرج SDI خالٍ يدعم النمط المطلوب." : "اختر الجهاز بالاسم والمعرّف. لم يبدأ إرسال أي صورة.";
                    }
                    catch (Exception) {
                        if (!dialog.IsDisposed && dialog.Visible && feed==null)
                            hint.Text = "فشل فحص الأجهزة. تحقّق من إصدار Desktop Video وإعدادات البطاقة.";
                    }
                    finally
                    {
                        scanningDevices=false;
                        if (!dialog.IsDisposed && dialog.Visible) refreshPanel();
                    }
                };
                ndi.Click += delegate {
                    if (ConfirmOutput(dialog,"سيصبح مصدر Madar Graphics متاحًا عبر شبكة NDI فورًا.")) StartOutput(null,true,new ClassicLink("",false));
                    refreshPanel();
                };
                sdi.Click += delegate {
                    string target = cards.SelectedItem as string;
                    bool keyed=key.Checked;
                    string warning = keyed ? "سيُفعّل مخرجا DeckLink للصورة وقناع الشفافية فورًا. تأكّد من عزل المنفذين." :
                        "سيبدأ إخراج صورة سوداء كاملة على منفذ DeckLink المحدّد فورًا.";
                    if (target != null && ConfirmOutput(dialog,warning+"\n"+target))
                        StartOutput(null,true,new ClassicLink(target,keyed));
                    refreshPanel();
                };
                off.Click += delegate { CloseOutput(); RefreshControls(); refreshPanel(); };
                update.Tick += delegate { refreshPanel(); };
                refreshPanel();
                update.Start();
                dialog.ShowDialog(this);
            }
        }

        private static bool ConfirmOutput(Form owner,string effect)
        {
            return MessageBox.Show(owner,effect + "\nهذا تأكيد محلي. لا يتحقّق البرنامج من صلاحية البث في مدار.\nهل تأكدت من عزل المخرج عن البث ومن صلاحية الإرسال؟","تفعيل مخرج فعلي",
                MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2,
                MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign) == DialogResult.Yes;
        }
    }
}
