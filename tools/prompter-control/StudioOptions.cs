using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using MadarStudioSync;

namespace MadarPrompter
{
    // A folder preference is not permission to read it on startup. Only the
    // Follow checkbox starts the reader. No folder passes through the browser.
    internal sealed class StudioOptions : Form
    {
        internal const string Local = "local";
        private readonly ComboBox mode = new ComboBox();
        private readonly TextBox folder = new TextBox();
        private readonly Button browse = new Button(), save = new Button(), cancel = new Button();
        private readonly Label hint = new Label();
        private readonly bool english;
        private readonly string directory;
        internal string Choice { get; private set; }
        private string T(string ar, string en) { return english ? en : ar; }

        internal static bool ValidPath(string path)
        {
            if (String.IsNullOrEmpty(path) || path.Length > 230 || path.Trim() != path ||
                Regex.IsMatch(path, @"[\x00-\x1f\x7f<>""|?*/]")) return false;
            bool drive = Regex.IsMatch(path, @"\A[A-Za-z]:\\");
            if (!drive && !Regex.IsMatch(path, @"\A\\\\[A-Za-z0-9_\p{L}][A-Za-z0-9._\p{L}-]*\\[^\\]+")) return false;
            if (path.IndexOf(':', drive ? 2 : 0) >= 0) return false;
            string rest = path.Substring(drive ? 3 : 2).TrimEnd('\\');
            if (rest.Length == 0) return drive;
            foreach (var part in rest.Split('\\'))
                if (part.Length == 0 || part.Trim() != part || part.EndsWith(".",StringComparison.Ordinal)) return false;
            try { return Path.GetFullPath(path) == path; }
            catch (Exception) { return false; }
        }

        internal static string Read(string directory)
        {
            if (String.IsNullOrEmpty(directory)) return "";
            try {
                using (var stream = File.OpenRead(Path.Combine(directory,"studio-folder.txt"))) {
                    if (stream.Length > 1024) return "";
                    using (var text = new StreamReader(stream,new UTF8Encoding(false,true),false)) {
                        var selected = text.ReadToEnd();
                        return selected == Local || ValidPath(selected) ? selected : "";
                    }
                }
            } catch (Exception) { return ""; }
        }

        internal static bool Write(string directory, string selected)
        {
            if (String.IsNullOrEmpty(directory) || (selected != "" && selected != Local && !ValidPath(selected))) return false;
            string temp = null;
            try {
                Directory.CreateDirectory(directory);
                string file = Path.Combine(directory,"studio-folder.txt");
                temp = file + "." + Guid.NewGuid().ToString("N");
                File.WriteAllText(temp,selected,new UTF8Encoding(false,true));
                if (File.Exists(file)) File.Replace(temp,file,null);
                else File.Move(temp,file);
                return true;
            } catch (Exception) { return false; }
            finally { if (temp != null) try { File.Delete(temp); } catch (Exception) { } }
        }

        internal StudioOptions(string directory, string choice, bool english)
        {
            this.english = english;
            this.directory = directory;
            Choice = choice;
            Text = T("ربط الملقّن بالتشغيل","Playout link");
            Font = new Font("Segoe UI",11);
            BackColor = Color.FromArgb(11,19,30);
            ForeColor = Color.White;
            RightToLeft = english ? RightToLeft.No : RightToLeft.Yes;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96,96);
            MaximizeBox = MinimizeBox = ShowInTaskbar = false;
            StartPosition = FormStartPosition.CenterParent;
            ClientSize = new Size(510,285);
            var heading = new Label { Text = T("مصدر إشارات الفقرات","Story cue source"), Bounds = new Rectangle(16,12,478,28) };
            mode.AccessibleName = heading.Text;
            mode.DropDownStyle = ComboBoxStyle.DropDownList;
            mode.Bounds = new Rectangle(16,42,478,32);
            mode.Items.AddRange(new object[] { T("معطّل","Off"), T("هذا الكمبيوتر","This computer"),
                T("مجلّد الاستوديو المشترك","Shared studio folder") });
            folder.RightToLeft = RightToLeft.No;
            folder.AccessibleName = (string)mode.Items[2];
            folder.MaxLength = 230;
            folder.Bounds = new Rectangle(english ? 16 : 130,91,364,32);
            if (ValidPath(choice)) folder.Text = choice;
            browse.Bounds = new Rectangle(english ? 390 : 16,86,104,38);
            browse.Text = T("استعراض…","Browse…");
            browse.Click += delegate {
                using (var picker = new FolderBrowserDialog { Description = folder.AccessibleName, ShowNewFolderButton = false })
                    if (picker.ShowDialog(this) == DialogResult.OK) folder.Text = picker.SelectedPath;
            };
            hint.Bounds = new Rectangle(16,137,478,84);
            mode.SelectedIndexChanged += delegate {
                bool share = mode.SelectedIndex == 2;
                folder.Enabled = browse.Enabled = share;
                hint.Text = share
                    ? T(@"اختر مجلّد التشغيل نفسه أو أدخل مساره مثل \\studio\share. بعد الحفظ، فعّل المتابعة وشغّل القراءة الآلية.",
                        @"Pick the Playout folder or enter its path, e.g. \\studio\share. After saving, enable Follow and start automatic scrolling.")
                    : T("المتابعة اختيارية لكل جلسة. افتح النشرة المطابقة وابدأ القراءة. الإيقاف والحجب والقراءة اليدوية تمنع الانتقال.",
                        "Follow is opt-in for each session. Open the matching bulletin and start scrolling. Pause, blank and manual mode block cues.");
            };
            mode.SelectedIndex = choice == Local ? 1 : folder.Text.Length == 0 ? 0 : 2;
            save.Text = T("حفظ","Save"); cancel.Text = T("إلغاء","Cancel");
            save.Bounds = new Rectangle(english ? 352 : 16,230,142,39);
            cancel.Bounds = new Rectangle(english ? 200 : 168,230,142,39);
            foreach (var button in new[] { save, cancel, browse }) {
                button.FlatStyle = FlatStyle.Flat;
                button.BackColor = Color.FromArgb(22,34,48);
            }
            save.BackColor = Color.FromArgb(84,221,213); save.ForeColor = BackColor;
            save.Click += Save;
            cancel.DialogResult = DialogResult.Cancel;
            AcceptButton = save; CancelButton = cancel;
            Controls.AddRange(new Control[] {heading,mode,folder,browse,hint,save,cancel});
        }

        private async void Save(object sender, EventArgs e)
        {
            string choice = mode.SelectedIndex == 1 ? Local : mode.SelectedIndex == 2 ? folder.Text : "";
            if (mode.SelectedIndex == 2) {
                save.Enabled = mode.Enabled = browse.Enabled = folder.Enabled = false;
                hint.Text = T("جارٍ فحص المجلّد…","Checking folder…");
                bool exists = ValidPath(choice) && await Task.Run(() => Directory.Exists(choice));
                if (IsDisposed || !Visible) return;
                save.Enabled = mode.Enabled = browse.Enabled = folder.Enabled = true;
                if (!exists) {
                    hint.Text = T("اختر مجلّدًا موجودًا وتحقّق من صلاحية الوصول.","Select an existing folder and check access.");
                    return;
                }
            }
            if (!Write(directory,choice)) {
                hint.Text = T("تعذّر حفظ إعدادات الربط.","Could not save link settings.");
                return;
            }
            Choice = choice;
            DialogResult = DialogResult.OK;
        }
    }
}
