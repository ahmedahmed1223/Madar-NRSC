using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private readonly Button animateOut = Action(Ui.T("خروج  OUT"));
        private readonly ComboBox motionMode = new ComboBox {
            AccessibleName = Ui.T("حركة العنصر عند الدخول اليدوي"), DropDownStyle = ComboBoxStyle.DropDownList,
            Dock = DockStyle.Fill, FlatStyle = FlatStyle.Flat, BackColor = Ink, ForeColor = Color.White,
            Margin = new Padding(4,9,4,0), DropDownWidth = 215
        };
        private Cue motionCue;
        private LoopRange previewRange;
        private bool reflectingMotion;

        private static string[] MotionLabels()
        {
            return new [] { Ui.T("حسب التوقيت"), Ui.T("دخول ثم تكرار"), Ui.T("دخول ثم ثبات") };
        }
        private void InitMotion()
        {
            DarkList(motionMode);
            motionMode.Items.AddRange(MotionLabels());
            motionMode.SelectedIndex=0;
            motionMode.SelectedIndexChanged += delegate {
                if (reflectingMotion || relabeling) return;
                previewClock.Reset();
                previewRange=null;
                RefreshControls();
            };
        }

        // An indefinite mode only applies to the reviewed cue. Never carry it
        // over to another selection or change the active worker's clock.
        private void RefreshMotion(bool occupied)
        {
            var live = running.Find(r => r.Cue == Selected);
            bool editable = !AutomaticPreview && !UrgentMode && Selected != null && !timed && !occupied;
            if (!editable || motionCue!=Selected)
            {
                reflectingMotion=true;
                try {
                    motionMode.SelectedIndex = live!=null ? (live.Loop==null ? 0 : live.Loop.Hold ? 2 : 1)
                        : UrgentMode ? 1 : 0;
                }
                finally { reflectingMotion=false; }
            }
            motionMode.Enabled=editable;
            motionCue=editable ? Selected : null;
            if (previewClock.IsRunning && previewRange!=null &&
                motionMode.SelectedIndex!=(previewRange.Hold ? 2 : 1))
                previewClock.Reset();
            replay.Text=previewClock.IsRunning && previewRange!=null ? Ui.T("وقف المعاينة") : Ui.T("معاينة");
        }

        private bool TryMotion(out LoopRange range)
        {
            range=null;
            if (Selected==null || AutomaticPreview || motionMode.SelectedIndex==0) return true;
            range=Renderer.Range(Selected.Doc);
            if (motionMode.SelectedIndex==2) range=range.AsHold();
            if (range.Valid) return true;
            status.Text = range.Hold
                ? Ui.T("لا توجد لقطة ثابتة مكتملة بعد الدخول. اختر التكرار أو التشغيل حسب التوقيت.")
                : Ui.T("لا توجد فترة مشتركة للتكرار بين الدخول والخروج. اختر التشغيل حسب التوقيت.");
            range=null;
            return false;
        }

        private void ReplayMotion()
        {
            if (previewClock.IsRunning && previewRange!=null)
            {
                previewClock.Reset();
                previewRange=null;
                RefreshControls();
                return;
            }
            LoopRange range;
            if (!TryMotion(out range)) return;
            previewRange=range;
            previewClock.Restart();
            if (range!=null) replay.Text=Ui.T("وقف المعاينة");
            timer.Start();
        }

        private long PreviewTime()
        {
            if (!previewClock.IsRunning) return 1000;
            long ms=previewClock.ElapsedMilliseconds;
            return previewRange==null || AutomaticPreview ? ms : previewRange.At(ms);
        }

        private static string MotionPhase(Run run,long ms)
        {
            if (run.Hidden) return Ui.T("مخفيّة");
            if (run.Exiting(ms)) return Ui.T("خروج");
            if (run.Loop==null) return Ui.T("الخرج");
            if (ms-run.Begin<run.Loop.Start) return Ui.T("دخول");
            return run.Loop.Hold ? Ui.T("ثبات") : Ui.T("تكرار");
        }

        private Dictionary<string,string> PreviewValues()
        {
            if (draft != null) return draft;
            var displaying = running.Find(r => r.Cue == Selected && r.Visible(clock.ElapsedMilliseconds));
            return displaying == null ? Selected.Values : displaying.Values;
        }

        // Replacing an immutable frame plan lets an output worker finish its current
        // frame with the original text. Only the identical active cue can be edited.
        private Run EditableRun()
        {
            if (draft == null || Selected == null || timed || !Active) return null;
            long now = clock.ElapsedMilliseconds;
            return running.Find(r => r.Cue == Selected && !r.Exiting(now) && r.Visible(now));
        }

        private void ApplyLiveText(Run expected, Dictionary<string,string> values)
        {
            if (expected == null || expected != EditableRun() || !CanPlay) return;
            var updated = expected.Copy();
            updated.Values = new Dictionary<string,string>(values);
            Audit("text",expected);
            running[running.IndexOf(expected)] = updated;
            draft = null;
            PushScene();
            RefreshControls();
            TickPlayback();
            status.Text = Ui.T("تحديث محلي على الطبقة ") + expected.Cue.Layer + Ui.T(" · بقي توقيت العرض كما هو.");
        }

        private void AnimatedExit()
        {
            if (timed || !Active) return;
            long now = clock.ElapsedMilliseconds;
            int layer = ExitTarget();
            int index = running.FindIndex(r => r.Cue.Layer == layer && r.Visible(now) && !r.Exiting(now));
            if (index < 0) return;
            var exiting = running[index].Copy();
            exiting.ExitAt = now;
            Audit("out",exiting);
            exiting.End = Math.Min(exiting.End, now + Renderer.Range(exiting.Cue.Doc).Tail);
            running[index] = exiting;
            PushScene();
            RefreshControls();
            TickPlayback();
        }
    }
}
