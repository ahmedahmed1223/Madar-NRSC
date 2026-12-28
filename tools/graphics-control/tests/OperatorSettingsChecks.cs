using System;
using System.IO;
using System.Windows.Forms;
using System.Drawing;

namespace MadarGraphics
{
    internal static class OperatorSettingsChecks
    {
        internal static void Run(string sample)
        {
            string dir=Path.Combine(Path.GetTempPath(),"Madar-103-"+Guid.NewGuid().ToString("N"));
            string profile=Path.Combine(dir,"device.dpapi"), prefs=Path.Combine(dir,"operator-v1.txt");
            try {
                var opt=OperatorPreferences.Read(profile);
                SafetyChecks.Assert(opt.Valid()&&opt.Close==0&&!opt.ConfirmSingle,"Expected close to tray and direct single actions.");
                opt.Close=2; opt.ConfirmSingle=true; opt.Save(profile);
                var savedOpt=OperatorPreferences.Read(profile);
                SafetyChecks.Assert(savedOpt.Close==2 && savedOpt.ConfirmSingle,"Playback or exit choice was not persisted.");
                foreach(string old in new[]{"1,0,0,0,4,5,6,7,0","1,0,0,0,4,5,6,7,0,2"}) {
                    File.WriteAllText(prefs,old);
                    var prior=OperatorPreferences.Read(profile);
                    SafetyChecks.Assert(prior.Close==1 && !prior.ConfirmSingle && prior.Headline==(old.EndsWith(",2")?2:0),
                        "Old preferences lost during upgrade.");
                }
                opt.KeysForAction[0]=5;
                SafetyChecks.Assert(!opt.Valid(),"Accepted duplicate function keys.");
                foreach(string bad in new[]{"x", "1,0,0,0,4,4,5,0,0","1,0,0,0,4,5,0,7,77","1,0,0,0,4,5,6,7,0,1,2",new string('0',150)}) {
                    File.WriteAllText(prefs,bad);
                    SafetyChecks.Assert(OperatorPreferences.Read(profile).Close==0,"Malformed operator profile did not fall back.");
                }
                using(var w=new ControlWindow(profile) {Opacity=0, ShowInTaskbar=false}) {
                    w.Show();
                    w.ExerciseOperatorSettings(Show.Read(sample));
                }
                var saved=OperatorPreferences.Read(profile);
                SafetyChecks.Assert(saved.KeysForAction[0]==9 && saved.Speed==1 && saved.Close==0 && saved.ConfirmSingle,"Changes lost after reopen.");
                SafetyChecks.Assert(!File.Exists(profile),"Operator settings touched device account.");
                Console.WriteLine("PASS operator close-to-tray, single-instance restore, save/cancel preferences, shortcuts, hidden playback and exit.");
            } finally {
                if(File.Exists(prefs)) File.Delete(prefs);
                if(Directory.Exists(dir)) Directory.Delete(dir);
            }
        }
    }
    public sealed partial class ControlWindow
    {
        internal void ExerciseOperatorSettings(Show sample)
        {
            ExerciseDialog(()=>operatorSettings.PerformClick(),d=>{
                ((ComboBox)FindControl(d,c=>c.AccessibleName=="إغلاق النافذة")).SelectedIndex=2;
                ((CheckBox)FindControl(d,c=>c.AccessibleName=="تأكيد الدخول وتطبيق النص")).Checked=true;
                ((Button)FindControl(d,c=>c.Text=="إلغاء")).PerformClick();
            });
            SafetyChecks.Assert(options.Close==0 && !options.ConfirmSingle,"Cancelled choice applied.");
            ExerciseDialog(()=>operatorSettings.PerformClick(),d=>{
                var menu=(ListBox)FindControl(d,c=>c.AccessibleName=="أقسام إعدادات الكنترول");
                ((ComboBox)FindControl(d,c=>c.AccessibleName=="تحديث المعاينة")).SelectedIndex=1;
                ((ComboBox)FindControl(d,c=>c.AccessibleName=="خط عناوين القائمة")).SelectedIndex=2;
                ((CheckBox)FindControl(d,c=>c.AccessibleName=="تأكيد الدخول وتطبيق النص")).Checked=true;
                foreach(int page in new[]{0,1,2,3,4}) {
                    menu.SelectedIndex=page;
                    d.Update();
                    string dest=Environment.GetEnvironmentVariable("MADAR_TEST_SETTINGS_PNG");
                    if(page==0 && !String.IsNullOrEmpty(dest))
                        using(var bmp=new Bitmap(d.Width,d.Height)) {
                            d.DrawToBitmap(bmp,new Rectangle(Point.Empty,d.Size)); bmp.Save(dest,System.Drawing.Imaging.ImageFormat.Png);
                        }
                }
                menu.SelectedIndex=2;
                var first=(ComboBox)FindControl(d,c=>c.AccessibleName==OperatorPreferences.Commands[0]);
                var save=(Button)FindControl(d,c=>c.Text=="حفظ الإعدادات");
                first.SelectedItem="F5"; save.PerformClick();
                SafetyChecks.Assert(d.DialogResult==DialogResult.None,"Duplicate shortcut was saved.");
                first.SelectedItem="F9"; save.PerformClick();
            });
            SafetyChecks.Assert(options.Speed==1 && timer.Interval==66 && feed==null && !physical,"Unexpected output change.");
            SafetyChecks.Assert(headlineFont.Bold && OperatorPreferences.Read(devicePath).Headline==2,"Title preference was lost.");
            string id=Guid.NewGuid().ToString("N");
            using(var first=OperatorInstance.Test(id))
            using(var second=OperatorInstance.Test(id)) {
                SafetyChecks.Assert(first.First && !second.First,"Duplicate session accepted.");
                EnableOperatorTray(first);
                trayHint=true;
                var cue=sample.Stories[0].Cues[0];
                LoadShow(sample);
                search.Focus();
                SafetyChecks.Assert(!OperatorShortcut(Keys.F5,IntPtr.Zero),"Shortcut while typing.");
                queue.Focus();
                SafetyChecks.Assert(OperatorShortcut(Keys.F9,new IntPtr(0x40000000))&&!previewClock.IsRunning,"Repeated command fired.");
                SafetyChecks.Assert(OperatorShortcut(Keys.F9,IntPtr.Zero)&&previewClock.IsRunning,"Custom command not routed.");
                StartConfirmed(new System.Collections.Generic.List<Cue>{cue},false);
                SafetyChecks.Assert(Active && RunningCount==1,"Local rehearsal not started.");
                Close();
                SafetyChecks.Assert(!Visible && !IsDisposed && Active && RunningCount==1 && !physical,"Closing window stopped playback.");
                second.Reveal();
                var watch=System.Diagnostics.Stopwatch.StartNew();
                while(!Visible && watch.ElapsedMilliseconds<2500){ Application.DoEvents();System.Threading.Thread.Sleep(10); }
                SafetyChecks.Assert(Visible && Active && RunningCount==1 && Selected==cue,"Tray restore lost playback or selection.");
                StopPlayback("end");
                RequestExit();
                SafetyChecks.Assert(IsDisposed && trayIcon==null,"Tray exit kept a hidden instance.");
            }
        }
    }
}
