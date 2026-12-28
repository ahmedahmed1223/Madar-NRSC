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
            var hold=range.AsHold();
            SafetyChecks.Assert(hold.Valid && hold.At(99)==99 && hold.At(200)==200 && hold.At(28800250)==200,
                "Hold replayed entrance or entered the exit segment.");
            SafetyChecks.Assert(!new LoopRange(200,1000,320,1000).AsHold().Valid,"Incomplete static frame permitted.");
            using (var window = new ControlWindow())
            {
                window.Opacity = 0;
                window.ShowInTaskbar = false;
                window.Show();
                window.LoadShow(Show.Read(sample));
                Application.DoEvents();
                window.CheckLoop();
            }
            Console.WriteLine("PASS manual loop and hold, approved local update without phase reset, animated exit, layer CUT and interrupted confirmation");
        }
    }

    public sealed partial class ControlWindow
    {
        internal void CheckLoop()
        {
            var cue = Selected;
            motionMode.SelectedIndex = 1;
            options.ConfirmSingle=true;
            ExerciseDialog(()=>take.PerformClick(),dialog=>{
                ((Button)FindControl(dialog,c=>c is Button && c.Text=="تأكيد الدخول")).PerformClick();
            });
            var initial = running[0];
            SafetyChecks.Assert(initial.Loop != null && initial.End == long.MaxValue && !motionMode.Enabled &&
                motionMode.SelectedIndex==1 && MotionPhase(initial,initial.Begin+initial.Loop.Start)=="تكرار","Loop not armed independently.");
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
            SafetyChecks.Assert(motionMode.SelectedIndex==0 && motionMode.Enabled,"Loop leaked into a later TAKE.");
            motionMode.SelectedIndex=2;
            replay.PerformClick();
            SafetyChecks.Assert(previewRange!=null && previewRange.Hold && !Active,"Hold preview sent to program.");
            ExerciseDialog(()=>take.PerformClick(),dialog=>{
                ((Button)FindControl(dialog,c=>c is Button && c.Text=="تأكيد الدخول")).PerformClick();
            });
            var held=running[0];
            SafetyChecks.Assert(held.Loop.Hold && held.End==long.MaxValue &&
                MotionPhase(held,held.Begin+held.Loop.Start)=="ثبات","Hold state not visible.");
            var shot=Environment.GetEnvironmentVariable("MADAR_TEST_HOLD_PNG");
            if (!String.IsNullOrEmpty(shot))
            {
                Size = new System.Drawing.Size(1366,768);
                System.Threading.Thread.Sleep(held.Loop.Start+40);
                TickPlayback();
                Application.DoEvents();
                using (var bitmap = new System.Drawing.Bitmap(Width,Height))
                {
                    DrawToBitmap(bitmap,new System.Drawing.Rectangle(System.Drawing.Point.Empty,Size));
                    bitmap.Save(shot,System.Drawing.Imaging.ImageFormat.Png);
                }
            }
            var phaseTest=held.Copy();
            phaseTest.Loop=new LoopRange(500,1000,320);
            SafetyChecks.Assert(MotionPhase(phaseTest,phaseTest.Begin+499)=="دخول" &&
                MotionPhase(phaseTest,phaseTest.Begin+500)=="تكرار","Wrong boundary between IN and LOOP.");
            replay.PerformClick();
            SafetyChecks.Assert(!previewClock.IsRunning && Active && running[0]==held,"Stopping preview changed program.");
            animateOut.PerformClick();
            SafetyChecks.Assert(MotionPhase(running[0],running[0].ExitAt)=="خروج","Hold did not begin OUT.");
            remove.PerformClick();
            SafetyChecks.Assert(!Active && motionMode.SelectedIndex==0,"Hold CUT or reset failed.");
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
