using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        internal static void CheckCueRows(string sample)
        {
            using (var window=new ControlWindow { Opacity=0,ShowInTaskbar=false }) {
                window.Show();
                window.ExerciseCueRows(sample);
            }
            Console.WriteLine("PASS cue table: duplicate, edit, validate, preview only, cancel, tab and remote isolation, emergency Esc.");
        }

        private void ExerciseSheet(System.Action<OperatorDialog,CueGrid,Action<string>> act)
        {
            SafetyChecks.Assert(tableButton.Enabled,"Cue table inaccessible.");
            ExerciseDialog(()=>tableButton.PerformClick(),dialog=>{
                var grid=(CueGrid)FindControl(dialog,c=>c is CueGrid);
                act(dialog,grid,text=>((Button)FindControl(dialog,c=>c is Button && c.Text==text)).PerformClick());
            });
        }

        private void ExerciseCueRows(string sample)
        {
            var file=Path.Combine(Path.GetDirectoryName(sample),"studio.madar.json");
            LoadShow(MadarGraphics.Show.Read(file));
            next.PerformClick(); next.PerformClick();
            var original=Selected;
            ExerciseSheet((d,grid,press)=>{
                SafetyChecks.Assert(grid.Columns.Count==3 && grid.Rows.Count==1,"Missing template columns.");
                press("إضافة صف");
                press("معاينة الصف");
                SafetyChecks.Assert(d.DialogResult==DialogResult.None && grid.CurrentCell.RowIndex==1 && !Active,"Accepted empty required fields.");
                press("حذف الصف");
                string[] guests={"يوسف عمر","سلمى علي","عمر خالد","هناء أحمد"};
                string[] titles={"مدير مشاريع الطاقة","مراسلة مدار","خبير في الاقتصاد","باحثة في شؤون البيئة"};
                for(int i=0;i<guests.Length;i++) {
                    press("تكرار الصف");
                    var row=grid.CurrentRow;
                    SafetyChecks.Assert(row.Index==i+1 && row.Cells[1].Value.Equals(grid.Rows[i].Cells[1].Value),"Did not duplicate after current row.");
                    SafetyChecks.Assert(grid.BeginEdit(true),"Could not edit table cell.");
                    grid.EditingControl.Text=guests[i];
                    grid.EndEdit();
                    row.Cells[2].Value=titles[i];
                }
                grid.CurrentCell=grid.Rows[2].Cells[1];
                var path=Environment.GetEnvironmentVariable("MADAR_TEST_ROWS_PNG");
                if(!String.IsNullOrEmpty(path)) {
                    d.Update();
                    using (var bitmap=new Bitmap(d.Width,d.Height)) {
                        d.DrawToBitmap(bitmap,new Rectangle(Point.Empty,d.Size));
                        bitmap.Save(path,System.Drawing.Imaging.ImageFormat.Png);
                    }
                }
                press("معاينة الصف");
            });
            SafetyChecks.Assert(!Active && !physical && feed==null && draft["headline"]=="سلمى علي" &&
                original.Values["headline"]=="ليلى مراد" && sheets[3].Values.Count==5,"Table modified source or output.");
            ExerciseSheet((d,grid,press)=>{
                int reads=0;
                string source="أحمد\tمحرر\r\nريم\tمراسلة\r\n";
                grid.ReadPaste=()=>{ reads++; return source; };
                grid.CurrentCell=grid.Rows[1].Cells[1];
                SafetyChecks.Assert(reads==0 && grid.BeginEdit(true),"Selection read the clipboard or blocked typing.");
                SafetyChecks.Assert(grid.PasteRows(false) && reads==1 && grid.Rows.Count==7 &&
                    grid.CurrentCell.RowIndex==2 && grid.Rows[2].Cells[1].Value.Equals("أحمد") &&
                    grid.Rows[3].Cells[2].Value.Equals("مراسلة") && grid.Rows[4].Cells[1].Value.Equals("سلمى علي"),
                    "TSV paste overwrote an existing row or lost its insertion point.");
                string old=Convert.ToString(grid.Rows[2].Cells[1].Value);
                foreach (string invalid in new[]{"صحيح\tقيمة\nبلا وصف","أ\tب\tج","\"أ\tب","ح\t"+new string('ي',251),
                    "أ\tب\n"+new string('\n',127),"أ\tب\u0001"}) {
                    source=invalid;
                    press("لصق صفوف");
                    SafetyChecks.Assert(grid.Rows.Count==7 && grid.Rows[2].Cells[1].Value.Equals(old) &&
                        FindControl(d,c=>c is Label && c.ForeColor==Red)!=null,"Invalid paste partially changed rows or lacked guidance.");
                }
                source="بيانات";
                SafetyChecks.Assert(grid.BeginEdit(true) && !grid.PasteRows(false),"Single-cell native paste was intercepted.");
                press("إلغاء");
            });
            SafetyChecks.Assert(!Active && sheets[3].Values.Count==5 && draft["headline"]=="سلمى علي","Paste leaked outside cancelled dialog.");
            Console.WriteLine("PASS spreadsheet rows after selection, single-cell editing, atomic rejection of malformed or oversized blocks, no clipboard access.");
            next.PerformClick();
            ExerciseSheet((d,grid,press)=>{
                SafetyChecks.Assert(grid.Rows.Count==1 && grid.Rows[0].Cells[1].Value.Equals("المصدر"),"Another cue borrowed these rows.");
                press("إلغاء");
            });
            previous.PerformClick();
            LoadShow(MadarGraphics.Show.Read(file));
            SafetyChecks.Assert(sheets.Count==0 && draft==null,"Same filename inherited data.");
            playlists.SelectedIndex=0;
            SafetyChecks.Assert(Selected==original && draft["headline"]=="سلمى علي" && sheets[3].Values.Count==5,"Rows did not survive tab change.");
            ExerciseSheet((d,grid,press)=>{
                SafetyChecks.Assert(grid.CurrentCell.RowIndex==2,"Previously selected row lost.");
                grid.CurrentCell.Value="تعديل ملغى";
                press("حذف الصف");
                press("إلغاء");
            });
            SafetyChecks.Assert(sheets[3].Values.Count==5 && sheets[3].Values[2]["headline"]=="سلمى علي","Cancel overwrote saved rows.");
            motionMode.SelectedIndex=1;
            take.PerformClick();
            var active=running[0];
            ExerciseSheet((d,grid,press)=>{
                grid.ReadPaste=()=>"يوسف عمر\tضيف جديد";
                press("لصق صفوف");
                press("معاينة الصف");
            });
            SafetyChecks.Assert(Active && active==running[0] && active.Values["headline"]=="سلمى علي" &&
                draft["headline"]=="يوسف عمر" && draft["description"]=="ضيف جديد","Preview changed the running scene.");
            ExerciseSheet((d,grid,press)=>{
                SafetyChecks.Assert(grid.BeginEdit(true),"No cell to exercise Esc.");
                PressEscape(grid.EditingControl);
            });
            SafetyChecks.Assert(!Active && sheets[3].Values.Count==6,"Esc did not stop or lost edits.");
            LoadShow(MadarGraphics.Show.Parse(File.ReadAllText(file)));
            SafetyChecks.Assert(sheets.Count==0 && draft==null,"Remote snapshot inherited a table.");
        }
    }
}
