using System;
using System.IO;
using System.Collections;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Data = System.Collections.Generic.Dictionary<string,object>;

[assembly: System.Reflection.AssemblyTitle("كنترول جرافيك مدار")]
[assembly: System.Reflection.AssemblyProduct("Madar Graphics")]
[assembly: System.Reflection.AssemblyVersion("10.11.1.0")]
[assembly: System.Reflection.AssemblyFileVersion("10.11.1.0")]
[assembly: System.Reflection.AssemblyInformationalVersion("10.11.1")]

namespace MadarGraphics {
    internal sealed class CueField {
        internal string Label;
        internal int Min, Max;
        internal bool Required;
        internal bool Accepts(string value) {
            if (String.IsNullOrWhiteSpace(value) || value.Length > 250 || value.Trim() != value ||
                Regex.IsMatch(value, @"[\x00-\x1f\x7f]")) return false;
            // The editorial schema uses UTF-16 for the overall limit, Unicode
            // code points for the field-specific min and max.
            int count = 0;
            for (int i = 0; i < value.Length; ++i) {
                if (Char.IsSurrogatePair(value,i)) ++i;
                else if (Char.IsSurrogate(value[i])) return false;
                ++count;
            }
            return count >= Min && count <= Max;
        }
    }
    public sealed class Cue {
        public Data Doc;
        public Dictionary<string,string> Values;
        internal Dictionary<string,CueField> Fields;
        internal string LocalRowKey;
        public int Layer, Start, Duration;
        public string Title;
    }
    public sealed class Story {
        internal string Id;
        public string Title;
        public readonly List<Cue> Cues = new List<Cue>();
    }
    public sealed class Show {
        public string Title;
        internal string Snapshot, BulletinId, LocalRowsId;
        internal bool FromFile;
        public readonly List<Story> Stories = new List<Story>();

        static void Check(bool valid) {
            if (!valid) throw new InvalidDataException(Ui.T("ملف غير صالح. نزّل حزمة معاينة جديدة من النشرة."));
        }
        static Data Record(object value) { Check(value is Data); return (Data)value; }
        static IList Rows(Data d, string field, int max) {
            var array = d[field] as IList;
            Check(array != null && array.Count <= max);
            return array;
        }
        static string Text(Data d, string field, int limit) {
            string s = d[field] as string;
            Check(!String.IsNullOrWhiteSpace(s) && s.Length <= limit && !Regex.IsMatch(s, @"[\x00-\x1f\x7f]"));
            return s;
        }
        static int Number(Data d, string field, int min, int max) {
            Check(d[field] is int);
            int value = (int)d[field];
            Check(value >= min && value <= max);
            return value;
        }
        static string Pin(Data d) {
            return Guid.ParseExact(Text(d,"candidateId",36),"D").ToString() + "/" + Number(d,"revision",1,Int32.MaxValue);
        }
        // Only local, declarative snapshots. Never follow package paths or load remote code.
        public static Show Read(string path) {
            var file = new FileInfo(path);
            Check(!file.FullName.StartsWith(@"\\") && file.Length > 0 && file.Length <= 16*1024*1024);
            string json=File.ReadAllText(file.FullName,new UTF8Encoding(false,true));
            var result = Parse(json);
            // Never trust a supplied snapshot ID as the local storage identity.
            // The full document includes all versions, cue order and fields.
            result.LocalRowsId=LocalRowFingerprint.ForFile(file.FullName,json);
            result.FromFile = true;
            return result;
        }
        internal static Show Parse(string json) {
            var parser = new JavaScriptSerializer { MaxJsonLength=16*1024*1024, RecursionLimit=18 };
            Data root = Record(parser.DeserializeObject(json));
            Check(Number(root,"schemaVersion",1,1)==1 && Text(root,"purpose",30)=="REHEARSAL_ONLY");
            var show = new Show { Title = Text(root,"bulletinTitle",512), Snapshot = Text(root,"snapshot",64),
                BulletinId = root.ContainsKey("bulletinId") ? Text(root,"bulletinId",512) : null };
            Check(Regex.IsMatch(show.Snapshot, "^[0-9a-f]{64}$"));
            var designs = new Dictionary<string,Data>();
            var bindings = new Dictionary<string,Dictionary<string,CueField>>();
            foreach (object item in Rows(root,"designs",256)) {
                Data design = Record(item);
                string pin = Pin(design);
                Check(Text(design,"format",64)=="madar-template-v1");
                Data doc = Record(design["document"]);
                Renderer.Validate(doc);
                designs.Add(pin,doc);
                var fields = new Dictionary<string,CueField>(StringComparer.Ordinal);
                foreach (object layer in Rows(doc,"layers",48)) {
                    Data row = Record(layer);
                    if (!row.ContainsKey("field")) continue;
                    var name = Text(row,"field",48);
                    var field = new CueField {
                        Label = row.ContainsKey("fieldLabel") ? Text(row,"fieldLabel",80) : null,
                        Required = !row.ContainsKey("fieldRequired") || (bool)row["fieldRequired"],
                        Min = row.ContainsKey("fieldMin") ? Convert.ToInt32(row["fieldMin"]) : 1,
                        Max = row.ContainsKey("fieldMax") ? Convert.ToInt32(row["fieldMax"]) : 240
                    };
                    CueField previous;
                    if (fields.TryGetValue(name,out previous)) Check(previous.Required == field.Required &&
                        previous.Min == field.Min && previous.Max == field.Max && previous.Label == field.Label);
                    fields[name] = field;
                }
                bindings.Add(pin,fields);
            }
            foreach (object item in Rows(root,"rundown",5000)) {
                Data row = Record(item);
                Story story = new Story { Title = Text(row,"slug",512), Id=row.ContainsKey("storyId") ? Text(row,"storyId",512) : null };
                var ids = new HashSet<string>();
                foreach (object entry in Rows(row,"cues",51)) {
                    Data raw = Record(entry);
                    string cueId=Text(raw,"id",64);
                    Check(ids.Add(cueId));
                    string key = Pin(Record(raw["reference"]));
                    Check(designs.ContainsKey(key));
                    Data doc = designs[key];
                    var values = new Dictionary<string,string>(StringComparer.Ordinal);
                    foreach (object val in Rows(raw,"values",16)) {
                        Data pair = Record(val);
                        string name = Text(pair,"key",48);
                        string text = Text(pair,"text",250);
                        CueField field;
                        Check(bindings[key].TryGetValue(name,out field) && !values.ContainsKey(name) && field.Accepts(text));
                        values.Add(name,text);
                    }
                    foreach (var field in bindings[key]) Check(!field.Value.Required || values.ContainsKey(field.Key));
                    int start = raw.ContainsKey("startMs") ? Number(raw,"startMs",0,86400000) : -1;
                    int length = raw.ContainsKey("durationMs") ? Number(raw,"durationMs",1,86400000) : 0;
                    Check(start < 0 || (length > 0 && start + length <= 86400000));
                    story.Cues.Add(new Cue { Doc=doc, Fields=bindings[key], Values=values, Start=start, Duration=length,
                        LocalRowKey=story.Id+"\n"+cueId+"\n"+key,
                        Layer=raw.ContainsKey("layer") ? Number(raw,"layer",0,99) : 0,
                        Title=Text(doc,"name",240) });
                }
                Check(story.Cues.Count>0);
                show.Stories.Add(story);
            }
            if (show.Stories.Count==0) throw new InvalidDataException(Ui.T("لا توجد قصص معتمدة لها جرافيك ظاهر في هذه النشرة."));
            return show;
        }
    }
    static class Program {
        [STAThread]
        static int Main(string[] args) {
            if (args.Length==1 && args[0]=="--studio-read") return MadarStudioDevice.Run();
            if (args.Length==1 && args[0]=="--ndi-monitor") {
                Ui.English=OperatorPreferences.Read(DeviceProfile.DefaultPath).English;
                return ControlWindow.RunReturnMonitor();
            }
            if (args.Length==1 && args[0]=="--classic-output") return ControlWindow.RunClassicOutput();
            if (args.Length>0 && args[0]=="--ograf-output")
                return args.Length==1 ? ControlWindow.RunOgrafOutput() : 2;
            if (args.Length==2 && args[0]=="--validate") {
                try { Show.Read(args[1]); return 0; } catch { return 1; }
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var instance = OperatorInstance.Open()) {
            if (!instance.First) {
                Ui.English=OperatorPreferences.Read(DeviceProfile.DefaultPath).English;
                instance.Reveal();
                if (args.Length!=0) MessageBox.Show(Ui.T("الكنترول مفتوح بالفعل. اختر فتح ملف من نافذته بعد مراجعة الخرج الحالي."), Ui.T("مدار جرافيك"));
                return 0;
            }
            using (var housekeeping = new TemporaryFiles(DeviceProfile.DefaultPath))
            using (var form = new ControlWindow(DeviceProfile.DefaultPath)) {
                form.EnableOperatorTray(instance);
                form.EnableJournal(Path.GetDirectoryName(DeviceProfile.DefaultPath));
                if (args.Length==1) {
                    try { form.LoadShow(Show.Read(args[0])); }
                    catch { MessageBox.Show(Ui.T("تعذر فتح الحزمة. تحقق من الملف وإصداره."), Ui.T("مدار جرافيك")); }
                }
                Application.Run(form);
            }
            }
            return 0;
        }
    }
}
