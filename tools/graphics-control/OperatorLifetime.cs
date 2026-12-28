using System;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;

namespace MadarGraphics
{
    // An ordinary second launch can only raise the existing window. No paths,
    // scene data or playout commands cross this activation boundary.
    internal sealed class OperatorInstance : IDisposable
    {
        private readonly EventWaitHandle reveal;
        internal readonly bool First;
        private OperatorInstance(string id)
        {
            bool created;
            reveal=new EventWaitHandle(false,EventResetMode.AutoReset,id,out created);
            First=created;
        }
        internal static OperatorInstance Open() { return new OperatorInstance(@"Local\MadarGraphics.Operator.Show.v1"); }
        internal static OperatorInstance Test(string id) { return new OperatorInstance(@"Local\MadarGraphics.Test."+id); }
        internal void Reveal() { reveal.Set(); }
        internal bool Requested() { return reveal.WaitOne(0); }
        public void Dispose() { reveal.Dispose(); }
    }

    public sealed partial class ControlWindow
    {
        // Shared for the lifetime of this UI process. The .exe carries all sizes.
        private static readonly Icon ApplicationIcon=Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;
        private NotifyIcon trayIcon;
        private ContextMenuStrip trayMenu;
        private ToolStripMenuItem trayStatus;
        private Form detached;
        private bool exitRequested, trayHint, wasMaximized;
        private OperatorInstance activation;
        private bool DisplayMonitors { get { return Visible && WindowState!=FormWindowState.Minimized; } }
        private bool ExitRisk { get { return Active || physical || blocked || recording!=null || feed!=null || channels.Count>0; } }

        internal void EnableOperatorTray(OperatorInstance instance)
        {
            activation=instance;
            trayMenu=new ContextMenuStrip { RightToLeft=RightToLeft.Yes };
            trayStatus=new ToolStripMenuItem("مدار جرافيك") { Enabled=false };
            trayMenu.Items.Add(trayStatus);
            trayMenu.Items.Add("إظهار الكنترول",null,delegate { RevealOperator(); });
            trayMenu.Items.Add("مراقبة خرج المحرك",null,delegate { if (Enabled) ToggleDetached(); });
            trayMenu.Items.Add("الإعدادات",null,delegate { if (Enabled) { RevealOperator(); operatorSettings.PerformClick(); } });
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add("إنهاء الكنترول…",null,delegate { RequestExit(); });
            trayMenu.Opening+=delegate {
                UpdateTray();
                for (int i=2;i<trayMenu.Items.Count;++i) trayMenu.Items[i].Enabled=Enabled;
                trayMenu.Items[2].Text=detached==null ? "مراقبة خرج المحرك" : "إغلاق شاشة المراقبة";
            };
            trayIcon=new NotifyIcon { Icon=Icon, ContextMenuStrip=trayMenu };
            trayIcon.MouseClick+=delegate(object sender,MouseEventArgs e) { if(e.Button==MouseButtons.Left) RevealOperator(); };
            trayIcon.Visible=true;
            wallTime.Tick+=delegate {
                if (activation!=null && activation.Requested()) RevealOperator();
                UpdateTray();
            };
            UpdateTray();
        }

        private void UpdateTray()
        {
            if (trayIcon==null) return;
            bool problem=blocked || auxiliaryError || (feed!=null && feed.Failed);
            string title=problem?"افحص المخرج":physical?(feed!=null && feed.Ready?"مخرج فعلي مفعّل":"تجهيز المخرج"):
                OgrafRunning?"استوديو OGraf مفتوح":Active?"القائمة قيد التشغيل":feed!=null?"مخرج محلي": "جاهز للمعاينة";
            if(recording!=null) title+=" · تسجيل";
            if(ConnectionOffline) title+=" · دون اتصال";
            string caption="مدار | "+title;
            if(caption.Length>63) caption=caption.Substring(0,63);
            if(trayIcon.Text==caption) return;
            trayIcon.Text=trayStatus.Text=caption;
            trayIcon.Icon=problem ? SystemIcons.Warning : Icon;
        }

        internal void RevealOperator()
        {
            if (IsDisposed || Disposing) return;
            if (!Visible) { Show(); WindowState=wasMaximized?FormWindowState.Maximized:FormWindowState.Normal; }
            if (WindowState==FormWindowState.Minimized) WindowState=FormWindowState.Normal;
            Activate();
            if(!Enabled && Form.ActiveForm!=null) Form.ActiveForm.Activate();
            program.Invalidate();
            preview.Invalidate();
        }
        private void HideOperator()
        {
            if (trayIcon==null || !trayIcon.Visible) return;
            wasMaximized=WindowState==FormWindowState.Maximized;
            UpdateTray();
            Hide();
            if (!trayHint) {
                trayHint=true;
                trayIcon.ShowBalloonTip(3500,"مدار يعمل في الخلفية","انقر أيقونة مدار بجوار الساعة للعودة. لم تتغيّر حالة المخارج.",ToolTipIcon.Info);
            }
        }
        private void RequestExit()
        {
            if(!Enabled) { RevealOperator(); return; }
            exitRequested=true;
            Close();
            exitRequested=false;
        }
        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            base.OnFormClosing(e);
            if(e.Cancel || trayIcon==null || e.CloseReason!=CloseReason.UserClosing) return;
            bool hide=!exitRequested && options.Close==0;
            if (!exitRequested && options.Close==1) {
                var choice=MessageBox.Show(this,"هل تريد إخفاء النافذة بجوار الساعة؟\nنعم للإخفاء · لا لإنهاء البرنامج · إلغاء للعودة.",
                    "إغلاق الكنترول",MessageBoxButtons.YesNoCancel,MessageBoxIcon.Question,MessageBoxDefaultButton.Button1);
                if(choice==DialogResult.Cancel) { e.Cancel=true; return; }
                hide=choice==DialogResult.Yes;
            }
            if(hide) { e.Cancel=true; HideOperator(); return; }
            bool edits=pendingText.Count!=0 || invalidField || sheets.Count!=0 ||
                openTabs.Exists(t=>t!=currentTab && (t.Drafts.Count!=0 || t.Sheets.Count!=0));
            if (ExitRisk || edits) {
                RevealOperator();
                string effect=(ExitRisk?"سيتوقّف العرض والمخارج والتسجيل التابعة لهذه النافذة. ":"")+
                    (edits?"ستُفقد تعديلات المعاينة المؤقتة في القوائم المفتوحة. ":"");
                if(MessageBox.Show(this,effect+"هل تريد إنهاء الكنترول؟",
                    "تأكيد إنهاء الكنترول",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)
                    e.Cancel=true;
            }
        }
        private void ToggleDetached()
        {
            if(detached!=null) { detached.Close(); return; }
            var monitor=new Surface();
            var window=new Form { Text="مدار · خرج المحرك قبل الإرسال", Icon=ApplicationIcon, BackColor=Color.Black, MinimumSize=new Size(340,220),
                ClientSize=new Size(640,360),StartPosition=FormStartPosition.CenterScreen };
            monitor.Paint+=delegate(object sender, PaintEventArgs e) {
                PaintMonitor(e.Graphics,monitor.ClientRectangle,true,monitor);
            };
            window.Controls.Add(monitor);
            window.FormClosed+=delegate { detached=null; };
            window.KeyPreview=true;
            window.KeyDown+=delegate(object sender,KeyEventArgs e) {
                if(e.KeyCode==Keys.Escape) { window.Close(); e.Handled=true; }
                else if(e.KeyCode==Keys.F11) {
                    bool full=window.FormBorderStyle!=FormBorderStyle.None;
                    window.WindowState=FormWindowState.Normal;
                    window.FormBorderStyle=full?FormBorderStyle.None:FormBorderStyle.Sizable;
                    if(full) window.WindowState=FormWindowState.Maximized;
                }
            };
            detached=window;
            window.Show();
        }
        private void RefreshDetached()
        {
            if(detached!=null && !detached.IsDisposed && detached.WindowState!=FormWindowState.Minimized)
                detached.Invalidate(true);
        }
        private void ReleaseOperator()
        {
            shortcuts.Dispose();
            if(headlineFont!=null) { headlineFont.Dispose(); headlineFont=null; }
            if(detached!=null) { detached.Dispose(); detached=null; }
            if(trayIcon!=null) { trayIcon.Visible=false; trayIcon.Dispose(); trayIcon=null; }
            if(trayMenu!=null) { trayMenu.Dispose(); trayMenu=null; }
            activation=null;
        }
    }
}
