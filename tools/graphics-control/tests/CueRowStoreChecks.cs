using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private static ControlWindow RowWindow(string dir)
        {
            var form=new ControlWindow(Path.Combine(dir,"device.dpapi")) { Opacity=0, ShowInTaskbar=false };
            form.Show();
            form.LoadShow(MadarGraphics.Show.Read(Path.Combine(dir,"one.madar.json")));
            return form;
        }

        internal static void VerifyRowRestart(string dir)
        {
            using(var form=RowWindow(dir)) {
                SafetyChecks.Assert(form.sheets.Count==2 && form.inlineDraft.Text=="إيمان" && !form.UnsavedRows(),
                    "Encrypted preview was not restored across process restart.");
                form.ExerciseSheet((d,grid,press)=>{
                    SafetyChecks.Assert(grid.CurrentCell.RowIndex==1 && grid.Rows.Count==3 &&
                        grid.Rows[2].Cells[1].Value.Equals("عماد"),"Row order or selected row lost on restart.");
                    grid.CurrentCell.Value="تغيير ملغى";
                    press("إلغاء");
                });
                form.next.PerformClick();
                SafetyChecks.Assert(form.inlineDraft.Text=="معاذ" && !form.Active && !form.physical &&
                    form.feed==null && form.RunningCount==0,"Restart changed output or another cue.");
            }
        }

        internal static void CheckStoredRows(string sample)
        {
            string dir=Path.Combine(Path.GetTempPath(),"Madar-Rows-"+Guid.NewGuid().ToString("N"));
            string store=Path.Combine(dir,"CueRows"), path=Path.Combine(dir,"one.madar.json"), copy=Path.Combine(dir,"two.madar.json");
            string source=File.ReadAllText(sample);
            Directory.CreateDirectory(dir);
            try {
                File.WriteAllText(path,source);
                File.WriteAllText(copy,source);
                using(var stale=RowWindow(dir))
                using(var form=RowWindow(dir)) {
                    SafetyChecks.Assert(!Directory.Exists(store),"Opening a playlist wrote a file.");
                    form.ExerciseSheet((d,grid,press)=>{
                        grid.ReadPaste=()=>"إيمان\r\nعماد\r\n";
                        press("لصق صفوف");
                        d.Close();
                        SafetyChecks.Assert(d.Visible && d.DialogResult==DialogResult.None && !Directory.Exists(store),
                            "Dirty close dropped changes or wrote before explicit apply.");
                        press("حفظ ومعاينة الصف");
                    });
                    SafetyChecks.Assert(!form.UnsavedRows() && form.inlineDraft.Text=="إيمان" && !form.Active && !form.physical,
                        "Apply did not commit preview only.");
                    form.next.PerformClick();
                    form.ExerciseSheet((d,grid,press)=>{
                        grid.CurrentCell.Value="معاذ";
                        press("حفظ ومعاينة الصف");
                    });
                    SafetyChecks.Assert(form.sheets.Count==2 && !form.UnsavedRows(),"Multi-cue save failed.");
                    form.closePlaylist.PerformClick();
                    SafetyChecks.Assert(form.loaded==null,"Saved rows blocked close.");
                    form.LoadShow(MadarGraphics.Show.Read(path));
                    SafetyChecks.Assert(form.inlineDraft.Text=="إيمان" && form.sheets.Count==2 && !form.UnsavedRows(),"Local reopen failed.");
                    stale.ExerciseSheet((d,grid,press)=>{
                        grid.CurrentCell.Value="قديم";
                        press("حفظ ومعاينة الصف");
                        SafetyChecks.Assert(d.DialogResult==DialogResult.None && grid.CurrentCell.Value.Equals("قديم") &&
                            FindControl(d,c=>c.Text.Contains("نسخة أحدث"))!=null,"Stale save allowed or discarded edits.");
                        press("إلغاء");
                    });
                    SafetyChecks.Assert(stale.sheets.Count==0 && stale.draft==null && !stale.Active,"Stale write changed preview.");
                    form.LoadShow(MadarGraphics.Show.Read(copy));
                    SafetyChecks.Assert(form.sheets.Count==0 && form.draft==null,"Identical files shared stored rows.");
                    form.LoadShow(MadarGraphics.Show.Parse(source));
                    SafetyChecks.Assert(form.sheets.Count==0 && form.draft==null && form.currentTab==null,"Remote source recovered local edits.");
                }
                SafetyChecks.Assert(File.ReadAllText(path)==source && !File.Exists(Path.Combine(dir,"device.dpapi")),
                    "Saving rows touched source or credentials.");
                var files=Directory.GetFiles(store);
                SafetyChecks.Assert(files.Length==1 && Path.GetExtension(files[0])==".dpapi" &&
                    !Encoding.UTF8.GetString(File.ReadAllBytes(files[0])).Contains("إيمان"),"Stored plain text or left staging files.");
                var start=new ProcessStartInfo(Application.ExecutablePath,"--rows-reopen \""+dir+"\"") {
                    UseShellExecute=false, CreateNoWindow=true, WindowStyle=ProcessWindowStyle.Hidden
                };
                using (var child=Process.Start(start))
                    SafetyChecks.Assert(child.WaitForExit(30000) && child.ExitCode==0,"Separate Windows process did not restore rows.");
                File.WriteAllText(path,source.Replace("\"revision\":1","\"revision\":2"));
                using(var changed=RowWindow(dir))
                    SafetyChecks.Assert(changed.sheets.Count==0 && changed.draft==null,"Changed revision inherited the old sheet.");
                File.WriteAllText(path,source);
                var valid=File.ReadAllBytes(files[0]);
                valid[valid.Length-1]^=1;
                File.WriteAllBytes(files[0],valid);
                using(var failed=RowWindow(dir)) {
                    SafetyChecks.Assert(failed.currentTab.RowStore.Unavailable && failed.sheets.Count==0 && failed.draft==null,
                        "Damaged encrypted sheet seeded preview.");
                    failed.ExerciseSheet((d,grid,press)=>{
                        SafetyChecks.Assert(!FindControl(d,c=>c.Text=="حفظ ومعاينة الصف").Enabled,"Damaged store was writable.");
                        press("إلغاء");
                    });
                }
                Console.WriteLine("PASS encrypted cue rows: dirty close, cancel, atomic save, real process restart, stale/conflict, file/version/remote isolation and corruption.");
            } finally {
                if (Directory.Exists(store)) {
                    foreach(string item in Directory.GetFiles(LocalLibrary.Folder(store,false),"*.dpapi")) File.Delete(item);
                    Directory.Delete(store);
                }
                File.Delete(path); File.Delete(copy);
                Directory.Delete(dir);
            }
        }
    }
}
