using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

namespace MadarGraphics
{
    // Only the folder preference is kept in the profile. Snapshots are standalone
    // rehearsal files, not copies of the transfer response or connection settings.
    internal static class LocalLibrary
    {
        internal const string Extension = ".madar.json";
        private const string Staging = ".madar-writing-";
        private static readonly Encoding Utf8 = new UTF8Encoding(false, true);

        private static string LocalPath(string path)
        {
            if (String.IsNullOrWhiteSpace(path) || !Regex.IsMatch(path, @"\A[A-Za-z]:[\\/]") ||
                path.IndexOf(':', 2) >= 0 || path.IndexOfAny(Path.GetInvalidPathChars()) >= 0)
                throw new InvalidDataException();
            string full = Path.GetFullPath(path);
            var drive = new DriveInfo(Path.GetPathRoot(full));
            if (drive.DriveType != DriveType.Fixed && drive.DriveType != DriveType.Removable &&
                drive.DriveType != DriveType.Ram) throw new InvalidDataException();
            return full;
        }

        private static void CheckFolder(DirectoryInfo dir)
        {
            if (dir.Parent != null) CheckFolder(dir.Parent);
            if (dir.Exists && (dir.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException();
        }

        internal static string Folder(string path, bool create)
        {
            string full = LocalPath(path);
            if (full.Length > 205) throw new PathTooLongException();
            var dir = new DirectoryInfo(full);
            CheckFolder(dir);
            if (create && !dir.Exists) dir.Create();
            dir.Refresh();
            if (!dir.Exists) throw new DirectoryNotFoundException();
            CheckFolder(dir);
            return dir.FullName;
        }

        private static string Profile(string devicePath)
        {
            return Folder(Path.GetDirectoryName(LocalPath(devicePath)), true);
        }

        internal static string DefaultFolder(string devicePath)
        {
            return devicePath == null ? null : Folder(Path.Combine(Profile(devicePath), "Rundowns"), true);
        }

        internal static string ReadFolder(string devicePath)
        {
            if (devicePath == null) return null;
            string path = Path.Combine(Profile(devicePath), "library-folder.txt");
            var file = new FileInfo(path);
            if (!file.Exists) return DefaultFolder(devicePath);
            if (file.Length > 1024 || (file.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException();
            // Never silently fall back to another folder when a removable disk is missing.
            return Folder(File.ReadAllText(path, Utf8), false);
        }

        internal static string Remember(string devicePath, string path)
        {
            if (devicePath == null) return null;
            string folder = Folder(path, false);
            string profile = Profile(devicePath);
            string target = Path.Combine(profile, "library-folder.txt");
            string temp = TemporaryFiles.NewName(profile,"folder");
            bool created = false;
            try
            {
                using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    created = true;
                    byte[] bytes = Utf8.GetBytes(folder);
                    output.Write(bytes, 0, bytes.Length);
                    output.Flush(true);
                }
                if (File.Exists(target))
                {
                    if ((File.GetAttributes(target) & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException();
                    File.Replace(temp, target, null);
                }
                else File.Move(temp, target);
                created = false;
                return folder;
            }
            finally { if (created) File.Delete(temp); }
        }

        private static string Clean(string title, int limit)
        {
            string name = Regex.Replace(title ?? "", @"[\p{Cc}\p{Cf}<>:""/\\|?*]", " ");
            name = Regex.Replace(name, @"\s+", " ").Trim(' ','.');
            if (name.Length > limit)
                name = name.Substring(0, Char.IsHighSurrogate(name[limit - 1]) ? limit - 1 : limit).TrimEnd(' ','.');
            if (Regex.IsMatch(name, @"\A(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|(?:LPT|COM)[0-9¹²³]) *(?:\.|$)",
                RegexOptions.CultureInvariant | RegexOptions.IgnoreCase)) name = "_" + name;
            return name;
        }

        internal static string SuggestedName(string folder, string title, DateTime localTime)
        {
            string stamp = localTime.ToString("yyyy-MM-dd_HH-mm-ss", CultureInfo.InvariantCulture);
            string safe = Clean(title, Math.Min(112, Math.Max(1, 258 - folder.Length - Extension.Length - stamp.Length - 12)));
            return stamp + " - " + (safe.Length == 0 ? Ui.T("نشرة") : safe);
        }

        private static string CustomName(string folder, string name)
        {
            name = name.Trim();
            if (name.EndsWith(Extension, StringComparison.OrdinalIgnoreCase)) name = name.Substring(0, name.Length - Extension.Length);
            if (name.Length == 0 || name != Clean(name, 160) || name.Length + folder.Length + Extension.Length + 1 > 258)
                throw new InvalidDataException();
            return name;
        }

        internal static string Save(string directory, Show source, DateTime now, string custom, Func<bool> allowed)
        {
            if (source == null || !allowed()) throw new InvalidOperationException();
            string folder = Folder(directory, false);
            string name = custom == null ? SuggestedName(folder, source.Title, now) : CustomName(folder, custom);
            string target = Path.Combine(folder, name + Extension);
            if (custom != null && File.Exists(target)) throw new DuplicateNameException();
            var playlist = new Playlist();
            playlist.Items.AddRange(source.Stories);
            // Playlist.Save normally replaces an existing destination. Give it a private
            // staging name, then publish with a same-directory, no-overwrite rename.
            string temp = TemporaryFiles.NewName(folder,"stage");
            if (File.Exists(temp)) throw new IOException();
            playlist.Save(temp, source.Title,true);
            try
            {
                for (int i = 1; i < 10000; i++)
                {
                    if (!allowed()) throw new InvalidOperationException();
                    if (i > 1) target = Path.Combine(folder, name + " (" + i.ToString(CultureInfo.InvariantCulture) + ")" + Extension);
                    try { File.Move(temp, target); return target; }
                    catch (IOException)
                    {
                        if (!File.Exists(target)) throw;
                        if (custom != null) throw new DuplicateNameException();
                    }
                }
                throw new DuplicateNameException();
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }

        internal sealed class DuplicateNameException : IOException { }

        internal static List<FileInfo> ListFiles(string directory)
        {
            var entries = new List<FileInfo>();
            var folder = new DirectoryInfo(Folder(directory, false));
            foreach (var file in folder.EnumerateFiles("*" + Extension, SearchOption.TopDirectoryOnly))
            {
                if (!file.Name.EndsWith(Extension, StringComparison.OrdinalIgnoreCase) ||
                    file.Name.StartsWith(Staging, StringComparison.OrdinalIgnoreCase) ||
                    (file.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                entries.Add(file);
            }
            entries.Sort(delegate(FileInfo a, FileInfo b) {
                int byDate = b.LastWriteTimeUtc.CompareTo(a.LastWriteTimeUtc);
                return byDate != 0 ? byDate : StringComparer.OrdinalIgnoreCase.Compare(a.Name, b.Name);
            });
            return entries;
        }

        internal static Show Open(string directory, string fileName)
        {
            if (String.IsNullOrEmpty(fileName) || Path.GetFileName(fileName) != fileName || fileName.IndexOf(':') >= 0 ||
                !fileName.EndsWith(Extension, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
            string path = Path.Combine(Folder(directory, false), fileName);
            if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException();
            return Show.Read(path);
        }
    }

    public sealed partial class ControlWindow
    {
        private void LibraryPanel()
        {
            if (devicePath == null || Active || physical) return;
            using (var dialog = new OperatorDialog(this) {
                Text = Ui.T("مكتبة النشرات المحلية"), Font = Font, BackColor = Ink,
                RightToLeft = Ui.Direction, RightToLeftLayout=!Ui.English, StartPosition = FormStartPosition.CenterParent,
                MinimumSize = new Size(720, 480), ClientSize = new Size(860, 568), MinimizeBox = false })
            using (var check = new Timer { Interval = 1000 })
            {
                var page = Grid(new[] { -100 }, new[] { 48, 48, 52, 50, -100, 38, 48, 54 });
                page.Padding = new Padding(12);
                dialog.Controls.Add(page);
                var current = Strong("", Mint, 11);
                page.Controls.Add(current, 0, 0);
                var location = Grid(new[] { -100, 140, 140 }, new[] { -100 });
                var path = new TextBox { AccessibleName = Ui.T("مجلد النشرات"), ReadOnly = true, Dock = DockStyle.Fill,
                    RightToLeft = RightToLeft.No, Margin = new Padding(4,10,4,0), BackColor = Card, ForeColor = Color.White };
                Button browse = Action(Ui.T("تغيير المجلد")), reset = Action(Ui.T("المجلد الافتراضي"));
                location.Controls.Add(path,0,0); location.Controls.Add(browse,1,0); location.Controls.Add(reset,2,0);
                page.Controls.Add(location,0,1);
                var saveBar = Grid(new[] { 170, 105, -100, 130 }, new[] { -100 });
                Button dated = Action(Ui.T("حفظ نسخة مؤرّخة")), saveAs = Action(Ui.T("حفظ باسم"));
                var name = new TextBox { AccessibleName = Ui.T("اسم النسخة"), MaxLength = 160, Dock = DockStyle.Fill,
                    BackColor = Card, ForeColor = Color.White, Margin = new Padding(4,12,4,0) };
                saveBar.Controls.Add(dated,0,0); saveBar.Controls.Add(Caption(Ui.T("اسم النسخة")),1,0);
                saveBar.Controls.Add(name,2,0); saveBar.Controls.Add(saveAs,3,0);
                page.Controls.Add(saveBar,0,2);
                var searchBar = Grid(new[] { 155, -100, 130 }, new[] { -100 });
                var filter = new TextBox { AccessibleName = Ui.T("بحث في ملفات النشرات"), Dock = DockStyle.Fill,
                    BackColor = Card, ForeColor = Color.White, Margin = new Padding(4,11,4,0) };
                var reload = Action(Ui.T("تحديث الملفات"));
                searchBar.Controls.Add(Caption(Ui.T("بحث بالاسم أو التاريخ")),0,0);
                searchBar.Controls.Add(filter,1,0); searchBar.Controls.Add(reload,2,0);
                page.Controls.Add(searchBar,0,3);
                var list = new ListBox { AccessibleName = Ui.T("ملفات النشرات"), Dock = DockStyle.Fill,
                    IntegralHeight = false, BackColor = Card, ForeColor = Color.White, BorderStyle = BorderStyle.FixedSingle,
                    HorizontalScrollbar = true, DisplayMember = "Name" };
                page.Controls.Add(list,0,4);
                var details = Caption("");
                var hint = Caption(Ui.T("تحفظ النسخة كل الأخبار والقوالب الأصلية دون تعديلات المعاينة المؤقتة أو بيانات الاتصال."));
                page.Controls.Add(details,0,5); page.Controls.Add(hint,0,6);
                var commands = Grid(new[] { -100, 240, 135 }, new[] { -100 });
                Button load = Action(Ui.T("فتح المحدد بلا اتصال")), cancel = Action(Ui.T("إغلاق"));
                Accent(load,Signal);
                cancel.DialogResult = DialogResult.Cancel;
                dialog.CancelButton = cancel;
                commands.Controls.Add(Caption(Ui.T("انقر مرتين لفتح الملف في المعاينة فقط.")),0,0);
                commands.Controls.Add(load,1,0); commands.Controls.Add(cancel,2,0);
                page.Controls.Add(commands,0,7);

                string folder = null;
                var files = new List<FileInfo>();
                System.Action controls = delegate {
                    bool canSave = loaded != null && CanSaveLoaded && !Active && !physical;
                    current.Text = loaded == null ? Ui.T("افتح نسخة محلية أو استلم نشرة من مدار لحفظها هنا.") :
                        loaded.Title + Ui.T("   ·   عدد الأخبار ") + loaded.Stories.Count +
                        (canSave ? "" : Ui.T("   ·   لا يمكن حفظ هذه النسخة الآن. تحقّق من حالة الربط وصلاحية الاستلام."));
                    dated.Enabled = name.Enabled = canSave && folder != null;
                    saveAs.Enabled = name.Enabled && !String.IsNullOrWhiteSpace(name.Text);
                    load.Enabled = !Active && !physical && folder != null && list.SelectedItem != null;
                };
                System.Action describe = delegate {
                    var row = list.SelectedItem as FileInfo;
                    details.Text = row == null ? (files.Count == 0 ? Ui.T("لا توجد ملفات في المكتبة.") : Ui.T("لا توجد ملفات مطابقة.")) :
                        Ui.T("آخر تعديل   ") + row.LastWriteTime.ToString("yyyy-MM-dd  HH:mm:ss", CultureInfo.InvariantCulture) +
                        "   ·   " + ((row.Length + 1023) / 1024) + Ui.T(" كيلوبايت   ·   عدد الملفات ") + list.Items.Count;
                    controls();
                };
                System.Action<string> display = delegate(string select) {
                    string query = filter.Text.Trim();
                    list.BeginUpdate();
                    try
                    {
                        list.Items.Clear();
                        foreach (var file in files)
                        {
                            if (file.Name.IndexOf(query, StringComparison.CurrentCultureIgnoreCase) < 0 &&
                                !file.LastWriteTime.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture).Contains(query)) continue;
                            int index = list.Items.Add(file);
                            if (String.Equals(file.FullName, select, StringComparison.OrdinalIgnoreCase)) list.SelectedIndex = index;
                        }
                        if (list.SelectedIndex < 0 && list.Items.Count > 0) list.SelectedIndex = 0;
                    }
                    finally { list.EndUpdate(); }
                    describe();
                };
                System.Action<string> refreshFiles = delegate(string select) {
                    files.Clear();
                    try
                    {
                        folder = LocalLibrary.ReadFolder(devicePath);
                        files = LocalLibrary.ListFiles(folder);
                    }
                    catch
                    {
                        folder = null;
                        hint.Text = Ui.T("تعذّر فتح المجلد. أعد توصيل القرص أو اختر مجلدًا محليًا متاحًا.");
                    }
                    path.Text = folder ?? "";
                    display(select);
                };
                System.Action<string> changeFolder = delegate(string target) {
                    try
                    {
                        LocalLibrary.Remember(devicePath, target);
                        hint.Text = Ui.T("حُفظ اختيار المجلد. بقيت الملفات السابقة في مكانها.");
                        filter.Clear();
                        refreshFiles(null);
                    }
                    catch { hint.Text = Ui.T("تعذّر اعتماد المجلد. اختر مسارًا محليًا قصيرًا ومتاحًا دون روابط أو أقراص شبكة."); }
                };
                browse.Click += delegate {
                    using (var picker = new FolderBrowserDialog { Description = Ui.T("اختر مجلدًا محليًا لحفظ النشرات"),
                        SelectedPath = folder ?? "", ShowNewFolderButton = true })
                        if (picker.ShowDialog(dialog) == DialogResult.OK) changeFolder(picker.SelectedPath);
                };
                reset.Click += delegate {
                    try { changeFolder(LocalLibrary.DefaultFolder(devicePath)); }
                    catch { hint.Text = Ui.T("تعذّر فتح المجلد الافتراضي. تحقّق من صلاحية الكتابة."); }
                };
                System.Action<bool> save = delegate(bool named) {
                    var source = loaded;
                    if (folder == null || source == null) return;
                    try
                    {
                        string saved = LocalLibrary.Save(folder,source,DateTime.Now,named ? name.Text : null,
                            delegate { return !Active && !physical && loaded == source && CanSaveLoaded; });
                        hint.Text = Ui.T("حُفظت نسخة محلية مستقلة باسم ") + Path.GetFileName(saved);
                        filter.Clear();
                        refreshFiles(saved);
                    }
                    catch (LocalLibrary.DuplicateNameException) { hint.Text = Ui.T("هذا الاسم مستخدم. اختر اسمًا آخر أو احفظ نسخة مؤرّخة."); }
                    catch (InvalidOperationException) { hint.Text = Ui.T("تغيّرت حالة النشرة. راجع الاستلام قبل الحفظ."); }
                    catch (InvalidDataException) { hint.Text = Ui.T("تحقّق من سلامة النشرة واكتب اسمًا قصيرًا دون مسار أو رموز خاصة."); }
                    catch { hint.Text = Ui.T("تعذّر حفظ النسخة. تحقّق من أذونات الكتابة والمساحة المتوفرة."); }
                    controls();
                };
                System.Action openSelected = delegate {
                    var row = list.SelectedItem as FileInfo;
                    if (row == null || folder == null || Active || physical) return;
                    try
                    {
                        var snapshot = LocalLibrary.Open(folder, row.Name);
                        if ((session != null || (loaded != null && !loaded.FromFile) || invalidField) &&
                            MessageBox.Show(dialog, Ui.T("فتح قائمة محلية ينهي متابعة الوارد ويلغي أي حقل غير صالح. تبقى تعديلات القوائم المحلية السليمة عند التبديل. هل تريد المتابعة؟"),
                                Ui.T("فتح نسخة بلا اتصال"), MessageBoxButtons.YesNo, MessageBoxIcon.Question,
                                MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
                        if (Active || physical) return;
                        LoadShow(snapshot);
                        status.Text = Ui.T("نسخة محلية بلا اتصال · راجع الترتيب والنصوص قبل التشغيل.");
                        dialog.DialogResult = DialogResult.OK;
                    }
                    catch { hint.Text = Ui.T("تعذّر فتح النسخة. تحقّق من وجود الملف وسلامته ثم حدّث القائمة."); }
                };
                dated.Click += delegate { save(false); };
                saveAs.Click += delegate { save(true); };
                name.TextChanged += delegate { controls(); };
                reload.Click += delegate { hint.Text = Ui.T("حُدّثت قائمة الملفات المحلية."); refreshFiles(null); };
                filter.TextChanged += delegate { display(null); };
                list.SelectedIndexChanged += delegate { describe(); };
                list.MouseDoubleClick += delegate(object sender, MouseEventArgs ev) {
                    if (ev.Button == MouseButtons.Left && list.IndexFromPoint(ev.Location) >= 0) openSelected();
                };
                list.KeyDown += delegate(object sender, KeyEventArgs ev) {
                    if (ev.KeyCode == Keys.Enter) { ev.SuppressKeyPress = true; openSelected(); }
                };
                load.Click += delegate { openSelected(); };
                check.Tick += delegate { controls(); };
                refreshFiles(null);
                check.Start();
                dialog.ShowDialog(this);
            }
        }
    }
}
