using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        internal static void CheckLayouts()
        {
            string dir=Path.Combine(Path.GetTempPath(),"MadarLayout-"+Guid.NewGuid().ToString("N"));
            string path=Path.Combine(dir,"device.dpapi");
            string settings=Path.Combine(dir,"layout-v1.txt");
            Directory.CreateDirectory(dir);
            try
            {
                using (var window=new ControlWindow(path) { Opacity=0, ShowInTaskbar=false })
                {
                    window.Size=window.MinimumSize;
                    window.Show();
                    window.body.RowStyles[2].Height=44;
                    window.followBar.Visible=true;
                    Application.DoEvents();
                    foreach (var size in new[]{new Size(1024,768),new Size(1366,768),new Size(1920,1080),window.MinimumSize})
                    {
                        window.Size=size;
                        foreach (var preset in new[]{"news","sport","show","laptop","saved"})
                        {
                            window.ApplyOperatorLayout(preset);
                            Application.DoEvents();
                            foreach (Control item in new Control[]{window.replay,window.take,window.remove,window.animateOut,
                                window.stop,window.outputs,window.layoutButton,window.layerTools,window.queue,window.layers,
                                window.search,window.program,window.preview,window.inlineDraft,
                                window.playlists,window.open,window.fromMadar,window.operatorSettings})
                                SafetyChecks.Assert(item.Visible && item.Height>=22 && item.Width>=60 &&
                                    window.RectangleToScreen(window.ClientRectangle).Contains(item.RectangleToScreen(item.ClientRectangle)),
                                    "Clipped control for "+preset+" at "+size+": "+item.Text+" "+item.Size);
                        }
                    }
                    foreach (int height in new[]{38,68})
                    foreach (int width in new[]{35,65})
                    {
                        window.SizePanes(height,width);
                        Application.DoEvents();
                        foreach (Control item in new Control[]{window.take,window.outputs,window.stop,window.queue,window.program,window.preview,window.layoutButton})
                            SafetyChecks.Assert(item.Visible && item.Height>=24 && item.Width>=60 &&
                                window.RectangleToScreen(window.ClientRectangle).Contains(item.RectangleToScreen(item.ClientRectangle)),
                                "Clipped control at minimum size: "+item.Text+" "+item.Size);
                    }
                    window.ExerciseDialog(()=>window.layoutButton.PerformClick(),dialog=>{
                        ((Button)FindControl(dialog,c=>c.Text=="قائمة أكبر")).PerformClick();
                        ((Button)FindControl(dialog,c=>c.Text=="حفظ التخطيط")).PerformClick();
                    });
                    SafetyChecks.Assert(!window.Active && !window.physical && window.feed==null && !File.Exists(path),"Layout touched output or credentials");
                }
                using (var window=new ControlWindow(path) { Opacity=0, ShowInTaskbar=false })
                {
                    window.Show();
                    SafetyChecks.Assert(window.body.RowStyles[3].Height==42 && window.pair.ColumnStyles[0].Width==50,"Preset not restored");
                    window.ExerciseDialog(()=>window.layoutButton.PerformClick(),dialog=>{
                        ((Button)FindControl(dialog,c=>c.Text=="معاينة أكبر")).PerformClick();
                        ((Button)FindControl(dialog,c=>c.Text=="إلغاء")).PerformClick();
                    });
                    SafetyChecks.Assert(window.body.RowStyles[3].Height==42,"Cancel changed layout");
                    window.ExerciseDialog(()=>window.layoutButton.PerformClick(),dialog=>{
                        ((TrackBar)FindControl(dialog,c=>c.AccessibleName=="عرض قائمة التشغيل")).Value=35;
                        ((ComboBox)FindControl(dialog,c=>c.AccessibleName=="خلفية المعاينة")).SelectedIndex=3;
                        foreach(var label in new[]{"قفل الفواصل","حدود أمان النص","القائمة جهة اليسار"})
                            ((CheckBox)FindControl(dialog,c=>c.Text==label)).Checked=true;
                        ((Button)FindControl(dialog,c=>c.Text=="حفظ التخطيط")).PerformClick();
                    });
                }
                using (var window=new ControlWindow(path) { Opacity=0,ShowInTaskbar=false })
                {
                    window.Show();
                    window.ApplyOperatorLayout("sport");
                    Application.DoEvents();
                    SafetyChecks.Assert(window.flipped && window.queueShare==35 && window.backdrop==3 && window.safeGuide &&
                        window.splitLocked && window.pair.ColumnStyles[0].Width==50 &&
                        window.queue.PointToScreen(Point.Empty).X<window.preview.PointToScreen(Point.Empty).X,
                        "Saved dock side, locked divider, backdrop or guide was lost.");
                    window.ExerciseDialog(()=>window.layoutButton.PerformClick(),dialog=>{
                        ((Button)FindControl(dialog,c=>c.Text=="استعادة الافتراضي")).PerformClick();
                        ((Button)FindControl(dialog,c=>c.Text=="حفظ التخطيط")).PerformClick();
                    });
                    SafetyChecks.Assert(File.ReadAllText(settings)=="63,50","Reset not saved");
                }
                foreach (string invalid in new[]{"90,01","00,00","40","52,60\nndi","45,65,89,1,1,1,1","52,60,39,4,0,0,0",new string('1',10000)})
                {
                    File.WriteAllText(settings,invalid);
                    using (var window=new ControlWindow(path))
                        SafetyChecks.Assert(window.body.RowStyles[3].Height==63 && window.pair.ColumnStyles[0].Width==50 &&
                            !window.Active && window.feed==null,"Malformed settings changed defaults or armed a device");
                }
                Console.WriteLine("PASS classic layout at minimum size, presets, cancel, per-user restart, reset and malformed settings. No output.");
            }
            finally { File.Delete(settings); Directory.Delete(dir); }
        }
    }
}
