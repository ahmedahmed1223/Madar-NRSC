using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Madar Studio Manager")]
[assembly: AssemblyProduct("Madar Studio Manager")]
[assembly: AssemblyCompany("Madar")]
[assembly: AssemblyVersion(MadarStudioSetup.Setup.ManagerVersion + ".0")]
[assembly: AssemblyFileVersion(MadarStudioSetup.Setup.ManagerVersion + ".0")]

namespace MadarStudioSetup
{
    internal sealed class Setup : Form
    {
        internal const string ManagerVersion = "10.11.1";
        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new Setup(args));
        }

        private static readonly Color Ink = Color.FromArgb(20, 32, 51);
        private static readonly Color Aqua = Color.FromArgb(95, 225, 203);
        private readonly Button language = new Button(), start = new Button(), close = new Button();
        private readonly Label intro = new Label(), info = new Label(), remove = new Label();
        private readonly TextBox status = new TextBox { Dock = DockStyle.Fill, BackColor = Ink, ReadOnly = true,
            Multiline = true, ScrollBars = ScrollBars.Vertical, BorderStyle = BorderStyle.None };
        private readonly CheckBox online = new CheckBox();
        private readonly ComboBox mode = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Dock = DockStyle.Fill };
        private readonly TextBox location = new TextBox { Dock = DockStyle.Fill, RightToLeft = RightToLeft.No };
        private Operation operation;
        private readonly CheckBox[] choices = { new CheckBox(), new CheckBox(), new CheckBox() };
        private readonly Button check = new Button { Name = "CheckUpdates" };
        private readonly Button help = new Button { Name = "ManagerHelp" };
        private readonly ProgressBar meter = new ProgressBar();
        private bool english;
        private Install running;
        private string T(string ar, string en) { return english ? en : ar; }

        internal Setup(params string[] args)
        {
            Text = "Madar Studio Manager  ·  " + ManagerVersion;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96, 96);
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(765, 725);
            MinimumSize = new Size(560, 390);
            BackColor = Ink;
            ForeColor = Color.White;
            Font = new Font("Segoe UI", 11f);
            var view = new Panel { Dock = DockStyle.Fill, AutoScroll = true };
            var grid = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 1,
                Padding = new Padding(22, 16, 22, 10) };
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            view.Controls.Add(grid);
            Controls.Add(view);
            var title = new Label { Text = "Madar Studio Manager   " + ManagerVersion, Dock = DockStyle.Fill,
                Font = new Font(Font.FontFamily, 14, FontStyle.Bold), ForeColor = Aqua, TextAlign = ContentAlignment.MiddleLeft };
            var head = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 3 };
            head.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            head.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 130));
            head.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 116));
            head.Controls.Add(title, 0, 0);
            head.Controls.Add(help, 1, 0);
            head.Controls.Add(language, 2, 0);
            help.Click += delegate { QuickHelp(); };
            HelpRequested += delegate(object sender, HelpEventArgs e) { e.Handled = true; QuickHelp(); };
            foreach (var button in new[] { start, close, language, check, help })
            {
                button.Dock = DockStyle.Fill;
                button.FlatStyle = FlatStyle.Flat;
                button.FlatAppearance.BorderColor = Color.SlateGray;
                button.BackColor = Color.FromArgb(38, 54, 77);
            }
            start.BackColor = Aqua;
            start.ForeColor = Ink;
            start.Font = new Font(Font, FontStyle.Bold);
            foreach (var label in new[] { intro, info, remove })
            {
                label.Dock = DockStyle.Fill;
                label.TextAlign = ContentAlignment.MiddleLeft;
            }
            foreach (var choice in choices)
            {
                choice.Checked = true;
                choice.Dock = DockStyle.Fill;
                choice.Padding = new Padding(10, 0, 10, 0);
                choice.BackColor = Color.FromArgb(31, 48, 71);
                choice.CheckedChanged += delegate { start.Enabled = Array.Exists(choices, c => c.Checked); };
            }
            online.Dock = DockStyle.Fill;
            remove.ForeColor = info.ForeColor = Color.FromArgb(196, 209, 228);
            meter.Dock = DockStyle.Fill;
            var actions = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2 };
            actions.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 66));
            actions.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 34));
            actions.Controls.Add(start, 0, 0);
            actions.Controls.Add(close, 1, 0);
            Action<Control, int> row = (control, height) => {
                grid.RowStyles.Add(new RowStyle(SizeType.Absolute, height));
                grid.Controls.Add(control, 0, grid.RowCount++);
            };
            row(head, 56);
            row(intro, 44);
            row(mode, 42);
            row(location, 42);
            location.Text = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Madar Studio", Package.Version);
            mode.SelectedIndexChanged += delegate { online.Checked = false; RefreshPackages(); };
            location.TextChanged += delegate { RefreshPackages(); };
            foreach (var choice in choices) row(choice, 46);
            row(check, 46);
            row(online, 42);
            row(info, 58);
            row(remove, 68);
            row(meter, 19);
            row(status, 77);
            row(actions, 58);
            language.Click += delegate { ChangeLanguage(!english); };
            close.Click += delegate {
                if (running == null) Close();
                else { running.Cancel = true; close.Enabled = false; }
            };
            FormClosing += delegate(object sender, FormClosingEventArgs e) {
                if (running != null) { running.Cancel = true; e.Cancel = true; }
            };
            start.Click += delegate { BeginInstall(false); };
            check.Click += delegate { BeginInstall(true); };
            CancelButton = close;
            ChangeLanguage(false);
            if (args.Length == 2 && args[0] == "--remove" && Array.Exists(Package.All, p => p.App == args[1]))
            {
                location.Text = Application.StartupPath;
                mode.SelectedIndex = (int)Operation.Remove;
                for (int i = 0; i < choices.Length; i++) choices[i].Checked = Package.All[i].App == args[1];
            }
        }

        private void QuickHelp()
        {
            MessageBox.Show(this, String.Join(Environment.NewLine + Environment.NewLine, new[] {
                T("اختر البرامج ومجلدًا محليًا مخصصًا. لتسجيل نسخة قديمة غير معروفة اختر «تثبيت المحدد» في مجلدها الأصلي مع ملف ZIP الأصلي.",
                    "Select apps and a dedicated local folder. To adopt an unknown legacy install, choose Install in its original folder using the original ZIP."),
                T("إصدار المدير مستقل عن كل برنامج. «الخادم» هو إصدار اختبار الحزمة. يتحقق المدير محليًا عند الفتح، ولا يتصل بالإنترنت إلا بطلبك.",
                    "Each app has its own version. Server is the tested baseline. Opening checks locally. Network checks and downloads require your action."),
                T("للعمل دون اتصال ضع كل ملف ZIP أصلي داخل مجلد برقم الإصدار بجوار المدير. يلزم الملف السابق أيضًا للاستعادة.",
                    "Offline, put original ZIPs in version-named folders beside the manager. Retain the previous ZIP for recovery."),
                T("يخزّن «تجهيز التحديثات فقط» الحزمتين الحالية والجديدة بعد التحقّق منهما. لتطبيقهما لاحقًا أغلق البرنامج واختر «تحديث المحدد».",
                    "Prepare updates only verifies and saves the current and new ZIPs. Later, exit the app and choose Update selected."),
                T("اخرج من شريط المهام قبل التحديث. بعد الانقطاع اختر الإصلاح وراجع النسخة المثبتة. الإزالة تحفظ الملفات في ‎.previous للاستعادة ولا تحذف الإعدادات الشخصية.",
                    "Exit from the tray before updating. After an interruption choose Repair and review the installed version. Remove keeps files in .previous for Restore and preserves personal settings.")
            }), Text, MessageBoxButtons.OK, MessageBoxIcon.Information, MessageBoxDefaultButton.Button1,
                english ? 0 : MessageBoxOptions.RightAlign | MessageBoxOptions.RtlReading);
        }

        internal void ChangeLanguage(bool en)
        {
            english = en;
            RightToLeft = en ? RightToLeft.No : RightToLeft.Yes;
            RightToLeftLayout = !en;
            language.Text = en ? "العربية" : "English";
            help.Text = T("مساعدة (F1)", "Help (F1)");
            intro.Text = location.AccessibleName = T("اختر العملية واكتب مجلد التثبيت على قرص محلي. تدعم المسارات العربية.",
                "Choose an action and enter a local installation folder. Arabic paths are supported.");
            mode.AccessibleName = T("العملية", "Action");
            int index = Math.Max(0, mode.SelectedIndex);
            mode.Items.Clear();
            mode.Items.AddRange(new string[] { T("تثبيت المحدد", "Install selected"), T("تحديث المحدد", "Update selected"),
                T("إصلاح المحدد", "Repair selected"), T("استعادة السابق", "Restore previous"), T("إزالة المحدد", "Remove selected"),
                T("تجهيز التحديثات فقط", "Prepare updates only") });
            mode.SelectedIndex = index;
            check.Text = T("تحقّق من توفر التحديثات على GitHub دون تثبيت", "Check GitHub for approved updates without installing");
            online.Text = T("السماح بتنزيل الحزم الناقصة من GitHub لهذه العملية فقط", "Allow downloads of missing ZIPs from GitHub for this operation only");
            remove.Text = T("اخرج من التطبيقات من شريط المهام أولاً. يحتفظ المدير بالمجلد السابق بجوار التطبيق مع اللاحقة ‎.previous للاستعادة.",
                "Exit apps from the tray first. The previous folder stays beside the app with a .previous suffix for recovery.");
            RefreshPackages();
            close.Text = T("إغلاق", "Close");
            meter.AccessibleName = T("تقدّم التثبيت", "Installation progress");
            status.AccessibleName = T("نتائج العملية", "Operation results");
            status.Text = T("لن تُشغّل التطبيقات بعد التثبيت.", "Setup will leave the installed apps closed.");
            status.ForeColor = Aqua;
        }

        private Install Manager(bool download)
        {
            string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs, Environment.SpecialFolderOption.DoNotVerify);
            if (String.IsNullOrEmpty(programs)) throw Install.Conflict();
            return new Install(Application.StartupPath, location.Text, programs, download, true);
        }

        private void RefreshPackages()
        {
            if (mode.SelectedIndex < 0) return;
            start.Text = mode.Text;
            info.Text = mode.SelectedIndex == (int)Operation.Prepare
                ? T("يحفظ المدير الحزمة الحالية والتحديث بعد التحقّق من الحجم والبصمة، دون تثبيت أو إغلاق التطبيق.",
                    "Verify and save the current and updated ZIPs without installing or closing the app.")
                : T("للعمل دون إنترنت ضع ملفات ZIP الأصلية بجوار المثبّت. يتحقق المدير من الحجم والبصمة قبل التثبيت.",
                    "Offline setup uses original ZIPs beside the manager. Size and SHA-256 are verified before extraction.");
            for (int i = 0; i < choices.Length; ++i)
            {
                var p = PackageCatalog.Default.Latest(Package.All[i]);
                string current;
                try
                {
                    var manager = Manager(false);
                    current = Install.Exists(Path.Combine(manager.Root, p.App) + ".switching", true)
                        ? T("يلزم الاسترداد بالإصلاح", "repair to recover")
                        : manager.Installed(p) ?? T("غير مثبت", "not installed");
                }
                catch (Exception) { current = T("غير معروف", "unknown"); }
                choices[i].Text = "Madar " + p.App + "    ·    " + T("المثبت ", "Installed ") + current +
                    "    ·    " + T("المعتمد ", "Approved ") + p.ClientVersion + "    ·    " +
                    T("خادم الاختبار ", "Tested server ") + p.ServerBaseline;
            }
        }

        private void BeginInstall(bool checking)
        {
            var selected = new List<Package>();
            for (int i = 0; i < choices.Length; i++) if (choices[i].Checked) selected.Add(PackageCatalog.Default.Latest(Package.All[i]));
            if (running != null || selected.Count == 0) return;
            operation = (Operation)mode.SelectedIndex;
            if (!checking && operation != Operation.Install && MessageBox.Show(this, start.Text + Environment.NewLine +
                String.Join(", ", selected.ConvertAll(p => p.App)) + Environment.NewLine + location.Text +
                (operation == Operation.Prepare ? Environment.NewLine + info.Text :
                operation == Operation.Update && online.Checked ? Environment.NewLine +
                    T("سيُفحص كل تحديث متاح ويُنزّل ويُطبّق إذا كان التطبيق مغلقًا.",
                        "Check, download and apply eligible updates to closed apps.") : ""),
                Text, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            try { running = Manager(checking || online.Checked); }
            catch (Exception) { status.Text = T("تحقّق من مسار التثبيت المحلي.", "Check the local installation path."); return; }
            if (!checking && operation != Operation.Prepare)
                running.Register = (p, installed) => running.RegisterWindows(p, installed);
            online.Checked = false;
            mode.Enabled = location.Enabled = check.Enabled = false;
            language.Enabled = start.Enabled = online.Enabled = false;
            foreach (var c in choices) c.Enabled = false;
            close.Text = T("إلغاء", "Cancel");
            meter.Value = 0;
            status.ForeColor = Aqua;
            var thread = new Thread(new ThreadStart(delegate { ProcessPackages(selected, checking); }));
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
        }

        internal string RunBatch(Install manager, IList<Package> selected, Operation action, bool checking,
            Action<Package, int> progress, out bool warning)
        {
            var results = new List<string>();
            warning = false;
            bool independent = checking || action == Operation.Update || action == Operation.Prepare;
            foreach (var package in selected)
            {
                int prior = results.Count;
                string prefix = "Madar " + package.App + " · ";
                manager.Progress = value => progress(package, (prior * 100 + value) / selected.Count);
                manager.Progress(0);
                try
                {
                    if (manager.Cancel) throw new OperationCanceledException();
                    string state;
                    if (independent && !manager.NeedsUpdate(package))
                        state = T("لا يتوفر تحديث لهذا البرنامج.", "No eligible upgrade for this app.");
                    else if (checking || action == Operation.Update)
                    {
                        if (manager.UpdateAvailable(package, !checking))
                            state = (checking ? T("متوفر حسب الحجم فقط ", "Available by size only ") :
                                T("تم التحديث إلى ", "Updated to ")) + package.ClientVersion;
                        else
                        {
                            warning = true;
                            state = T("تعذّر التحقّق من التوفر. استخدم الحزمة الأصلية أو أعد المحاولة.",
                                "Availability unknown. Use the original ZIP or retry.");
                        }
                    }
                    else
                    {
                        manager.Manage(package, action);
                        if (action == Operation.Prepare)
                            state = T("تم التجهيز دون تثبيت ", "Prepared without installing ") + package.ClientVersion;
                        else if (action == Operation.Remove)
                            state = T("أُزيل البرنامج وحُفظ مجلده السابق.", "Removed. Previous folder retained.");
                        else state = T("المثبّت ", "Installed ") + manager.Installed(package);
                    }
                    results.Add(prefix + state);
                    manager.Progress(100);
                    continue;
                }
                catch (OperationCanceledException)
                {
                    warning = true;
                    results.Add(prefix + T("أُلغيت العملية.", "Operation cancelled."));
                    break;
                }
                catch (InstallFailure ex) { results.Add(prefix + T(ex.Arabic, ex.Message)); }
                catch (WebException) { results.Add(prefix + T("تعذّر التنزيل. تحقّق من الاتصال أو استخدم ملف ZIP محليًا.",
                    "Download failed. Check connectivity or use the local ZIP.")); }
                catch (Exception) { results.Add(prefix + T("تحقّق من مساحة القرص وأذونات المجلد والاختصارات ثم أعد المحاولة.",
                    "Check free space, folder permissions and Start shortcuts, then retry.")); }
                warning = true;
                if (!independent) break;
            }
            return String.Join(Environment.NewLine, results);
        }

        private void ProcessPackages(List<Package> selected, bool checking)
        {
            bool warning;
            string result = RunBatch(running, selected, operation, checking, (package, value) => BeginInvoke((Action)delegate {
                meter.Value = value;
                status.Text = package.Archive + "    " + value + "%";
            }), out warning);
            BeginInvoke((Action)delegate {
                running = null;
                mode.Enabled = location.Enabled = check.Enabled = true;
                RefreshPackages();
                language.Enabled = start.Enabled = close.Enabled = online.Enabled = true;
                foreach (var c in choices) c.Enabled = true;
                close.Text = T("إغلاق", "Close");
                if (warning) status.ForeColor = Color.FromArgb(255, 194, 133);
                status.Text = result;
                close.Focus();
            });
        }
    }
}
