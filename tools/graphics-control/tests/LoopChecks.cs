using System;
using System.Collections.Generic;
using System.Windows.Forms;

namespace MadarGraphics
{
    internal static class LoopChecks
    {
        internal static void Run(string sample)
        {
            var range = new LoopRange(200,1200,400);
            SafetyChecks.Assert(range.Valid && range.At(0)==0 && range.At(199)==199 &&
                range.At(1199)==1199 && range.At(1200)==200 && range.At(28800250)==250,"Loop boundaries.");
            SafetyChecks.Assert(!new LoopRange(1200,1200,100).Valid,"Empty loop permitted.");
            using (var window = new ControlWindow())
            {
                window.Opacity = 0;
                window.ShowInTaskbar = false;
                window.Show();
                window.LoadShow(Show.Read(sample));
                Application.DoEvents();
                window.CheckLoop();
            }
            Console.WriteLine("PASS manual loop, approved local update without phase reset, animated exit, layer CUT and interrupted confirmation");
        }
    }

    public sealed partial class ControlWindow
    {
        internal void CheckLoop()
        {
            var cue = Selected;
            repeat.Checked = true;
            ExerciseDialog(()=>take.PerformClick(),dialog=>{
                ((Button)FindControl(dialog,c=>c is Button && c.Text=="تأكيد الدخول")).PerformClick();
            });
            var initial = running[0];
            SafetyChecks.Assert(initial.Loop != null && initial.End == long.MaxValue && !repeat.Checked,"Loop not armed independently.");
            draft = new Dictionary<string,string>{{"guest","سعاد"}};
            RefreshControls();
            ExerciseDialog(()=>take.PerformClick(),dialog=>{
                ((Button)FindControl(dialog,c=>c is Button && c.Text=="تأكيد التحديث")).PerformClick();
            });
            SafetyChecks.Assert(running.Count==1 && running[0].Begin==initial.Begin && running[0].Loop==initial.Loop &&
                running[0].Values["guest"]=="سعاد" && initial.Values["guest"]=="مريم" &&
                cue.Values["guest"]=="مريم" && PreviewValues()["guest"]=="سعاد","Text update altered original or playback clock.");
            var active = running[0];
            animateOut.PerformClick();
            SafetyChecks.Assert(running[0].ExitAt >= 0 && running[0].End == running[0].ExitAt + 320 &&
                active.ExitAt < 0 && !animateOut.Enabled,"OUT did not start a bounded fade.");
            remove.PerformClick();
            SafetyChecks.Assert(!Active && RunningCount==0,"CUT failed during OUT.");
            StartConfirmed(new List<Cue>{cue},false);
            draft = new Dictionary<string,string>{{"guest","تعديل قديم"}};
            RefreshControls();
            var stale = EditableRun();
            ExitLayer();
            StartConfirmed(new List<Cue>{cue},false);
            ApplyLiveText(stale,new Dictionary<string,string>{{"guest","تعديل قديم"}});
            SafetyChecks.Assert(running[0].Values["guest"]=="مريم","Stale update was applied to a new TAKE.");
            StopPlayback("Done");
        }
    }
}
