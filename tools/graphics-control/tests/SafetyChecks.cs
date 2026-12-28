using System;
using System.Drawing;
using System.Threading;
using System.Collections.Generic;
using System.Windows.Forms;

namespace MadarGraphics
{
    // Compiled only into the test assembly. All output factories here are synthetic.
    internal static class SafetyChecks
    {
        internal static void Assert(bool ok, string message) { if (!ok) throw new Exception(message); }

        internal sealed class FakeSink : IFrameSink
        {
            public int Sent;
            public volatile bool SeenContent, Cleared;
            public bool Disposed, FailOnClose, FailOnContent;
            public string Name { get { return "test"; } }
            public int Interval { get { return 40; } }
            public void Present(Bitmap frame) {
                Sent++;
                if (frame.GetPixel(0,0).A != 0) {
                    SeenContent = true;
                    if (FailOnContent) throw new InvalidOperationException("Synthetic driver error");
                }
                else if (SeenContent) Cleared = true;
            }
            public void Dispose() {
                Disposed = true;
                if (FailOnClose) throw new InvalidOperationException("Synthetic close failure.");
            }
        }

        static void CheckCancelOpening()
        {
            var sink = new FakeSink();
            using (var entered = new ManualResetEvent(false))
            using (var output = new FrameOutput(token => {
                entered.Set();
                token.WaitHandle.WaitOne(3000);
                return sink;
            }))
            {
                Assert(entered.WaitOne(3000),"Initialisation not entered");
            }
            Assert(sink.Disposed && sink.Sent == 0,"An output cancelled during initialization still sent a frame.");
            bool enabled = false;
            using (var beforeEnable = new ManualResetEvent(false))
            using (var output = new FrameOutput(token => {
                beforeEnable.Set();
                token.WaitHandle.WaitOne(3000);
                token.ThrowIfCancellationRequested();
                enabled = true;
                return new FakeSink();
            }))
            {
                Assert(beforeEnable.WaitOne(3000),"Simulated discovery not started.");
            }
            Assert(!enabled,"Cancellation reached a simulated device activation.");
            var live = new FakeSink();
            using (var output = new FrameOutput(token => live))
            {
                Assert(SpinWait.SpinUntil(()=>output.Ready,3000),"Could not open simulated output.");
                output.Publish((g,rect,t)=>g.Clear(Color.White),0);
                Assert(SpinWait.SpinUntil(()=>live.SeenContent,3000),"Content did not reach the simulated output.");
            }
            Assert(live.Disposed && live.Cleared,"Shutdown did not clear a previously active output.");
        }

        internal static void Run(string sample)
        {
            CheckCancelOpening();
            using (var window = new ControlWindow())
            {
                window.Opacity = 0;
                window.ShowInTaskbar = false;
                window.Show();
                window.LoadShow(Show.Read(sample));
                Application.DoEvents();
                window.CheckDirectActions();
                window.CheckOperatorSafety();
            }
            Console.WriteLine("PASS simulated open cancellation, UI-independent timed output, layout during output, final clear, close-failure interlock, exact preview/TAKE/Program text, one Esc in editor and review");
        }
    }

    public sealed partial class ControlWindow
    {
        private static Control FindControl(Control parent,Predicate<Control> match)
        {
            if (match(parent)) return parent;
            foreach (Control child in parent.Controls)
            {
                var found = FindControl(child,match);
                if (found != null) return found;
            }
            return null;
        }

        private void ExerciseDialog(System.Action open, System.Action<OperatorDialog> verify)
        {
            Exception error = null;
            bool visited = false;
            BeginInvoke((MethodInvoker)delegate {
                var dialog = Application.OpenForms[Application.OpenForms.Count-1] as OperatorDialog;
                try
                {
                    SafetyChecks.Assert(dialog != null,"Expected an operator dialog.");
                    visited = true;
                    verify(dialog);
                }
                catch (Exception problem) { error = problem; }
                finally { if (dialog != null && dialog.DialogResult == DialogResult.None) dialog.DialogResult = DialogResult.Cancel; }
            });
            open();
            if (error != null) throw error;
            SafetyChecks.Assert(visited,"Expected dialog did not open.");
        }

        private static void PressEscape(Control control)
        {
            var message = Message.Create(control.Handle,0x0100,(IntPtr)Keys.Escape,IntPtr.Zero);
            SafetyChecks.Assert(control.PreProcessMessage(ref message),"Esc was not handled.");
        }

        internal void CheckDirectActions()
        {
            SafetyChecks.Assert(!options.ConfirmSingle && !Active && !physical && feed==null,"Unexpected automatic arm.");
            ExerciseDialog(()=>sequence.PerformClick(),d=>d.DialogResult=DialogResult.Cancel);
            SafetyChecks.Assert(!Active,"Batch sequence skipped review.");
            var simulated=new SafetyChecks.FakeSink();
            StartOutput(token=>simulated,true);
            SafetyChecks.Assert(SpinWait.SpinUntil(()=>feed.Ready,3000),"Synthetic output did not arm.");
            MonitorOutput();
            SafetyChecks.Assert(take.Focus(),"Cannot focus TAKE.");
            var enter=Message.Create(take.Handle,0x100,(IntPtr)Keys.Enter,IntPtr.Zero);
            SafetyChecks.Assert(take.PreProcessMessage(ref enter) && !Active,"Enter triggered TAKE.");
            var held=new IntPtr(0x40000000);
            SafetyChecks.Assert(OperatorShortcut(Keys.F5,held) && !Active,"Repeated TAKE key fired.");
            SafetyChecks.Assert(OperatorShortcut(Keys.F5,IntPtr.Zero) && Active && physical && running.Count==1,
                "Deliberate TAKE shortcut did not run immediately.");
            var old=running[0];
            inlineDraft.Text="إيمان";
            queue.Focus();
            SafetyChecks.Assert(OperatorShortcut(Keys.F5,held) && running[0]==old && old.Values["guest"]=="مريم",
                "Repeated shortcut applied an unpublished edit.");
            take.PerformClick();
            SafetyChecks.Assert(running.Count==1 && running[0].Values["guest"]=="إيمان" && running[0].Begin==old.Begin,
                "Direct update duplicated or restarted an existing layer.");
            StopPlayback("end");
            SafetyChecks.Assert(!physical && simulated.Disposed && feed==null && !Active,"Direct stop did not release test output.");
            Console.WriteLine("PASS direct TAKE and PATCH, Enter and repeated F5 suppressed, batch review retained, simulated sink released.");
        }

        internal void CheckOperatorSafety()
        {
            options.ConfirmSingle=true;
            ExerciseDialog(EditPreview,dialog=>{
                var input = (TextBox)FindControl(dialog,c=>c is TextBox);
                input.Text = "نورا";
                ((Button)FindControl(dialog,c=>c is Button && c.Text=="معاينة التعديل")).PerformClick();
            });
            SafetyChecks.Assert(previewInfo.Text.Contains("نورا") && !previewInfo.Text.Contains("مريم"),"Preview label shows stale text.");
            ExerciseDialog(()=>take.PerformClick(),dialog=>{
                var details = FindControl(dialog,c=>c is TextBox);
                SafetyChecks.Assert(details.Text.Contains("نورا") && !details.Text.Contains("مريم"),"Review contained different values.");
                ((Button)FindControl(dialog,c=>c is Button && c.Text=="تأكيد الدخول")).PerformClick();
            });
            SafetyChecks.Assert(Active && running[0].Values["guest"]=="نورا" && Selected.Values["guest"]=="مريم","Confirmed draft mismatch.");
            ExerciseDialog(EditPreview,dialog=>{
                var input = (TextBox)FindControl(dialog,c=>c is TextBox);
                input.Text = "";
                ((Button)FindControl(dialog,c=>c is Button && c.Text=="معاينة التعديل")).PerformClick();
                PressEscape(input);
            });
            SafetyChecks.Assert(!Active && running.Count==0,"Esc in editor did not stop the program.");
            var other = new Cue { Layer=9, Doc=Selected.Doc, Title=Selected.Title, Fields=Selected.Fields, Values=Selected.Values };
            StartConfirmed(new List<Cue>{other},false);
            ExerciseDialog(()=>take.PerformClick(),dialog=>PressEscape(FindControl(dialog,c=>c is TextBox)));
            SafetyChecks.Assert(!Active && running.Count==0,"Esc in TAKE review left active cues or authorized a new one.");
            ExerciseDialog(EditPreview,dialog=>{
                var input = (TextBox)FindControl(dialog,c=>c is TextBox);
                input.Text = new string('س',200);
                ((Button)FindControl(dialog,c=>c is Button && c.Text=="معاينة التعديل")).PerformClick();
            });
            ExerciseDialog(()=>take.PerformClick(),dialog=>{
                var details = FindControl(dialog,c=>c is TextBox);
                SafetyChecks.Assert(details.Text.Contains(new string('س',200)),"Confirmation truncated text.");
                PressEscape(details);
            });
            SafetyChecks.Assert(!Active,"Cancelled TAKE started playback.");
            var simulated = new SafetyChecks.FakeSink { FailOnClose = true };
            StartOutput(token=>simulated,true);
            SafetyChecks.Assert(SpinWait.SpinUntil(()=>feed.Ready,3000),"Synthetic output did not arm.");
            MonitorOutput();
            var original=feed;
            ExerciseDialog(()=>layoutButton.PerformClick(),dialog=>{
                ((Button)FindControl(dialog,c=>c.Text=="معاينة أكبر")).PerformClick();
                ((Button)FindControl(dialog,c=>c.Text=="إلغاء")).PerformClick();
            });
            SafetyChecks.Assert(feed==original && physical && feed.Ready && !simulated.Disposed && !simulated.SeenContent,
                "Layout changed the armed output or published a scene.");
            int before=feed.Sent;
            // No message pump on the WinForms thread during this timed scene.
            feed.Publish((g,r,ms)=>{ if (ms<350) g.Clear(Color.White); },0);
            SafetyChecks.Assert(SpinWait.SpinUntil(()=>simulated.SeenContent && simulated.Cleared && feed.Sent>=before+4,2500),
                "Classic output depended on UI messages to play or clear the timed scene.");
            StopPlayback("Synthetic stop");
            SafetyChecks.Assert(simulated.Disposed && blocked && !take.Enabled && !sequence.Enabled,
                "An unconfirmed physical close allowed playback.");
        }
    }
}
