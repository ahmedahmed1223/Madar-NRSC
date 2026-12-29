using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Timer = System.Windows.Forms.Timer;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private Process ografStudio;
        private bool OgrafRunning { get { return ografStudio!=null; } }
        private bool CanOpenOgraf
        {
            get { return !OgrafRunning && !Active && !blocked && output==null && feed==null && recording==null && channels.Count==0; }
        }

        private static string StudioFile()
        {
            try
            {
                string folder=LocalLibrary.Folder(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"OGraf"),false);
                var file=new FileInfo(Path.Combine(folder,"MadarStudio.exe"));
                if (file.Exists && (file.Attributes & FileAttributes.ReparsePoint)==0) return file.FullName;
            }
            catch (Exception) {}
            return null;
        }

        private void AddOgrafLauncher(TableLayoutPanel row)
        {
            if (StudioFile()==null) return;
            var launch=Action(Ui.T("استوديو OGraf"));
            Accent(launch,Signal);
            row.ColumnCount++;
            row.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute,140));
            row.Controls.Add(launch,row.ColumnCount-1,0);
            launch.Click+=delegate {
                if (!CanOpenOgraf) { status.Text=Ui.T("أوقف العرض وافصل المخارج والتسجيل قبل فتح الاستوديو."); return; }
                try
                {
                    string file=StudioFile();
                    if (file==null) throw new FileNotFoundException();
                    ografStudio=Process.Start(new ProcessStartInfo(file) {
                        UseShellExecute=false, WorkingDirectory=Path.GetDirectoryName(file)
                    });
                    if (ografStudio==null) throw new InvalidOperationException();
                    launch.Enabled=false;
                    status.Text=Ui.T("استوديو OGraf مفتوح. أغلقه قبل تفعيل مخرج فعلي من الكنترول.");
                }
                catch (Exception) { status.Text=Ui.T("تعذّر فتح الاستوديو. تحقّق من مجلد OGraf في النسخة المحمولة."); }
            };
            wallTime.Tick+=delegate {
                if (OgrafRunning && ografStudio.HasExited)
                {
                    ografStudio.Dispose();
                    ografStudio=null;
                    status.Text=Ui.T("أُغلق استوديو OGraf.");
                }
                launch.Enabled=CanOpenOgraf;
                fromMadar.Enabled=devicePath!=null && !ExitRisk && !OgrafRunning;
            };
            Disposed+=delegate { if (OgrafRunning) ografStudio.Dispose(); };
        }

        [DllImport("kernel32.dll")] private static extern IntPtr GetStdHandle(int handle);
        [DllImport("kernel32.dll")] private static extern uint GetFileType(IntPtr handle);
        internal static int RunOgrafOutput()
        {
            // STD_INPUT_HANDLE must be a pipe inherited from the local runtime.
            // Never open a file, network endpoint or device named by the caller.
            if (Environment.OSVersion.Platform!=PlatformID.Win32NT || GetFileType(GetStdHandle(-10))!=3) return 2;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var window=new OgrafWindow())
            {
                Application.Run(window);
                return window.ExitCode;
            }
        }

        private sealed class OgrafWindow : Form
        {
            private readonly OgrafFrames frames=new OgrafFrames();
            private readonly Timer update=new Timer { Interval=40 };
            private readonly Surface monitor=new Surface();
            private readonly ReturnSession ndiReturn=new ReturnSession();
            private readonly Button watch=Action(Ui.T("عودة NDI"));
            private readonly Label signal=Strong(Ui.T("بانتظار الصورة"),Mint,12);
            private readonly Label detail=Caption(Ui.T("لم يُفعَّل أي مخرج. اختر جهازًا معزولًا ثم أكّد الإرسال."));
            private readonly Button scan=Action(Ui.T("فحص أجهزة SDI")), send=Action(Ui.T("تفعيل المخرج")), stop=Action(Ui.T("مسح وفصل  Esc"));
            private readonly ComboBox route=Choices(Ui.T("نوع المخرج")), card=Choices(Ui.T("جهاز DeckLink"));
            private volatile bool readFailed;
            internal int ExitCode { get { return frames.Blocked ? 4 : readFailed ? 3 : 0; } }

            private static ComboBox Choices(string name)
            {
                return new ComboBox { AccessibleName=name, DropDownStyle=ComboBoxStyle.DropDownList, Dock=DockStyle.Fill,
                    Margin=new Padding(4,12,4,0), BackColor=Card, ForeColor=Color.White, FlatStyle=FlatStyle.Flat };
            }

            internal OgrafWindow()
            {
                Text=Ui.T("مدار | معاينة ومخارج OGraf");
                Icon=ApplicationIcon;
                StartPosition=FormStartPosition.CenterScreen;
                Font=new Font("Segoe UI",10);
                AutoScaleMode=AutoScaleMode.Dpi;
                AutoScaleDimensions=new SizeF(96,96);
                BackColor=Ink;
                ForeColor=Color.White;
                RightToLeft=Ui.Direction;
                Padding=new Padding(14,0,14,8);
                MinimumSize=new Size(820,530);
                Size=new Size(1000,720);
                var layout=Grid(new[]{-100},new[]{48,-100,52,50,48});
                Controls.Add(layout);
                var title=Grid(new[]{-100,216,136},new[]{-100});
                title.Controls.Add(signal,0,0);
                title.Controls.Add(watch,2,0);
                watch.Click+=delegate { ndiReturn.Toggle(frames.CurrentOutput); };
                title.Controls.Add(Caption("OGraf   ·   1920 × 1080   ·   25 fps"),1,0);
                layout.Controls.Add(title,0,0);
                monitor.Paint+=DrawPreview;
                layout.Controls.Add(monitor,0,1);
                var options=Grid(new[]{265,155,-100},new[]{-100});
                route.Items.AddRange(new string[]{Ui.T("معاينة محلية"),Ui.T("NDI · صورة وشفافية"),Ui.T("DeckLink SDI · خلفية سوداء"),"DeckLink SDI · Fill/Key"});
                route.SelectedIndex=0;
                card.RightToLeft=RightToLeft.No;
                options.Controls.Add(route,0,0);
                options.Controls.Add(scan,1,0);
                options.Controls.Add(card,2,0);
                layout.Controls.Add(options,0,2);
                layout.Controls.Add(detail,0,3);
                var actions=Grid(new[]{-50,-50},new[]{-100});
                Accent(send,Signal);
                Accent(stop,Rgb(0xb23551));
                actions.Controls.Add(send,0,0);
                actions.Controls.Add(stop,1,0);
                layout.Controls.Add(actions,0,4);
                route.SelectedIndexChanged+=delegate {
                    card.Items.Clear();
                    detail.Text=route.SelectedIndex==1 && !NdiOutput.Installed ? Ui.T("لم يُعثر على مكتبة NDI 6 بإصدار 64 بت.") :
                        route.SelectedIndex>=2 ? (SdiOutput.Installed ? Ui.T("افحص الأجهزة واختر المنفذ بالاسم والمعرّف.") : Ui.T("لم يُعثر على برنامج تشغيل DeckLink.")) :
                        Ui.T("لم يُفعَّل أي مخرج. يلزم تأكيد يدوي قبل الإرسال.");
                    UpdateState();
                };
                scan.Click+=delegate {
                    card.Items.Clear();
                    try
                    {
                        card.Items.AddRange(SdiOutput.Available(route.SelectedIndex==3));
                        detail.Text=card.Items.Count>0 ? Ui.T("اختر المخرج بالاسم والمعرّف. لم يبدأ الإرسال.") : Ui.T("لا يوجد مخرج متاح يدعم النمط المطلوب.");
                    }
                    catch (Exception) { detail.Text=Ui.T("تعذر فحص المخارج. راجع برنامج تشغيل DeckLink."); }
                };
                send.Click+=delegate { ConfirmAndArm(); };
                stop.Click+=delegate { Disconnect(); };
                update.Tick+=delegate {
                    if (frames.Ended) { Close(); return; }
                    UpdateState();
                    if(WindowState!=FormWindowState.Minimized)monitor.Invalidate();
                };
                UpdateState();
            }

            protected override void OnShown(EventArgs e)
            {
                base.OnShown(e);
                update.Start();
                new Thread(ReadInput) { IsBackground=true, Name="Madar OGraf BGRA" }.Start();
                if (GetFileType(GetStdHandle(-11))==3)
                    new Thread(ReportRoute) { IsBackground=true, Name="Madar OGraf status" }.Start();
            }

            // Read-only telemetry on a separate pipe. A stalled reader cannot
            // block the frame pump, emergency stop, or device watchdog.
            private void ReportRoute()
            {
                try
                {
                    using (var writer=new StreamWriter(Console.OpenStandardOutput(),System.Text.Encoding.ASCII))
                    {
                        writer.AutoFlush=true;
                        while (!frames.Ended)
                        {
                            string state=frames.Route;
                            writer.WriteLine((DateTime.UtcNow.Ticks-621355968000000000L)/10000L+" "+state);
                            Thread.Sleep(200);
                        }
                    }
                }
                catch (IOException) { /* The controller treats missing telemetry as unverified. */ }
            }

            private void ReadInput()
            {
                try
                {
                    using (var input=Console.OpenStandardInput()) while (frames.ReadOne(input)) {}
                }
                catch (Exception) { readFailed=true; }
                finally { frames.EndInput(); }
            }

            private void DrawPreview(object sender,PaintEventArgs e)
            {
                int w=Math.Min(monitor.Width,monitor.Height*16/9), h=w*9/16;
                if (h<1) return;
                var box=new Rectangle((monitor.Width-w)/2,(monitor.Height-h)/2,w,h);
                using (var checks=new HatchBrush(HatchStyle.LargeCheckerBoard,Border,Card))
                    e.Graphics.FillRectangle(checks,box);
                frames.Preview(e.Graphics,box);
            }

            private void UpdateState()
            {
                var current=frames.CurrentOutput;
                ndiReturn.Refresh(current);
                watch.Enabled=ndiReturn.Available(current);
                watch.Text=ndiReturn.Running?Ui.T("إغلاق العودة"):Ui.T("عودة NDI");
                bool active=frames.Armed, idle=!active && !frames.Blocked;
                bool live=frames.Ticket!=0;
                route.Enabled=idle;
                scan.Enabled=card.Enabled=idle && route.SelectedIndex>=2 && SdiOutput.Installed;
                bool clear=frames.ArmTicket!=0;
                send.Enabled=clear && idle && (route.SelectedIndex==1 ? NdiOutput.Installed : card.Enabled && card.SelectedIndex>=0);
                stop.Enabled=active;
                signal.Text=frames.Blocked ? Ui.T("تعذّر تأكيد فصل الجهاز · افحص المخرج قبل إعادة التشغيل") :
                    active ? (frames.Route.StartsWith("live:") ? "LIVE · " : Ui.T("بانتظار الجهاز · "))+frames.Description :
                    !live ? Ui.T("بانتظار إطارات كاملة · المخارج متوقفة") :
                    !clear ? Ui.T("محاكاة الهواء · أوقف الطبقات المعروضة قبل تفعيل الإرسال") :
                    frames.Lost ? Ui.T("عادت الصورة · أعد تأكيد المخرج يدويًا") : Ui.T("معاينة محلية · المخارج متوقفة");
                signal.ForeColor=active || frames.Blocked ? Red : Mint;
                if (frames.Blocked) detail.Text=Ui.T("توقّف المخرج أو تعذّر فتحه. لم يُفعّل مخرج بديل.");
                else if (active) detail.Text=Ui.T("المخرج مفعّل. اضغط Esc لمسح الصورة وفصل الجهاز فورًا.");
                else if (frames.Lost) detail.Text=Ui.T("انقطعت الإطارات لأكثر من ثانية. فُصل المخرج ولن يعود الإرسال تلقائيًا.");
            }

            private void ConfirmAndArm()
            {
                int permit=frames.ArmTicket, selected=route.SelectedIndex;
                string target=card.SelectedItem as string;
                if (!send.Enabled || permit==0 || selected<1 || (selected>=2 && target==null)) return;
                string effect=selected==1 ? Ui.T("ستظهر الصورة والشفافية على شبكة NDI باسم Madar Graphics.") :
                    (selected==3 ? Ui.T("سيبدأ البث على منفذي الصورة والشفافية Fill/Key.") : Ui.T("سيبدأ خرج SDI بصورة كاملة على خلفية سوداء."))+"\n"+target;
                if (!ConfirmOutput(this,effect) || IsDisposed || Disposing) return;
                if (!frames.Arm(permit,token=>new PhysicalOutput(()=>selected==1 ?
                    (IFrameSink)new NdiOutput(token) : new SdiOutput(target,token,selected==3))))
                    detail.Text=Ui.T("تغيّرت حالة الإشارة. راجع المعاينة وأعد التأكيد.");
                UpdateState();
            }

            private void Disconnect()
            {
                frames.Stop();
                detail.Text=Ui.T("المخارج متوقفة. يتطلب الإرسال تأكيدًا جديدًا.");
                UpdateState();
            }

            protected override bool ProcessCmdKey(ref Message msg,Keys keyData)
            {
                if (keyData==Keys.Escape) { Disconnect(); return true; }
                return base.ProcessCmdKey(ref msg,keyData);
            }

            protected override void OnFormClosing(FormClosingEventArgs e)
            {
                base.OnFormClosing(e);
                if(!e.Cancel && e.CloseReason==CloseReason.UserClosing && frames.Armed && !frames.Ended)
                    e.Cancel=MessageBox.Show(this,Ui.T("سيؤدي الإغلاق إلى فصل المخرج الفعلي. هل تريد الفصل؟"),
                        Ui.T("تأكيد فصل الجهاز"),MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes;
            }
            protected override void Dispose(bool disposing)
            {
                if (disposing) { update.Dispose(); ndiReturn.Dispose(); frames.Dispose(); }
                base.Dispose(disposing);
            }
        }
    }
}
