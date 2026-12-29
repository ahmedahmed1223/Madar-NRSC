using System;
using System.Drawing;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private readonly Button layerTools = Action(Ui.T("ضبط الطبقة"));
        private long lastLayerTick;
        private enum LayerChange { Hide, Show, SetTimer, CancelTimer }

        private Run LayerTarget()
        {
            if (timed || !Active) return null;
            int target = ExitTarget();
            long now = clock.ElapsedMilliseconds;
            return running.Find(r => r.Cue.Layer == target && r.Current(now) && !r.Exiting(now));
        }

        private static string LayerBadge(Run run,long now)
        {
            if (run.Exiting(now)) return run.Hidden ? Ui.T("مخفيّة") : Ui.T("خروج");
            if (run.ExitAt > now)
            {
                long seconds = (run.ExitAt - now + 999) / 1000;
                return (run.Hidden ? Ui.T("مخفيّة ") : "") + seconds + Ui.T(" ث");
            }
            return MotionPhase(run,now);
        }

        private void RefreshLayerClock(long now)
        {
            if (now < lastLayerTick) return;
            lastLayerTick = now + 250;
            if (running.Exists(r => r.ExitAt > now)) layers.Invalidate();
        }

        private bool CanRevealLayer()
        {
            return Allowed && !blocked && !ConnectionOffline && (!physical || CanArm) && (feed == null || feed.Ready);
        }

        // Keep the output worker's existing frame plan immutable. Each action binds
        // to the very instance reviewed, even if another TAKE reuses this layer.
        private bool ChangeLayer(Run original, LayerChange change, int seconds)
        {
            if (original == null || original != LayerTarget()) return false;
            long now = clock.ElapsedMilliseconds;
            if (original.Exiting(now) || !original.Current(now)) return false;
            Run replacement = original.Copy();
            if (change == LayerChange.Hide)
            {
                if (original.Hidden) return false;
                replacement.Hidden = true;
            }
            else if (change == LayerChange.Show)
            {
                if (!original.Hidden || !CanRevealLayer()) return false;
                replacement.Hidden = false;
            }
            else if (change == LayerChange.CancelTimer)
            {
                if (original.ExitAt <= now || !CanRevealLayer()) return false;
                replacement.End = original.UnscheduledEnd;
                replacement.ExitAt = -1;
                replacement.UnscheduledEnd = 0;
            }
            else
            {
                if (change != LayerChange.SetTimer || seconds < 1 || seconds > 86400) return false;
                long exit = now + seconds * 1000L;
                long end = exit + Renderer.Range(original.Cue.Doc).Tail;
                long deadline = original.ExitAt < 0 ? original.End : original.UnscheduledEnd;
                if (end > deadline || (exit > original.ExitAt && original.ExitAt >= 0 && !CanRevealLayer())) return false;
                replacement.ExitAt = exit;
                replacement.End = end;
                replacement.UnscheduledEnd = deadline;
            }
            running[running.IndexOf(original)] = replacement;
            Audit(change.ToString(),replacement);
            PushScene();
            RefreshControls();
            TickPlayback();
            return true;
        }

        private void LayerPanel()
        {
            var target = LayerTarget();
            if (target == null) return;
            var originalFeed = feed;
            using (var dialog = new OperatorDialog(this) { Text=Ui.T("ضبط الطبقة ") + target.Cue.Layer,
                RightToLeft=Ui.Direction, RightToLeftLayout=!Ui.English, Font=Font, BackColor=Ink,
                StartPosition=FormStartPosition.CenterParent, ClientSize=new Size(620,426), MinimizeBox=false, MaximizeBox=false })
            using (var update = new Timer { Interval = 200 })
            {
                var layout = Grid(new[] { -100 },new[] { 46,-100,46,46,48,60,56 });
                dialog.Controls.Add(layout);
                layout.Padding = new Padding(14);
                layout.Controls.Add(Strong(Ui.T("الطبقة ") + target.Cue.Layer + "   ·   " + destination.Text, Color.White,12),0,0);
                layout.Controls.Add(new TextBox { AccessibleName=Ui.T("العنصر الجاري"), ReadOnly=true, Multiline=true,
                    Dock=DockStyle.Fill, ScrollBars=ScrollBars.Vertical, ForeColor=Color.White, BackColor=Card,
                    Text=LabelOf(target.Cue,target.Values,true) },0,1);
                var state = Caption("");
                layout.Controls.Add(state,0,2);
                var hide = Action(target.Hidden ? Ui.T("تأكيد الإظهار بالتوقيت الحالي") : Ui.T("إخفاء مؤقت مع استمرار التوقيت"));
                layout.Controls.Add(hide,0,3);
                var tools = Grid(new[] { -44,80,-32,-24 },new[] { -100 });
                var seconds = new NumericUpDown { AccessibleName=Ui.T("الثواني حتى بدء الخروج"), Dock=DockStyle.Fill,
                    Minimum=1, Maximum=86400, Value=target.End == Int64.MaxValue ? 10 : 1, Margin=new Padding(4,10,4,0) };
                tools.Controls.Add(Caption(Ui.T("بدء حركة الخروج بعد (ثانية)")),0,0);
                tools.Controls.Add(seconds,1,0);
                var schedule = Action(target.ExitAt < 0 ? Ui.T("تفعيل المؤقّت") : Ui.T("توقيت جديد"));
                var reset = Action(Ui.T("إلغاء المؤقّت"));
                tools.Controls.Add(schedule,2,0);
                tools.Controls.Add(reset,3,0);
                layout.Controls.Add(tools,0,4);
                var help = Caption("");
                layout.Controls.Add(help,0,5);
                var buttons = Grid(new[] { -50,-50 },new[] { -100 });
                var close = Action(Ui.T("عودة دون تغيير"));
                close.DialogResult = DialogResult.Cancel;
                buttons.Controls.Add(close,0,0);
                buttons.Controls.Add(DialogStop(dialog),1,0);
                layout.Controls.Add(buttons,0,6);
                bool stale = false;
                System.Action refreshPanel = delegate {
                    stale |= target != LayerTarget() || feed != originalFeed;
                    long now = clock.ElapsedMilliseconds;
                    long deadline = target.ExitAt < 0 ? target.End : target.UnscheduledEnd;
                    long proposed = now + (int)seconds.Value * 1000L;
                    bool fits = proposed + Renderer.Range(target.Cue.Doc).Tail <= deadline;
                    bool allowed = CanRevealLayer();
                    hide.Enabled = !stale && (!target.Hidden || allowed);
                    reset.Enabled = !stale && target.ExitAt > now && allowed;
                    schedule.Enabled = !stale && fits && (allowed || target.ExitAt < 0 || proposed <= target.ExitAt);
                    state.Text = stale ? Ui.T("انتهى العنصر أو تغيّر الخرج. أعد فتح ضبط الطبقة.") :
                        (target.Hidden ? Ui.T("مخفيّة") : Ui.T("معروضة")) + "   ·   " +
                        (target.ExitAt > now ? Ui.T("حتى الخروج ") + TimeLabel(target.ExitAt-now) :
                        deadline == Int64.MaxValue ? Ui.T("عرض مستمر") : Ui.T("المتبقّي ") + TimeLabel(Math.Max(0,deadline-now)));
                    help.Text = stale ? "" : !allowed ? Ui.T("تعذّر التحقّق من النشرة أو المخرج. لا يمكن الإظهار أو تمديد المؤقّت.") :
                        !fits ? Ui.T("لا تتّسع المدّة الأصلية للانتظار وحركة الخروج. اختر عددًا أقل من الثواني.") :
                        Ui.T("يبدأ العدّ من تأكيد المؤقّت. ينهي الخروج العنصر حتى إن ظلّت الطبقة مخفيّة.");
                };
                System.Action<LayerChange> applyChange = change => {
                    if (stale || originalFeed != feed || !ChangeLayer(target,change,(int)seconds.Value))
                    {
                        refreshPanel();
                        return;
                    }
                    dialog.DialogResult = DialogResult.OK;
                };
                hide.Click += delegate { applyChange(target.Hidden ? LayerChange.Show : LayerChange.Hide); };
                schedule.Click += delegate { applyChange(LayerChange.SetTimer); };
                reset.Click += delegate { applyChange(LayerChange.CancelTimer); };
                seconds.ValueChanged += delegate { refreshPanel(); };
                update.Tick += delegate { refreshPanel(); };
                refreshPanel();
                update.Start();
                dialog.Shown += delegate { close.Focus(); };
                dialog.ShowDialog(this);
            }
        }
    }
}
