using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        // Names are display text, never filenames. The only values that can be
        // restored are the seven bounded view settings from the original layout.
        private const string PresetFile="layout-presets-v1.json", StartupFile="layout-v1.txt";
        private const int MaxPresets=32;
        private static bool ValidLayoutName(string s)
        {
            return !String.IsNullOrWhiteSpace(s) && s.Length<=40 && s==s.Trim() &&
                !Regex.IsMatch(s,@"[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]");
        }

        private static int[] LayoutValues(string text)
        {
            if(text==null || !Regex.IsMatch(text,@"\A[0-9]{2},[0-9]{2}(?:,[0-9]{2},[0-3],[01],[01],[01])?\z"))return null;
            if(text.Length==5)text+=",31,0,0,0,0";
            int[] v=Array.ConvertAll(text.Split(','),s=>Int32.Parse(s,CultureInfo.InvariantCulture));
            return v[0]<MinHeightShare || v[0]>MaxHeightShare || v[1]<MinWidthShare || v[1]>MaxWidthShare ||
                v[2]<MinQueue || v[2]>MaxQueue ? null : v;
        }

        private string ReadWorkspaceFile(string name,int limit)
        {
            if(devicePath==null)return null;
            string folder;
            try { folder=LocalLibrary.Folder(Path.GetDirectoryName(devicePath),false); }
            catch(DirectoryNotFoundException) { return null; }
            var file=new FileInfo(Path.Combine(folder,name));
            if(!file.Exists)return null;
            if(file.Length>limit || (file.Attributes&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException();
            return File.ReadAllText(file.FullName,new UTF8Encoding(false,true));
        }

        private Dictionary<string,string> ReadPresets()
        {
            var presets=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
            string json=ReadWorkspaceFile(PresetFile,16384);
            if(json==null)return presets;
            var parser=new JavaScriptSerializer { MaxJsonLength=16384, RecursionLimit=3 };
            var raw=parser.DeserializeObject(json) as Dictionary<string,object>;
            if(raw==null || raw.Count>MaxPresets)throw new InvalidDataException();
            foreach(var entry in raw) {
                string value=entry.Value as string;
                if(!ValidLayoutName(entry.Key) || LayoutValues(value)==null)throw new InvalidDataException();
                presets.Add(entry.Key,value);
            }
            return presets;
        }

        private void RestoreLayout()
        {
            try {
                string data=ReadWorkspaceFile(StartupFile,256);
                if(data!=null && data.StartsWith("preset:",StringComparison.Ordinal)) {
                    if(!ReadPresets().TryGetValue(data.Substring(7),out data))return;
                }
                int[] v=LayoutValues(data);
                if(v==null)return;
                SizePanes(v[0],v[1]);
                SetWorkspace(v[2],v[3],v[4]!=0,v[5]!=0,v[6]!=0);
            } catch(Exception) { /* Leave the factory workspace intact. */ }
        }

        private string CurrentLayout(int height,int width)
        {
            var data=String.Format(CultureInfo.InvariantCulture,"{0},{1}",height,width);
            if(queueShare!=31 || backdrop!=0 || splitLocked || safeGuide || flipped)
                data+=String.Format(CultureInfo.InvariantCulture,",{0},{1},{2},{3},{4}",queueShare,backdrop,
                    splitLocked?1:0,safeGuide?1:0,flipped?1:0);
            if(LayoutValues(data)==null)throw new InvalidDataException();
            return data;
        }

        private Control NamedLayouts(Form dialog,Label note,Func<string> snapshot,Action<int[]> restore)
        {
            var controls=Grid(new[]{-31,-17,-14,-23,-15},new[]{-100});
            var names=new ComboBox { AccessibleName=Ui.T("اسم التخطيط"), Dock=DockStyle.Fill,
                MaxLength=40, BackColor=Card, ForeColor=System.Drawing.Color.White, FlatStyle=FlatStyle.Flat,
                DropDownWidth=360, Margin=new Padding(5,10,5,0) };
            var save=Action(Ui.T("حفظ باسم"));
            var applyLayout=Action(Ui.T("تطبيق"));
            var startup=Action(Ui.T("تعيين افتراضي"));
            var delete=Action(Ui.T("حذف"));
            controls.Controls.Add(names,0,0);
            controls.Controls.Add(save,1,0);
            controls.Controls.Add(applyLayout,2,0);
            controls.Controls.Add(startup,3,0);
            controls.Controls.Add(delete,4,0);
            Dictionary<string,string> presets;
            string current="";
            try {
                presets=ReadPresets();
                string value=ReadWorkspaceFile(StartupFile,256);
                if(value!=null && value.StartsWith("preset:",StringComparison.Ordinal))current=value.Substring(7);
            } catch(Exception) {
                note.Text=Ui.T("تعذّرت قراءة التخطيطات. افحص ملفات التخطيط في مجلد المستخدم.");
                note.ForeColor=Red;
                controls.Enabled=false;
                return controls;
            }
            Action<string> populate=selected=>{
                names.Items.Clear();
                foreach(string name in presets.Keys)names.Items.Add(name);
                names.SelectedIndex=names.FindStringExact(selected);
                if(names.SelectedIndex<0)names.Text="";
            };
            System.Action sync=delegate {
                string name=names.Text.Trim();
                bool known=presets.ContainsKey(name);
                applyLayout.Enabled=startup.Enabled=known;
                delete.Enabled=known && !String.Equals(current,name,StringComparison.OrdinalIgnoreCase);
                save.Enabled=ValidLayoutName(name) && (known || presets.Count<MaxPresets) && devicePath!=null;
                if(known && !delete.Enabled)note.Text=Ui.T("هذا تخطيط بدء التشغيل. اختر افتراضيًا آخر قبل حذفه.");
                else note.Text=known?Ui.T("حفظ باسم يحدّث التخطيط المحدد. اكتب اسمًا آخر لحفظ نسخة."):
                    Ui.T("اكتب اسمًا لحفظ تخطيط جديد أو اختر تخطيطًا محفوظًا. تُحفظ الأسماء والحذف فورًا.");
                note.ForeColor=Pale;
            };
            names.TextChanged+=delegate {sync();};
            names.SelectedIndexChanged+=delegate {sync();};
            populate(current);
            sync();
            EventHandler error=delegate {
                note.Text=Ui.T("تعذّر حفظ التخطيط. تحقّق من مجلد المستخدم أو اضغط إلغاء.");
                note.ForeColor=Red;
            };
            EventHandler modify=delegate(object sender,EventArgs e) {
                string name=names.Text.Trim();
                if(!ValidLayoutName(name))return;
                var updated=new Dictionary<string,string>(presets,StringComparer.OrdinalIgnoreCase);
                if(sender==delete) {
                    if(!delete.Enabled || !updated.Remove(name))return;
                    name="";
                } else {
                    if(!save.Enabled)return;
                    updated[name]=snapshot();
                }
                try {
                    WriteWorkspaceFile(PresetFile,new JavaScriptSerializer().Serialize(updated));
                    presets=updated;
                    populate(name);
                    sync();
                    note.Text=(sender==delete?Ui.T("حُذف التخطيط."):Ui.T("حُفظ التخطيط باسم ")+name);
                    note.ForeColor=Mint;
                } catch(Exception){error(null,EventArgs.Empty);}
            };
            save.Click+=modify;
            delete.Click+=modify;
            EventHandler choose=delegate(object sender,EventArgs e) {
                string value, name=names.Text.Trim();
                if(!presets.TryGetValue(name,out value))return;
                int[] v=LayoutValues(value);
                if(v==null)return;
                restore(v);
                if(sender==startup) {
                    try {
                        WriteWorkspaceFile(StartupFile,"preset:"+name);
                        dialog.DialogResult=DialogResult.OK;
                    } catch(Exception) { error(null,EventArgs.Empty); }
                }
            };
            applyLayout.Click+=choose;
            startup.Click+=choose;
            return controls;
        }
    }
}
