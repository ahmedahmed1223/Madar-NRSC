using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace MadarGraphics
{
    internal static class NamedPresetChecks
    {
        internal static void Run()
        {
            bool original = Ui.English;
            string folder = Path.Combine(Path.GetTempPath(), "Madar-Presets-" + Guid.NewGuid().ToString("N"));
            string profile = Path.Combine(folder, "device.dpapi");
            Directory.CreateDirectory(folder);
            try {
                Ui.English = false;
                ControlWindow.CheckWorkspaceGuards(profile);
                ControlWindow.CheckNamedPresets(profile);
                SafetyChecks.Assert(!File.Exists(profile), "Workspace changes wrote a device profile.");
            } finally {
                Ui.English = original;
                Directory.Delete(folder, true);
            }
            Console.WriteLine("PASS hidden named layouts, update, cancel, default, restart, delete and factory reset");
        }
    }

    public sealed partial class ControlWindow
    {
        private static ControlWindow PresetWindow(string path)
        {
            var window = new ControlWindow(path) { ShowInTaskbar = false, Opacity = 0 };
            window.Show();
            window.Size = new Size(1366, 768);
            Application.DoEvents();
            return window;
        }

        private void CheckWorkspace(int height, int width, int share, int background, bool locked, bool guides, bool left)
        {
            SafetyChecks.Assert(body.RowStyles[3].Height == height && pair.ColumnStyles[0].Width == width &&
                queueShare == share && backdrop == background && splitLocked == locked && safeGuide == guides && flipped == left,
                "Workspace did not match the expected monitor sizes, queue width, background, lock, guides or side.");
            SafetyChecks.Assert(!Active && !physical && feed == null && output == null && screens.SelectedIndex == 0,
                "A layout activated playback or changed the local output destination.");
        }

        private static void PresetClick(Form dialog, string text)
        {
            var button = FindControl(dialog, c => c is Button && c.Text == text) as Button;
            SafetyChecks.Assert(button != null && button.Visible && button.Enabled, "Unavailable layout action " + text);
            button.PerformClick();
        }

        private void PresetDialog(System.Action<Form, ComboBox> visit)
        {
            ExerciseDialog(() => layoutButton.PerformClick(), dialog => {
                dialog.Opacity = 0;
                dialog.ShowInTaskbar = false;
                var names = FindControl(dialog, c => c is ComboBox && c.AccessibleName == "اسم التخطيط") as ComboBox;
                SafetyChecks.Assert(names != null && names.Enabled && names.Visible && names.DropDownStyle != ComboBoxStyle.DropDownList,
                    "An operator cannot enter a layout name.");
                visit(dialog, names);
            });
        }

        private static void SelectPreset(ComboBox names, string name)
        {
            int index = names.FindStringExact(name);
            SafetyChecks.Assert(index >= 0, "Missing named layout " + name);
            names.SelectedIndex = index;
        }

        private void CheckLayoutReadOnly()
        {
            ExerciseDialog(() => layoutButton.PerformClick(), dialog => {
                foreach (string text in new[] { "حفظ باسم", "حذف", "تعيين افتراضي", "حفظ التخطيط" }) {
                    var button = FindControl(dialog, c => c is Button && c.Text == text);
                    SafetyChecks.Assert(button != null && !button.Enabled, "Failed read still allows " + text);
                }
                PresetClick(dialog, "قائمة أكبر");
                PresetClick(dialog, "إلغاء");
            });
        }

        internal static void CheckWorkspaceGuards(string path)
        {
            const string saved = "{\"Studio\":\"42,50\"}";
            string store = Path.Combine(Path.GetDirectoryName(path), "layout-presets-v1.json");
            string start = Path.Combine(Path.GetDirectoryName(path), "layout-v1.txt");
            using (var w = PresetWindow(path)) {
                w.PresetDialog((dialog, names) => {
                    names.Text = "News";
                    File.WriteAllText(store, saved);
                    PresetClick(dialog, "حفظ باسم");
                    SafetyChecks.Assert(File.ReadAllText(store) == saved, "A layout file that reappeared was overwritten.");
                    PresetClick(dialog, "إلغاء");
                });
                File.WriteAllText(start, "63,50");
                w.PresetDialog((dialog, names) => {
                    SelectPreset(names, "Studio");
                    File.WriteAllText(start, "preset:Studio");
                    PresetClick(dialog, "حذف");
                    SafetyChecks.Assert(File.ReadAllText(store) == saved, "A newly assigned default was deleted.");
                    PresetClick(dialog, "إلغاء");
                });
                w.PresetDialog((dialog, names) => {
                    File.WriteAllText(store, "{invalid");
                    PresetClick(dialog, "حفظ التخطيط");
                    SafetyChecks.Assert(dialog.DialogResult != DialogResult.OK && File.ReadAllText(start) == "preset:Studio",
                        "Saving a stale workspace overwrote the default.");
                    PresetClick(dialog, "إلغاء");
                });
                w.CheckLayoutReadOnly();
                File.WriteAllText(store, saved);
                foreach (string invalid in new[] { "bad", "preset:Missing" }) {
                    File.WriteAllText(start, invalid);
                    w.CheckLayoutReadOnly();
                }
                File.WriteAllText(start, "preset:Studio");
                using (File.Open(start, FileMode.Open, FileAccess.Read, FileShare.None)) w.CheckLayoutReadOnly();
            }
            ControlWindow recovered;
            using (File.Open(store, FileMode.Open, FileAccess.Read, FileShare.None))
                recovered = PresetWindow(path);
            using (var w = recovered) {
                w.CheckWorkspace(63, 50, 31, 0, false, false, false);
                using (File.Open(store, FileMode.Open, FileAccess.Read, FileShare.None)) w.CheckLayoutReadOnly();
                w.PresetDialog((dialog, names) => {
                    SafetyChecks.Assert(names.Text == "", "The default was selected for update despite a different workspace.");
                    SelectPreset(names, "Studio");
                    PresetClick(dialog, "تطبيق");
                    w.CheckWorkspace(42, 50, 31, 0, false, false, false);
                    PresetClick(dialog, "إلغاء");
                });
            }
            SafetyChecks.Assert(File.ReadAllText(start) == "preset:Studio" && File.ReadAllText(store) == saved,
                "A guarded write unexpectedly changed a layout file.");
            File.Delete(store);
            File.Delete(start);
            Console.WriteLine("PASS locked, corrupt, recovered and externally changed layout files stay intact");
        }

        internal static void CheckNamedPresets(string path)
        {
            const string first = "نشرة المساء", second = "Studio 2";
            string store = Path.Combine(Path.GetDirectoryName(path), "layout-presets-v1.json");
            using (var w = PresetWindow(path)) {
                w.CheckWorkspace(63, 50, 31, 0, false, false, false);
                w.PresetDialog((dialog, names) => {
                    PresetClick(dialog, "معاينة أكبر");
                    ((TrackBar)FindControl(dialog, c => c is TrackBar && c.AccessibleName == "عرض قائمة التشغيل")).Value = 35;
                    ((ComboBox)FindControl(dialog, c => c is ComboBox && c.AccessibleName == "خلفية المعاينة")).SelectedIndex = 3;
                    foreach (string text in new[] { "حدود أمان النص", "القائمة جهة اليسار", "قفل الفواصل" })
                        ((CheckBox)FindControl(dialog, c => c is CheckBox && c.Text == text)).Checked = true;
                    names.Text = first;
                    PresetClick(dialog, "حفظ باسم");
                    PresetClick(dialog, "استعادة الافتراضي");
                    names.SelectedIndex = -1;
                    names.Text = second;
                    PresetClick(dialog, "حفظ باسم");
                    SelectPreset(names, second);
                    int count = names.Items.Count;
                    PresetClick(dialog, "قائمة أكبر");
                    PresetClick(dialog, "حفظ باسم");
                    SafetyChecks.Assert(names.Items.Count == count, "Updating a named layout made a duplicate.");
                    SelectPreset(names, first);
                    PresetClick(dialog, "تطبيق");
                    w.CheckWorkspace(66, 38, 35, 3, true, true, true);
                    PresetClick(dialog, "إلغاء");
                });
                w.CheckWorkspace(63, 50, 31, 0, false, false, false);
                SafetyChecks.Assert(File.Exists(store), "Explicitly saved layouts were not persisted.");
            }
            using (var w = PresetWindow(path)) {
                w.CheckWorkspace(63, 50, 31, 0, false, false, false);
                w.PresetDialog((dialog, names) => {
                    SelectPreset(names, second);
                    PresetClick(dialog, "تطبيق");
                    w.CheckWorkspace(42, 50, 31, 0, false, false, false);
                    SelectPreset(names, first);
                    PresetClick(dialog, "تعيين افتراضي");
                    SafetyChecks.Assert(dialog.DialogResult == DialogResult.OK, "Assigning the default did not save it.");
                });
                w.CheckWorkspace(66, 38, 35, 3, true, true, true);
            }
            using (var w = PresetWindow(path)) {
                w.CheckWorkspace(66, 38, 35, 3, true, true, true);
                w.PresetDialog((dialog, names) => {
                    SelectPreset(names, first);
                    var remove = FindControl(dialog, c => c is Button && c.Text == "حذف") as Button;
                    SafetyChecks.Assert(remove != null, "Layout delete action missing.");
                    if (remove.Enabled) remove.PerformClick();
                    SelectPreset(names, first);
                    SelectPreset(names, second);
                    PresetClick(dialog, "حذف");
                    SafetyChecks.Assert(names.FindStringExact(second) < 0, "Deleted layout remains available.");
                    PresetClick(dialog, "استعادة الافتراضي");
                    PresetClick(dialog, "حفظ التخطيط");
                });
                w.CheckWorkspace(63, 50, 31, 0, false, false, false);
            }
            using (var w = PresetWindow(path)) {
                w.CheckWorkspace(63, 50, 31, 0, false, false, false);
                w.PresetDialog((dialog, names) => {
                    SelectPreset(names, first);
                    SafetyChecks.Assert(names.FindStringExact(second) < 0, "Deletion did not survive a restart.");
                    PresetClick(dialog, "تعيين افتراضي");
                });
            }
            File.WriteAllText(store, "{invalid");
            using (var w = PresetWindow(path)) {
                w.CheckWorkspace(63, 50, 31, 0, false, false, false);
                SafetyChecks.Assert(File.ReadAllText(store) == "{invalid", "Startup overwrote unreadable layout data.");
            }
        }
    }
}
