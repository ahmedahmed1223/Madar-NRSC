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
        private sealed class WorkspaceFiles
        {
            public string Startup, Presets;
        }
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
            string directory=Path.GetDirectoryName(devicePath);
            // DirectoryInfo.Exists and FileInfo.Exists also return false on access errors.
            // Only genuinely absent files belong to a new workspace.
            try { File.GetAttributes(directory); }
            catch(FileNotFoundException) { return null; }
            catch(DirectoryNotFoundException) { return null; }
            string path=Path.Combine(LocalLibrary.Folder(directory,false),name);
            FileAttributes attributes;
            try { attributes=File.GetAttributes(path); }
            catch(FileNotFoundException) { return null; }
            if((attributes&(FileAttributes.ReparsePoint|FileAttributes.Directory))!=0)throw new InvalidDataException();
            using(var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read)) {
                if(stream.Length>limit)throw new InvalidDataException();
                using(var reader=new StreamReader(stream,new UTF8Encoding(true,true),false))
                    return reader.ReadToEnd();
            }
        }

        private static Dictionary<string,string> ReadPresets(string json)
        {
            var presets=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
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
                    if(!ReadPresets(ReadWorkspaceFile(PresetFile,16384)).TryGetValue(data.Substring(7),out data))return;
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

        private Control NamedLayouts(Form dialog,Label note,Button saveLayout,WorkspaceFiles files,
            Func<string> snapshot,Action<int[]> restore)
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
                files.Presets=ReadWorkspaceFile(PresetFile,16384);
                presets=ReadPresets(files.Presets);
                files.Startup=ReadWorkspaceFile(StartupFile,256);
                if(files.Startup!=null && files.Startup.StartsWith("preset:",StringComparison.Ordinal)) {
                    current=files.Startup.Substring(7);
                    if(!presets.ContainsKey(current))throw new InvalidDataException();
                } else if(files.Startup!=null && LayoutValues(files.Startup)==null)throw new InvalidDataException();
            } catch(Exception) {
                note.Text=Ui.T("تعذّرت قراءة التخطيطات. افحص ملفات التخطيط في مجلد المستخدم.");
                note.ForeColor=Red;
                controls.Enabled=saveLayout.Enabled=false;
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
            // The default may have been unavailable at startup, or changed since.
            // Never preselect it for an update with a different workspace.
            populate(current!="" && presets[current]==snapshot()?current:"");
            sync();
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
                if(TryWriteWorkspaceFile(files,PresetFile,new JavaScriptSerializer().Serialize(updated),note)) {
                    presets=updated;
                    populate(name);
                    sync();
                    note.Text=(sender==delete?Ui.T("حُذف التخطيط."):Ui.T("حُفظ التخطيط باسم ")+name);
                    note.ForeColor=Mint;
                }
            };
            save.Click+=modify;
            delete.Click+=modify;
            EventHandler choose=delegate(object sender,EventArgs e) {
                string value, name=names.Text.Trim();
                if(!presets.TryGetValue(name,out value))return;
                int[] v=LayoutValues(value);
                if(v==null)return;
                restore(v);
                if(sender==startup && TryWriteWorkspaceFile(files,StartupFile,"preset:"+name,note))
                    dialog.DialogResult=DialogResult.OK;
            };
            applyLayout.Click+=choose;
            startup.Click+=choose;
            return controls;
        }
    }
}
