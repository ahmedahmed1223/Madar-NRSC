using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private readonly Button tableButton=Action(Ui.T("جدول البيانات"));
        private Dictionary<int,CueRows> sheets=new Dictionary<int,CueRows>();
        private const int RowLimit=128;

        private sealed class CueRows
        {
            internal int Position;
            internal readonly List<Dictionary<string,string>> Values=new List<Dictionary<string,string>>();
        }

        private sealed class CueGrid : DataGridView
        {
            internal Func<string> ReadPaste=()=>Clipboard.GetText();
            internal Func<bool,bool> PasteRows;
            internal CueGrid() { DoubleBuffered=true; }
            protected override bool ProcessCmdKey(ref Message msg,Keys key)
            {
                // Esc is always the controller's emergency stop, even in a cell.
                if (key==Keys.Escape) { ((OperatorDialog)FindForm()).EmergencyStop(); return true; }
                if ((key==(Keys.Control|Keys.V) || key==(Keys.Shift|Keys.Insert)) && PasteRows(false)) return true;
                return base.ProcessCmdKey(ref msg,key);
            }
        }

        // Validate the complete TSV block before touching any row. Embedded
        // tabs and line breaks cannot belong to a single-line template field.
        private static string PasteBlock(string text,CueGrid grid,Cue cue,List<string> keys,Action<int> choose)
        {
            if (String.IsNullOrWhiteSpace(text)) return Ui.T("انسخ صفوفًا من جدول البيانات أولًا.");
            if (text.Length>RowLimit*keys.Count*504) return Ui.T("النص كبير جدًا. الصق عددًا أقل من الصفوف.");
            string block=text.Replace("\r\n","\n").Replace('\r','\n');
            if (block.EndsWith("\n",StringComparison.Ordinal)) block=block.Substring(0,block.Length-1);
            var lines=block.Split('\n');
            if (lines.Length+grid.Rows.Count>RowLimit) return Ui.T("لا يمكن إضافة الصفوف. الحد الأقصى ")+RowLimit+Ui.T(" صفًا.");
            var rows=new List<object[]>();
            foreach (var line in lines) {
                string row=Ui.T("الصف المنسوخ ")+(rows.Count+1)+" · ";
                var cells=line.Split('\t');
                if (cells.Length>keys.Count) return row+Ui.T("عدد الأعمدة أكبر من حقول القالب (")+keys.Count+").";
                var values=new object[keys.Count+1];
                for (int i=0;i<keys.Count;i++) {
                    var field=cue.Fields[keys[i]];
                    string value=i<cells.Length ? cells[i].Trim(' ') : "";
                    string title=row+FieldTitle(keys[i],field);
                    if (value.StartsWith("\"",StringComparison.Ordinal)) {
                        if (value.Length<2 || !value.EndsWith("\"",StringComparison.Ordinal))
                            return title+Ui.T(" · تحقّق من علامات الاقتباس وفواصل الأسطر داخل الخلية.");
                        value=value.Substring(1,value.Length-2);
                        if (value.Replace("\"\"","").Contains("\"")) return title+Ui.T(" · علامات اقتباس غير مكتملة.");
                        value=value.Replace("\"\"","\"").Trim(' ');
                    }
                    if (value.Length==0 && !field.Required) continue;
                    if (!field.Accepts(value)) return title+(value.Length==0 ? Ui.T(" مطلوب.") :
                        Ui.T(" · أدخل سطرًا واحدًا من ")+Math.Max(1,field.Min)+Ui.T(" إلى ")+field.Max+Ui.T(" حرفًا."));
                    values[i+1]=value;
                }
                rows.Add(values);
            }
            if (!grid.EndEdit() || grid.CurrentCell==null) return Ui.T("حدّد صفًا ثم أعد اللصق.");
            int first=grid.CurrentCell.RowIndex+1;
            for (int i=0;i<rows.Count;i++) grid.Rows.Insert(first+i,rows[i]);
            choose(first);
            return null;
        }

        private static bool SameRow(Dictionary<string,string> left,Dictionary<string,string> right)
        {
            if (left.Count!=right.Count) return false;
            foreach(var pair in left) {
                string text;
                if (!right.TryGetValue(pair.Key,out text) || pair.Value!=text) return false;
            }
            return true;
        }

        private CueGrid BuildCueGrid(Cue cue,List<string> keys)
        {
            var grid=new CueGrid {
                AccessibleName=Ui.T("صفوف بيانات القالب"), RightToLeft=Ui.Direction,
                Dock=DockStyle.Fill, Margin=new Padding(4), BackgroundColor=Ink,
                ForeColor=Color.White, Font=Font, BorderStyle=BorderStyle.None, GridColor=Border,
                RowHeadersVisible=false, EnableHeadersVisualStyles=false,
                ColumnHeadersHeightSizeMode=DataGridViewColumnHeadersHeightSizeMode.DisableResizing,
                ColumnHeadersHeight=36, AllowUserToAddRows=false, AllowUserToDeleteRows=false,
                AllowUserToResizeRows=false, MultiSelect=false, SelectionMode=DataGridViewSelectionMode.FullRowSelect,
                EditMode=DataGridViewEditMode.EditOnKeystrokeOrF2, AutoGenerateColumns=false
            };
            grid.RowTemplate.Height=36;
            var style=grid.DefaultCellStyle;
            style.Font=Font;
            style.Padding=new Padding(6,1,6,1);
            style.BackColor=Card; style.ForeColor=Color.White;
            style.SelectionBackColor=Rgb(0x12505b); style.SelectionForeColor=Color.White;
            grid.AlternatingRowsDefaultCellStyle.BackColor=Rgb(0x112334);
            var header=grid.ColumnHeadersDefaultCellStyle;
            header.BackColor=header.SelectionBackColor=Rgb(0x1b3247);
            header.ForeColor=header.SelectionForeColor=Pale;
            header.Alignment=DataGridViewContentAlignment.MiddleLeft;
            header.Padding=new Padding(6,0,6,0);
            grid.Columns.Add(new DataGridViewTextBoxColumn {
                HeaderText="#", Width=60, ReadOnly=true, Frozen=true, SortMode=DataGridViewColumnSortMode.NotSortable,
                DefaultCellStyle=new DataGridViewCellStyle { Alignment=DataGridViewContentAlignment.MiddleCenter,ForeColor=Mint }
            });
            foreach (var key in keys) {
                var field=cue.Fields[key];
                grid.Columns.Add(new DataGridViewTextBoxColumn {
                    HeaderText=FieldTitle(key,field)+(field.Required?" *":""), MinimumWidth=176,
                    AutoSizeMode=DataGridViewAutoSizeColumnMode.Fill, SortMode=DataGridViewColumnSortMode.NotSortable,
                    ToolTipText=(field.Required?Ui.T("مطلوب"):Ui.T("اختياري"))+" · "+field.Max+Ui.T(" حرفًا كحد أقصى")
                });
            }
            grid.EditingControlShowing+=delegate(object sender,DataGridViewEditingControlShowingEventArgs e) {
                e.Control.BackColor=Ink; e.Control.ForeColor=Color.White;
            };
            return grid;
        }

        private static bool ReadCueRows(CueGrid grid,Cue cue,List<string> keys,CueRows result,Label note)
        {
            if (!grid.EndEdit() || grid.CurrentCell==null || grid.Rows.Count>RowLimit) return false;
            result.Position=grid.CurrentCell.RowIndex;
            foreach(DataGridViewRow row in grid.Rows) {
                var values=new Dictionary<string,string>();
                for (int i=0;i<keys.Count;i++) {
                    var field=cue.Fields[keys[i]];
                    var cell=row.Cells[i+1];
                    string text=Convert.ToString(cell.Value).Trim();
                    if (text.Length==0 && !field.Required) continue;
                    if (!field.Accepts(text)) {
                        grid.CurrentCell=cell;
                        grid.Focus();
                        note.ForeColor=Red;
                        note.Text=Ui.T("الصف ")+(row.Index+1)+" · "+FieldTitle(keys[i],field)+
                            (text.Length==0 ? Ui.T(" مطلوب.") : Ui.T(" · أدخل سطرًا واحدًا من ")+Math.Max(1,field.Min)+Ui.T(" إلى ")+field.Max+Ui.T(" حرفًا."));
                        return false;
                    }
                    values.Add(keys[i],text);
                }
                result.Values.Add(values);
            }
            return true;
        }

        private void EditRows()
        {
            var entry=Selection;
            if (entry==null || AutomaticPreview || invalidField || !tableButton.Enabled) return;
            var store=currentTab==null ? null : currentTab.RowStore;
            var cue=entry.Cue;
            var keys=new List<string>(cue.Fields.Keys);
            if (keys.Count==0) return;
            using (var dialog=new OperatorDialog(this) {
                Text=Ui.T("مدار | جدول البيانات"),Icon=ApplicationIcon,RightToLeft=Ui.Direction,RightToLeftLayout=!Ui.English,
                Font=Font,ForeColor=Color.White,BackColor=Ink,StartPosition=FormStartPosition.CenterParent,
                ClientSize=new Size(856,448),MinimumSize=new Size(670,375),MinimizeBox=false })
            {
                var panel=Grid(new[]{-100},new[]{42,48,-100,40,54});
                panel.Padding=new Padding(12,8,12,8);
                dialog.Controls.Add(panel);
                panel.Controls.Add(Strong(cue.Title+Ui.T("  ·  الطبقة ")+cue.Layer+"  ·  "+entry.Story.Title,Color.White,12),0,0);
                var tools=Grid(new[]{119,119,119,119,-100},new[]{-100});
                var add=Action(Ui.T("إضافة صف"));
                var copy=Action(Ui.T("تكرار الصف"));
                var paste=Action(Ui.T("لصق صفوف"));
                var drop=Action(Ui.T("حذف الصف"));
                drop.ForeColor=Red;
                var position=Caption("");
                position.ForeColor=Mint; position.TextAlign=ContentAlignment.MiddleRight;
                tools.Controls.Add(add,0,0); tools.Controls.Add(copy,1,0); tools.Controls.Add(paste,2,0);
                tools.Controls.Add(drop,3,0); tools.Controls.Add(position,4,0);
                panel.Controls.Add(tools,0,1);
                var grid=BuildCueGrid(cue,keys);
                panel.Controls.Add(grid,0,2);
                var note=Caption("");
                panel.Controls.Add(note,0,3);
                var footer=Grid(new[]{180,110,-100,150},new[]{-100});
                var previewRow=Action(store==null ? Ui.T("معاينة الصف") : Ui.T("حفظ ومعاينة الصف"));
                Accent(previewRow,Signal);
                var cancel=Action(Ui.T("إلغاء"));
                cancel.DialogResult=DialogResult.Cancel;
                dialog.CancelButton=cancel;
                footer.Controls.Add(previewRow,0,0); footer.Controls.Add(cancel,1,0);
                footer.Controls.Add(DialogStop(dialog),3,0); panel.Controls.Add(footer,0,4);

                // Work on cell strings, never the active row dictionaries. Discarding
                // the dialog (including Esc) leaves all stored rows untouched.
                CueRows prior;
                if (!sheets.TryGetValue(entry.Number,out prior)) prior=new CueRows();
                var source=new List<Dictionary<string,string>>(prior.Values);
                int selected=prior.Position;
                var baseline=PreviewValues();
                if (source.Count==0 || draft!=null && !SameRow(source[selected],baseline)) {
                    int existing=source.FindIndex(row=>SameRow(row,baseline));
                    if (existing>=0) selected=existing;
                    else { selected=source.Count; source.Add(baseline); }
                }
                foreach (var values in source) {
                    var row=new object[keys.Count+1];
                    for (int i=0;i<keys.Count;i++) {
                        string value;
                        if (values.TryGetValue(keys[i],out value)) row[i+1]=value;
                    }
                    grid.Rows.Add(row);
                }
                bool dirty=false,discard=false;
                System.Action refreshRows=delegate {
                    int count=grid.Rows.Count;
                    int current=grid.CurrentCell==null ? 0 : grid.CurrentCell.RowIndex+1;
                    position.Text=Ui.T("الصف ")+current+Ui.T(" من ")+count;
                    add.Enabled=copy.Enabled=paste.Enabled=count<RowLimit;
                    drop.Enabled=count>1;
                    previewRow.Enabled=count<=RowLimit && (store==null || !store.Unavailable);
                    note.ForeColor=previewRow.Enabled?Pale:Red;
                    note.Text=store!=null && store.Unavailable ? CueRowStore.ReadError :
                        count>RowLimit ? Ui.T("بلغ الجدول الحد الأقصى. احذف صفًا للاحتفاظ بمسودة المعاينة.") :
                        store==null ? Ui.T("الصق صفوفًا عبر Ctrl+V. هذه القائمة غير مرتبطة بملف محلي. صفوفها مؤقتة للمعاينة فقط.") :
                        Ui.T("الصق صفوفًا عبر Ctrl+V. يُحفظ الجدول والصف المحدّد محليًا لهذه النسخة فقط، دون تغيير الملف أو الخرج.");
                };
                System.Action<int> choose=delegate(int index) {
                    for(int i=0;i<grid.Rows.Count;i++) grid.Rows[i].Cells[0].Value=i+1;
                    grid.CurrentCell=grid.Rows[index].Cells[1];
                    grid.Focus();
                    refreshRows();
                };
                grid.CurrentCellChanged+=delegate { refreshRows(); };
                grid.CellValueChanged+=delegate(object sender,DataGridViewCellEventArgs e) { if (e.ColumnIndex>0) dirty=true; };
                grid.CellEndEdit+=delegate { refreshRows(); };
                dialog.Load+=delegate { choose(selected); };
                cancel.Click+=delegate { discard=true; };
                dialog.FormClosing+=delegate(object sender,FormClosingEventArgs e) {
                    if (e.CloseReason!=CloseReason.UserClosing || discard || dialog.Emergency || dialog.DialogResult==DialogResult.OK) return;
                    if (!dirty && !grid.IsCurrentCellDirty && grid.CurrentCell!=null && grid.CurrentCell.RowIndex==selected) return;
                    e.Cancel=true;
                    dialog.DialogResult=DialogResult.None;
                    note.ForeColor=Red;
                    note.Text=Ui.T("لديك تعديلات. اختر «")+previewRow.Text+Ui.T("» للاحتفاظ بها أو «إلغاء» للتجاهل.");
                };
                grid.PasteRows=explicitRows=>{
                    string text;
                    try { text=grid.ReadPaste(); }
                    catch(System.Runtime.InteropServices.ExternalException) {
                        note.ForeColor=Red; note.Text=Ui.T("تعذّرت قراءة الحافظة. أعد النسخ ثم جرّب اللصق."); return true;
                    }
                    if (!explicitRows && text.IndexOfAny(new[]{'\r','\n','\t'})<0) {
                        if (grid.IsCurrentCellInEditMode) return false; // Native paste preserves the caret and undo.
                        if (grid.CurrentCell!=null && !grid.CurrentCell.ReadOnly && text.Length>0 && grid.BeginEdit(true))
                            ((TextBox)grid.EditingControl).SelectedText=text;
                        return true;
                    }
                    string error=PasteBlock(text,grid,cue,keys,choose);
                    if (error!=null) { note.ForeColor=Red; note.Text=error; }
                    else dirty=true;
                    return true;
                };
                paste.Click+=delegate { grid.PasteRows(true); };
                Action<bool> insert=duplicate=>{
                    if (!grid.EndEdit() || grid.Rows.Count>=RowLimit || grid.CurrentCell==null) return;
                    int index=grid.CurrentCell.RowIndex;
                    var values=new object[grid.Columns.Count];
                    if (duplicate) for(int i=1;i<values.Length;i++) values[i]=grid.Rows[index].Cells[i].Value;
                    grid.Rows.Insert(index+1,values);
                    dirty=true;
                    choose(index+1);
                };
                add.Click+=delegate { insert(false); };
                copy.Click+=delegate { insert(true); };
                drop.Click+=delegate {
                    if (!grid.EndEdit() || grid.Rows.Count<=1 || grid.CurrentCell==null) return;
                    int index=grid.CurrentCell.RowIndex;
                    grid.Rows.RemoveAt(index);
                    dirty=true;
                    choose(Math.Min(index,grid.Rows.Count-1));
                };
                CueRows submitted=null;
                previewRow.Click+=delegate {
                    var result=new CueRows();
                    if (!ReadCueRows(grid,cue,keys,result,note)) return;
                    if (Selection!=entry || AutomaticPreview) {
                        note.ForeColor=Red; note.Text=Ui.T("تغيّر العنصر. أعد فتح الجدول من القائمة الحالية."); return;
                    }
                    if (store!=null) {
                        try {
                            if (!store.Save(sheets,entries,entry.Number,result)) {
                                note.ForeColor=Red; note.Text=Ui.T("حُفظت نسخة أحدث في نافذة أخرى. انسخ تعديلاتك ثم أعد فتح القائمة."); return;
                            }
                        } catch (Exception) {
                            note.ForeColor=Red; note.Text=Ui.T("تعذّر حفظ الجدول محليًا. بقيت تعديلاتك هنا. افحص مساحة القرص والصلاحيات ثم أعد المحاولة."); return;
                        }
                    }
                    submitted=result;
                    dialog.DialogResult=DialogResult.OK;
                };
                if (dialog.ShowDialog(this)!=DialogResult.OK || submitted==null || Selection!=entry || AutomaticPreview) return;
                sheets[entry.Number]=submitted;
                var valuesForPreview=submitted.Values[submitted.Position];
                if (!SameRow(valuesForPreview,PreviewValues())) draft=new Dictionary<string,string>(valuesForPreview);
                RefreshControls();
            }
        }
    }
}
