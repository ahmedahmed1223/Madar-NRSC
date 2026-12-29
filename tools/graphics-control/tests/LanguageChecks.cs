using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Windows.Forms;

namespace MadarGraphics
{
    internal static class LanguageChecks
    {
        internal static void Run(string sample)
        {
            bool original = Ui.English;
            string folder = Path.Combine(Path.GetTempPath(), "Madar-Language-" + Guid.NewGuid().ToString("N"));
            string profile = Path.Combine(folder, "device.dpapi");
            string prefs = Path.Combine(folder, "operator-v1.txt");
            Directory.CreateDirectory(folder);
            try {
                Ui.English = false;
                SafetyChecks.Assert(!OperatorPreferences.Read(profile).English, "Fresh profile must default to Arabic.");
                File.WriteAllText(prefs, "1,0,0,0,4,5,6,7,0,2,1");
                var previous = OperatorPreferences.Read(profile);
                SafetyChecks.Assert(!previous.English && previous.Close == 1 && previous.ConfirmSingle && previous.Headline == 2,
                    "An older Arabic profile lost its settings.");
                using (var window = new ControlWindow(profile) { Opacity = 0, ShowInTaskbar = false }) {
                    window.Show();
                    window.Size = new Size(1366, 768);
                    window.ExerciseLanguage(Show.Parse(File.ReadAllText(sample)));
                }
                var saved = OperatorPreferences.Read(profile);
                SafetyChecks.Assert(saved.English && saved.Close == 1 && saved.ConfirmSingle && saved.Headline == 2,
                    "Saving English did not retain unrelated preferences.");

                // Simulate a fresh process so the static language cannot mask a missing profile read.
                Ui.English = false;
                using (var reopened = new ControlWindow(profile) { Opacity = 0, ShowInTaskbar = false }) {
                    reopened.Show();
                    reopened.Size = new Size(1366, 768);
                    reopened.CheckRestoredLanguage();
                }
                SafetyChecks.Assert(!OperatorPreferences.Read(profile).English, "Arabic was not saved.");
                File.WriteAllText(prefs, "1,0,0,0,4,5,6,7,0,2,1,2");
                SafetyChecks.Assert(!OperatorPreferences.Read(profile).English, "Invalid language did not fall back to Arabic.");
                SafetyChecks.Assert(!File.Exists(profile), "Changing language touched the device account.");
            } finally {
                Ui.English = original;
                Directory.Delete(folder, true);
            }
            Console.WriteLine("PASS hidden Arabic/English switch, cancel, restart, editorial text and local playback continuity");
        }
    }

    public sealed partial class ControlWindow
    {
        private static void LanguageScreenshot(Form window, string variable)
        {
            string path = Environment.GetEnvironmentVariable(variable);
            if (String.IsNullOrEmpty(path)) return;
            window.Update();
            using (var bitmap = new Bitmap(window.Width, window.Height)) {
                window.DrawToBitmap(bitmap, new Rectangle(Point.Empty, bitmap.Size));
                bitmap.Save(path, ImageFormat.Png);
            }
        }

        private void SelectTestLanguage(bool english, bool save)
        {
            bool before = options.English;
            ExerciseDialog(() => operatorSettings.PerformClick(), dialog => {
                dialog.Opacity = 0;
                dialog.ShowInTaskbar = false;
                var field = FindControl(dialog, c => c is ComboBox && c.AccessibleName == "Language / اللغة") as ComboBox;
                SafetyChecks.Assert(field != null && field.Visible && field.Enabled && field.SelectedIndex == (before ? 1 : 0),
                    "Settings did not expose the current language.");
                var confirm = FindControl(dialog, c => c is Button && c.Text == (before ? "Save settings" : "حفظ الإعدادات")) as Button;
                SafetyChecks.Assert(confirm != null && confirm.Visible && dialog.RightToLeft == (before ? RightToLeft.No : RightToLeft.Yes),
                    "Wrong language or direction in settings.");
                if (before && !save) LanguageScreenshot(dialog, "MADAR_TEST_EN_SETTINGS_PNG");
                field.SelectedIndex = english ? 1 : 0;
                if (save) confirm.PerformClick();
                else dialog.CancelButton.PerformClick();
            });
            Application.DoEvents();
            bool expected = save ? english : before;
            SafetyChecks.Assert(Ui.English == expected && options.English == expected &&
                OperatorPreferences.Read(devicePath).English == expected, "Save or cancel changed the wrong language state.");
        }

        private void CheckTestCaptions(bool english)
        {
            SafetyChecks.Assert(RightToLeft == (english ? RightToLeft.No : RightToLeft.Yes) &&
                open.Text == (english ? "Open" : "فتح ملف") && operatorSettings.Text == (english ? "Settings" : "الإعدادات") &&
                outputs.Text == (english ? "Outputs" : "المخارج") && replay.Text == (english ? "Preview" : "معاينة") &&
                stop.Text == (english ? "Stop   Esc" : "إيقاف الكل   Esc"), "Main controls did not switch language and direction.");
            SafetyChecks.Assert(screens.SelectedIndex == 0 && feed == null && !physical && output == null,
                "Language switch changed the local preview destination.");
        }

        internal void ExerciseLanguage(Show sample)
        {
            // These editorial strings deliberately coincide with translated UI labels.
            sample.Title = "فتح ملف";
            var cue = sample.Stories[0].Cues[0];
            cue.Title = "التخطيط";
            cue.Values["guest"] = "الإعدادات";
            cue.Duration = 0;
            LoadShow(sample);
            CheckTestCaptions(false);
            SelectTestLanguage(true, false);
            CheckTestCaptions(false);
            StartConfirmed(new List<Cue> { cue }, false);
            SafetyChecks.Assert(Active && RunningCount == 1, "Local playback did not start.");
            var original = running[0];
            long elapsed = clock.ElapsedMilliseconds;
            SelectTestLanguage(true, true);
            CheckTestCaptions(true);
            SafetyChecks.Assert(Active && RunningCount == 1 && running[0] == original &&
                clock.ElapsedMilliseconds >= elapsed && Selected == cue, "Language switch interrupted the running cue or selection.");
            SafetyChecks.Assert(heading.Text == "فتح ملف" && sample.Title == heading.Text && cue.Title == "التخطيط" &&
                previewInfo.Text.Contains(cue.Title) && programInfo.Text.Contains(cue.Title) &&
                inlineDraft.Text == "الإعدادات" && original.Values["guest"] == inlineDraft.Text,
                "Translation changed operator or program content.");
            LanguageScreenshot(this, "MADAR_TEST_EN_PNG");
            stop.PerformClick();
            SafetyChecks.Assert(!Active && take.Text == "TAKE", "English stop or TAKE state failed.");
        }

        internal void CheckRestoredLanguage()
        {
            CheckTestCaptions(true);
            SelectTestLanguage(false, false);
            CheckTestCaptions(true);
            SelectTestLanguage(false, true);
            CheckTestCaptions(false);
            SafetyChecks.Assert(!Active && take.Text == "دخول  TAKE", "Returning to Arabic changed standby state.");
        }
    }
}
