using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Madar Studio Setup")]
[assembly: AssemblyCompany("Madar")]
[assembly: AssemblyVersion(MadarStudioSetup.Package.Version + ".0")]
[assembly: AssemblyFileVersion(MadarStudioSetup.Package.Version + ".0")]

namespace MadarStudioSetup
{
    internal sealed class Setup : Form
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new Setup());
        }

        private static readonly Color Ink = Color.FromArgb(20, 32, 51);
        private static readonly Color Aqua = Color.FromArgb(95, 225, 203);
        private readonly Button language = new Button(), start = new Button(), close = new Button();
        private readonly Label intro = new Label(), info = new Label(), remove = new Label(), status = new Label();
        private readonly CheckBox online = new CheckBox { Checked = true };
        private readonly CheckBox[] choices = { new CheckBox(), new CheckBox(), new CheckBox() };
        private readonly ProgressBar meter = new ProgressBar();
        private bool english;
        private Install running;
        private string T(string ar, string en) { return english ? en : ar; }

        internal Setup()
        {
            Text = "Madar Studio Setup  ·  " + Package.Version;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96, 96);
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(690, 596);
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
            var title = new Label { Text = "Madar Studio   " + Package.Version, Dock = DockStyle.Fill,
                Font = new Font(Font.FontFamily, 17, FontStyle.Bold), ForeColor = Aqua, TextAlign = ContentAlignment.MiddleLeft };
            var head = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2 };
            head.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            head.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 116));
            head.Controls.Add(title, 0, 0);
            head.Controls.Add(language, 1, 0);
            foreach (var button in new[] { start, close, language })
            {
                button.Dock = DockStyle.Fill;
                button.FlatStyle = FlatStyle.Flat;
                button.FlatAppearance.BorderColor = Color.SlateGray;
                button.BackColor = Color.FromArgb(38, 54, 77);
            }
            start.BackColor = Aqua;
            start.ForeColor = Ink;
            start.Font = new Font(Font, FontStyle.Bold);
            foreach (var label in new[] { intro, info, remove, status })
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
            foreach (var choice in choices) row(choice, 46);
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
            start.Click += delegate { BeginInstall(); };
            CancelButton = close;
            ChangeLanguage(false);
        }

        internal void ChangeLanguage(bool en)
        {
            english = en;
            RightToLeft = en ? RightToLeft.No : RightToLeft.Yes;
            RightToLeftLayout = !en;
            language.Text = en ? "العربية" : "English";
            intro.Text = T("اختر تطبيقات حسابك. ستجدها في «ابدأ» ضمن Madar Studio " + Package.Version,
                "Choose apps for this user. Find them in Start under Madar Studio " + Package.Version + ".");
            choices[0].Text = T("تشغيل الفيديو  ·  Madar Playout", "Madar Playout  ·  Video playback");
            choices[1].Text = T("كنترول الجرافيك والمحرّر  ·  Madar Graphics + OGraf", "Madar Graphics + OGraf  ·  Controller and editor");
            choices[2].Text = T("الملقّن  ·  Madar Prompter", "Madar Prompter  ·  Presenter scripts");
            online.Text = T("تنزيل الحزم الناقصة من GitHub عند الضغط على «تثبيت»",
                "Download missing ZIPs from GitHub when I click Install");
            info.Text = T("دون إنترنت، ضع حزم ZIP الأصلية بجوار المثبّت. سنفحصها قبل فكّها.",
                "For offline setup, put original release ZIPs beside this file. Each archive is verified before extraction.");
            remove.Text = T("للإزالة، أغلق التطبيق واحذف اختصاراته ومجلّده فقط. تبقى إعداداتك محفوظة.",
                "To remove an app, close it and delete its Start shortcuts and its own folder below. Your settings remain.") +
                Environment.NewLine + "\u200e" + @"%LOCALAPPDATA%\Programs\Madar Studio\" + Package.Version;
            start.Text = T("تثبيت المحدد", "Install selected");
            close.Text = T("إغلاق", "Close");
            meter.AccessibleName = T("تقدّم التثبيت", "Installation progress");
            status.Text = T("لن تُشغّل التطبيقات بعد التثبيت.", "Setup will leave the installed apps closed.");
            status.ForeColor = Aqua;
        }

        private void BeginInstall()
        {
            var selected = new List<Package>();
            for (int i = 0; i < choices.Length; i++) if (choices[i].Checked) selected.Add(Package.All[i]);
            if (running != null || selected.Count == 0) return;
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs, Environment.SpecialFolderOption.DoNotVerify);
            if (String.IsNullOrEmpty(local) || String.IsNullOrEmpty(programs))
            {
                status.Text = T("تعذّر الوصول إلى مجلدات المستخدم.", "Windows user folders are unavailable.");
                return;
            }
            running = new Install(Application.StartupPath, local, programs, online.Checked);
            language.Enabled = start.Enabled = online.Enabled = false;
            foreach (var c in choices) c.Enabled = false;
            close.Text = T("إلغاء", "Cancel");
            meter.Value = 0;
            status.ForeColor = Aqua;
            var thread = new Thread(new ThreadStart(delegate { ProcessPackages(selected); }));
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
        }

        private void ProcessPackages(List<Package> selected)
        {
            int completed = 0;
            string result = T("اكتمل التثبيت. افتح التطبيقات من قائمة ابدأ.", "Installed. Open your apps from Start.");
            try
            {
                foreach (var package in selected)
                {
                    int prior = completed;
                    running.Progress = value => BeginInvoke((Action)delegate {
                        meter.Value = (prior * 100 + value) / selected.Count;
                        status.Text = package.Archive + "    " + value + "%";
                    });
                    running.Progress(0);
                    running.Run(package);
                    completed++;
                }
            }
            catch (InstallFailure ex) { result = T(ex.Arabic, ex.Message); }
            catch (OperationCanceledException) { result = T("أُلغي التثبيت.", "Installation cancelled."); }
            catch (WebException) { result = T("تعذّر التنزيل. تحقّق من الاتصال أو استخدم ملف ZIP محليًا.",
                "Download failed. Check connectivity or use the local ZIP."); }
            catch (Exception) { result = T("تحقّق من مساحة القرص وأذونات المجلد والاختصارات ثم أعد المحاولة.",
                "Check free space, folder permissions and Start shortcuts, then retry."); }
            BeginInvoke((Action)delegate {
                running = null;
                language.Enabled = start.Enabled = close.Enabled = online.Enabled = true;
                foreach (var c in choices) c.Enabled = true;
                close.Text = T("إغلاق", "Close");
                if (completed != selected.Count)
                {
                    result = selected[completed].Archive + "   (" + completed + "/" + selected.Count + ")" +
                        Environment.NewLine + result;
                    status.ForeColor = Color.FromArgb(255, 194, 133);
                }
                status.Text = result;
                close.Focus();
            });
        }
    }
}
