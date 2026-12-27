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
                        ((Button)FindControl(dialog,c=>c.Text=="استعادة الافتراضي")).PerformClick();
                        ((Button)FindControl(dialog,c=>c.Text=="حفظ التخطيط")).PerformClick();
                    });
                    SafetyChecks.Assert(File.ReadAllText(settings)=="63,50","Reset not saved");
                }
                foreach (string invalid in new[]{"90,01","00,00","40","52,60\nndi",new string('1',10000)})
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
