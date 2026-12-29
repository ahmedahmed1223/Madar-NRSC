using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Data = System.Collections.Generic.Dictionary<string,object>;

namespace MadarGraphics
{
    // Deliberately reconstruct a local package using only validated design documents
    // and cue values. It has no server grants, remote paths, outputs or play state.
    internal sealed class Playlist
    {
        internal readonly List<Story> Items = new List<Story>();
        internal void Add(Show source)
        {
            if (!source.FromFile || Items.Count + source.Stories.Count > 5000) throw new InvalidDataException();
            Items.AddRange(source.Stories);
        }
        private string Serialize(string title)
        {
            var designs = new List<Data>();
            var rows = new List<Data>();
            var ids = new Dictionary<Data,string>();
            foreach (var story in Items)
            {
                var cues = new List<Data>();
                foreach (var cue in story.Cues)
                {
                    string id;
                    if (!ids.TryGetValue(cue.Doc,out id))
                    {
                        id = Guid.NewGuid().ToString();
                        ids.Add(cue.Doc,id);
                        designs.Add(new Data { {"candidateId",id},{"revision",1},{"format","madar-template-v1"},{"document",cue.Doc} });
                    }
                    var values = new List<Data>();
                    foreach (var pair in cue.Values) values.Add(new Data { {"key",pair.Key},{"text",pair.Value} });
                    var item = new Data { {"id",Guid.NewGuid().ToString()},{"layer",cue.Layer},{"values",values},
                        {"reference", new Data { {"candidateId",id},{"revision",1} }} };
                    if (cue.Start >= 0) item.Add("startMs",cue.Start);
                    if (cue.Duration > 0) item.Add("durationMs",cue.Duration);
                    cues.Add(item);
                }
                rows.Add(new Data { {"storyId",Guid.NewGuid().ToString()},{"slug",story.Title},{"cues",cues},{"version",1} });
            }
            var data = new Data { {"schemaVersion",1},{"purpose","REHEARSAL_ONLY"},{"bulletinTitle",title},{"version",1},
                {"bulletinId","local-"+Guid.NewGuid().ToString("N")},{"designs",designs},{"rundown",rows},
                {"snapshot",Guid.NewGuid().ToString("N")+Guid.NewGuid().ToString("N")} };
            return new JavaScriptSerializer { MaxJsonLength=16*1024*1024, RecursionLimit=18 }.Serialize(data);
        }

        internal Show Build(string title)
        {
            string json = Serialize(title);
            if (Encoding.UTF8.GetByteCount(json) > 16*1024*1024) throw new InvalidDataException();
            var result = Show.Parse(json);
            result.FromFile = true;
            return result;
        }

        internal void Save(string path,string title,bool staging=false)
        {
            path = Path.GetFullPath(path);
            if (path.StartsWith(@"\\") || (staging ?
                !System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(path),TemporaryFiles.StageName) :
                !path.EndsWith(".madar.json",StringComparison.OrdinalIgnoreCase))) throw new InvalidDataException();
            string temp = TemporaryFiles.NewName(Path.GetDirectoryName(path),"playlist");
            try
            {
                using (var stream = new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                using (var writer = new StreamWriter(stream,new UTF8Encoding(false,true)))
                {
                    writer.Write(Serialize(title));
                    writer.Flush();
                    stream.Flush(true);
                }
                Show.Read(temp);
                if (!staging && File.Exists(path)) File.Replace(temp,path,path+".previous.madar.json");
                else File.Move(temp,path);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }
    }

    public sealed partial class ControlWindow
    {
        private bool localSource;
        private readonly Playlist collection = new Playlist();
        private string playlistTitle = Ui.T("قائمة التشغيل");
        private void PlaylistPanel()
        {
            using (var dialog = new OperatorDialog(this) { Text = Ui.T("إعداد قائمة تشغيل محلية"), Font=Font, BackColor=Ink, RightToLeft=Ui.Direction,
                RightToLeftLayout=!Ui.English, StartPosition=FormStartPosition.CenterParent, ClientSize=new Size(740,540), MinimumSize=new Size(660,420) })
            {
                var layout = Grid(new[] { -100 }, new[] { 48,52,-100,52,60,52 });
                layout.Padding = new Padding(12);
                dialog.Controls.Add(layout);
                var name = new TextBox { Text = playlistTitle, AccessibleName = Ui.T("اسم القائمة"), MaxLength=240,
                    BackColor=Card, ForeColor=Color.White, Dock=DockStyle.Fill, Margin=new Padding(4,9,4,0) };
                layout.Controls.Add(name,0,0);
                var inputs = Grid(new[] { -34,-33,-33 },new[] { -100 });
                Button import = Action(Ui.T("إضافة ملف محلي")), insert = Action(Ui.T("إضافة المحدد")), restore = Action(Ui.T("استعادة نسخة سابقة"));
                inputs.Controls.Add(import,0,0); inputs.Controls.Add(insert,1,0); inputs.Controls.Add(restore,2,0);
                layout.Controls.Add(inputs,0,1);
                var rows = Rows(Ui.T("أخبار قائمتي"));
                rows.ItemHeight=Math.Max(32,Font.Height+8);
                rows.DrawItem+=delegate(object sender,DrawItemEventArgs e) {
                    if (e.Index<0 || e.Index>=rows.Items.Count) return;
                    PaintRow(e,rows.SelectedIndex==e.Index);
                    Cell(e.Graphics,rows.GetItemText(rows.Items[e.Index]),Rectangle.Inflate(e.Bounds,-9,0),Color.White,false);
                };
                layout.Controls.Add(rows,0,2);
                var edits = Grid(new[] { -34,-33,-33 },new[] { -100 });
                Button up = Action(Ui.T("نقل لأعلى")), down = Action(Ui.T("نقل لأسفل")), delete = Action(Ui.T("إزالة"));
                edits.Controls.Add(up,0,0); edits.Controls.Add(down,1,0); edits.Controls.Add(delete,2,0);
                layout.Controls.Add(edits,0,3);
                var hint = Caption(Ui.T("أسقط ملفات ‎.madar.json عند الخط أو اسحب الأخبار لترتيبها. احفظ نسخة محلية قبل الإغلاق."));
                layout.Controls.Add(hint,0,4);
                var finish = Grid(new[] { -34,-33,-33 },new[] { -100 });
                Button load = Action(Ui.T("تحميل في الكنترول")), save = Action(Ui.T("حفظ نسخة محلية")), cancel = Action(Ui.T("إغلاق"));
                Accent(load,Signal);
                cancel.DialogResult=DialogResult.Cancel;
                dialog.CancelButton=cancel;
                finish.Controls.Add(load,0,0); finish.Controls.Add(save,1,0); finish.Controls.Add(cancel,2,0);
                layout.Controls.Add(finish,0,5);
                var items = collection.Items;
                insert.Enabled = localSource && Selected != null && !Active;
                System.Action<int> redraw = delegate(int index) {
                    rows.Items.Clear();
                    foreach (var story in items) rows.Items.Add((rows.Items.Count+1) + "   ·   " + story.Title + "   /   " + story.Cues.Count);
                    if (items.Count > 0) rows.SelectedIndex = Math.Max(0,Math.Min(items.Count-1,index));
                    save.Enabled = items.Count > 0;
                    load.Enabled = items.Count > 0 && !ExitRisk && !OgrafRunning;
                };
                System.Action<bool> importFile = delegate(bool recovery) {
                    using (var picker = new OpenFileDialog { Filter = recovery ? Ui.T("نسخة سابقة|*.previous.madar.json") : Ui.T("ملف مدار|*.madar.json"), RestoreDirectory=true })
                    {
                        if (picker.ShowDialog(dialog) != DialogResult.OK) return;
                        try
                        {
                            var package = MadarGraphics.Show.Read(picker.FileName);
                            if (recovery)
                            {
                                if (items.Count > 0 && MessageBox.Show(dialog,Ui.T("استبدال محتويات قائمتي بالنسخة السابقة؟"),Ui.T("استعادة"),MessageBoxButtons.YesNo,
                                    MessageBoxIcon.Question,MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
                                items.Clear();
                                name.Text = package.Title;
                            }
                            collection.Add(package);
                            redraw(items.Count-1);
                            hint.Text = Ui.T("تمت القراءة · راجع الترتيب ثم اختر تحميل القائمة أو حفظها.");
                        }
                        catch { hint.Text = Ui.T("تعذّر فتح الملف. تحقق من المحتوى والحجم وعدد الأخبار."); }
                    }
                };
                import.Click += delegate { importFile(false); };
                restore.Click += delegate { importFile(true); };
                insert.Click += delegate {
                    if (!localSource || Selected == null || items.Count >= 5000) return;
                    var item = new Story { Title = Selection.Story.Title };
                    item.Cues.Add(new Cue { Doc=Selected.Doc, Title=Selected.Title, Fields=Selected.Fields, Values=draft ?? Selected.Values,
                        Layer=Selected.Layer, Start=Selected.Start, Duration=Selected.Duration });
                    items.Add(item);
                    redraw(items.Count-1);
                };
                Action<int,int> move = delegate(int index,int target) {
                    if (index<0 || index>=items.Count || target<0 || target>=items.Count || target==index) return;
                    var item = items[index];
                    items.RemoveAt(index);
                    items.Insert(target,item);
                    redraw(target);
                };
                new ListDrop(dialog,rows,()=>!ExitRisk && !OgrafRunning,()=>!ExitRisk && !OgrafRunning,move,
                    (documents,slot)=>{
                        var additions=new List<Story>();
                        foreach (var package in documents) {
                            if (items.Count+additions.Count+package.Stories.Count>5000) {
                                hint.Text=Ui.T("لم تتم الإضافة. الحد الأقصى للقائمة 5000 خبر.");
                                return;
                            }
                            additions.AddRange(package.Stories);
                        }
                        items.InsertRange(slot,additions);
                        redraw(slot);
                        hint.Text=Ui.T("تمت القراءة · راجع الترتيب ثم اختر تحميل القائمة أو حفظها.");
                    },hint,true);
                up.Click += delegate { move(rows.SelectedIndex,rows.SelectedIndex-1); };
                down.Click += delegate { move(rows.SelectedIndex,rows.SelectedIndex+1); };
                delete.Click += delegate {
                    int index=rows.SelectedIndex;
                    if (index<0 || index>=items.Count) return;
                    items.RemoveAt(index);
                    redraw(index);
                };
                load.Click += delegate {
                    try
                    {
                        var value = collection.Build(name.Text.Trim());
                        if (OgrafRunning || !CanChangePlaylist(dialog)) return;
                        LoadShow(value);
                        dialog.DialogResult=DialogResult.OK;
                    }
                    catch { hint.Text = Ui.T("تحقق من اسم القائمة، وحجمها، وعدد القوالب."); }
                };
                save.Click += delegate {
                    using (var picker = new SaveFileDialog { Filter = Ui.T("قائمة مدار|*.madar.json"), FileName="playlist.madar.json",
                        DefaultExt = "madar.json", AddExtension=true, RestoreDirectory=true })
                    {
                        if (picker.ShowDialog(dialog) != DialogResult.OK) return;
                        try { collection.Save(picker.FileName,name.Text.Trim()); hint.Text = Ui.T("حُفظت القائمة المحلية وتحقّق البرنامج من قراءتها."); }
                        catch { hint.Text = Ui.T("تعذّر الحفظ. اختر مجلدًا محليًا واسمًا ينتهي بـ .madar.json وتحقق من حجم القائمة."); }
                    }
                };
                redraw(0);
                dialog.ShowDialog(this);
                playlistTitle = name.Text;
            }
        }
    }
}
