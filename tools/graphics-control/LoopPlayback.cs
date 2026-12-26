using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private readonly Button animateOut = Action("خروج  OUT");
        private readonly CheckBox repeat = new CheckBox {
            Text = "تكرار مستمر", AccessibleName = "تكرار مستمر بعد الدخول حتى الخروج اليدوي",
            Dock = DockStyle.Fill, ForeColor = Color.White, Margin = new Padding(6, 1, 6, 1)
        };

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
            if (expected == null || expected != EditableRun() || !Allowed || blocked ||
                (physical && !CanArm) || (feed != null && !feed.Ready)) return;
            var updated = expected.Copy();
            updated.Values = new Dictionary<string,string>(values);
            Audit("text",expected);
            running[running.IndexOf(expected)] = updated;
            draft = null;
            PushScene();
            RefreshControls();
            TickPlayback();
            status.Text = "تحديث محلي على الطبقة " + expected.Cue.Layer + " · بقي توقيت العرض كما هو.";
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
