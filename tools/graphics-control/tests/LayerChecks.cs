using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace MadarGraphics
{
    internal static class LayerChecks
    {
        internal static void Run(string sample)
        {
            using (var window = new ControlWindow())
            {
                window.Opacity=0;
                window.ShowInTaskbar=false;
                window.Show();
                window.LoadShow(Show.Read(sample));
                Application.DoEvents();
                window.CheckInlineDraft();
                window.CheckMonitorIsolation();
                window.CheckLayerTools();
                window.LoadShow(Show.Read(Path.Combine(Path.GetDirectoryName(sample),"studio.madar.json")));
                window.CheckRowFocus();
                window.CheckLayerIsolation();
            }
            Console.WriteLine("PASS row focus, no CUT or timer retargeting, independent hide/reveal, countdown, cancellation, scheduled frame exit, busy protection and emergency stop");
        }
    }

    public sealed partial class ControlWindow
    {
        internal void CheckMonitorIsolation()
        {
            StartConfirmed(new List<Cue>{Selected},false,null,Renderer.Range(Selected.Doc));
            var original=running[0];
            using (var separate=new Surface())
            using (var bitmap=new Bitmap(320,180))
            {
                var rect=new Rectangle(Point.Empty,bitmap.Size);
                var lost=Graphics.FromImage(bitmap);
                lost.Dispose();
                foreach(var panel in new[]{separate,program,preview})
                {
                    PaintMonitor(lost,rect,panel!=preview,panel);
                    SafetyChecks.Assert(Active && RunningCount==1 && running[0]==original && clock.IsRunning &&
                        status.Text.Contains("تعذّر"),"Monitor paint failure interrupted playback or failed silently");
                    using (var fresh=Graphics.FromImage(bitmap))
                    {
                        fresh.Clear(Color.Transparent);
                        PaintMonitor(fresh,rect,panel!=preview,panel);
                        SafetyChecks.Assert(bitmap.GetPixel(0,0).A==255,"Monitor failed to repaint");
                    }
                }
            }
            StopPlayback("done");
            Console.WriteLine("PASS main, detached and preview monitor drawing failures leave playback active and recover on repaint.");
        }
        internal void CheckInlineDraft()
        {
            SafetyChecks.Assert(inlineDraft.Text=="مريم" && inlineDraft.Enabled,"Preview did not follow selection");
            inlineDraft.Text="";
            RefreshControls();
            SafetyChecks.Assert(!take.Enabled && !sequence.Enabled && !edit.Enabled && fieldHelp.Text.Contains("مطلوب"),
                "Empty required field permitted a stale TAKE or lacked guidance");
            inlineDraft.Text="سلمى";
            SafetyChecks.Assert(draft["guest"]=="سلمى" && take.Enabled && !Active && Selected.Values["guest"]=="مريم" &&
                !fieldHelp.Text.Contains("مطلوب"),
                "Inline edit changed the original or started playback");
            search.Text="غير موجود في التجربة";
            SafetyChecks.Assert(Selection==null && draft==null && !take.Enabled,"Filtering left a stale TAKE");
            search.Clear();
            SafetyChecks.Assert(draft["guest"]=="سلمى" && inlineDraft.Text=="سلمى","Draft lost after search");
            next.PerformClick();
            SafetyChecks.Assert(draft==null && inlineDraft.Text=="عمر","Draft leaked into another entry");
            previous.PerformClick();
            SafetyChecks.Assert(draft["guest"]=="سلمى" && inlineDraft.Text=="سلمى" && !Active,"Draft lost on return");
            var prior=loaded;
            LoadShow(prior);
            SafetyChecks.Assert(draft==null && inlineDraft.Text=="مريم","Reload retained stale draft");
            inlineDraft.Text="سلمى";
            options.ConfirmSingle=true;
            ExerciseDialog(()=>take.PerformClick(),dialog=>{
                SafetyChecks.Assert(FindControl(dialog,c=>c is TextBox).Text.Contains("سلمى"),"Review ignored inline preview");
                ((Button)FindControl(dialog,c=>c.Text=="تأكيد الدخول")).PerformClick();
            });
            inlineDraft.Text="هبة";
            SafetyChecks.Assert(Active && running[0].Values["guest"]=="سلمى" && draft["guest"]=="هبة","Live text changed without approval");
            inlineReset.PerformClick();
            SafetyChecks.Assert(inlineDraft.Text=="سلمى" && !take.Enabled && draft==null,"Reset lost current on-screen text");
            StopPlayback("done");
            SafetyChecks.Assert(inlineDraft.Text=="مريم","Preview retained expired overlay");
        }
        private static bool HasInk(Run item,long time)
        {
            using (var buffer = new Bitmap(320,180))
            using (var graphics = Graphics.FromImage(buffer))
            {
                item.Draw(graphics,new Rectangle(Point.Empty,buffer.Size),time);
                for (int y = 0; y < buffer.Height; y++)
                    for (int x = 0; x < buffer.Width; x++)
                        if (buffer.GetPixel(x,y).A > 0) return true;
                return false;
            }
        }

        internal void CheckLayerTools()
        {
            var cue=Selected;
            StartConfirmed(new List<Cue>{cue},false,null,Renderer.Range(cue.Doc));
            var initial=running[0];
            ExerciseDialog(()=>layerTools.PerformClick(),dialog=>
                ((Button)FindControl(dialog,c=>c is Button && c.Text.StartsWith("إخفاء مؤقت"))).PerformClick());
            Run hidden=running[0];
            SafetyChecks.Assert(!initial.Hidden && hidden.Hidden && !animateOut.Enabled && remove.Enabled &&
                !take.Enabled && !HasInk(hidden,initial.Begin+1000) && HasInk(initial,initial.Begin+1000),"Hidden layer emitted a frame.");
            SafetyChecks.Assert(!ChangeLayer(initial,LayerChange.SetTimer,1),"Stale timer was accepted.");
            ExerciseDialog(()=>layerTools.PerformClick(),dialog=>
                ((Button)FindControl(dialog,c=>c is Button && c.Text.StartsWith("تأكيد الإظهار"))).PerformClick());
            SafetyChecks.Assert(!running[0].Hidden && running[0].Begin==initial.Begin && running[0].Loop==initial.Loop,"Reveal restarted the loop.");
            ExerciseDialog(()=>layerTools.PerformClick(),dialog=>{
                ((NumericUpDown)FindControl(dialog,c=>c is NumericUpDown)).Value=8;
                ((Button)FindControl(dialog,c=>c is Button && c.Text=="تفعيل المؤقّت")).PerformClick();
            });
            var scheduled=running[0];
            SafetyChecks.Assert(scheduled.ExitAt>=8000 && scheduled.End==scheduled.ExitAt+320 &&
                HasInk(scheduled,scheduled.ExitAt-10) && HasInk(scheduled,scheduled.ExitAt+100) &&
                !HasInk(scheduled,scheduled.End) && !scheduled.Exiting(scheduled.ExitAt-1),"Timer changed the frame plan early or failed to finish.");
            draft=new Dictionary<string,string>{{"guest","سعاد"}};
            ApplyLiveText(scheduled,draft);
            SafetyChecks.Assert(running[0].Values["guest"]=="سعاد" && scheduled.ExitAt==running[0].ExitAt,"Timer blocked or reset text correction.");
            ExerciseDialog(()=>layerTools.PerformClick(),dialog=>
                ((Button)FindControl(dialog,c=>c is Button && c.Text=="إلغاء المؤقّت")).PerformClick());
            SafetyChecks.Assert(running[0].ExitAt==-1 && running[0].End==long.MaxValue,"Cancellation lost loop.");
            SafetyChecks.Assert(ChangeLayer(running[0],LayerChange.SetTimer,5),"Timer not set.");
            animateOut.PerformClick();
            SafetyChecks.Assert(running[0].Exiting(clock.ElapsedMilliseconds) && !layerTools.Enabled,"Immediate OUT deferred.");
            remove.PerformClick();
            StartConfirmed(new List<Cue>{cue},false);
            SafetyChecks.Assert(!ChangeLayer(running[0],LayerChange.SetTimer,3),"Timer extended a short cue.");
            ExerciseDialog(()=>layerTools.PerformClick(),dialog=>PressEscape(FindControl(dialog,c=>c is NumericUpDown)));
            SafetyChecks.Assert(!Active && !layerTools.Enabled,"Esc left output active.");
            StartConfirmed(new List<Cue>{cue},true);
            SafetyChecks.Assert(!layerTools.Enabled && !ChangeLayer(running[0],LayerChange.Hide,0),"Sequence allowed manual controls.");
            StopPlayback("Done");
        }

        internal void CheckRowFocus()
        {
            foreach (var list in new[]{queue,layers})
            using (var bitmap = new Bitmap(list.ClientSize.Width,list.ItemHeight))
            using (var graphics = Graphics.FromImage(bitmap))
            {
                list.SelectedIndex=0;
                foreach (bool focused in new[]{true,false})
                {
                    var state = DrawItemState.Selected | (focused ? DrawItemState.Focus : DrawItemState.None);
                    var args = new DrawItemEventArgs(graphics,Font,new Rectangle(Point.Empty,bitmap.Size),0,state);
                    if (list==queue) DrawQueue(list,args); else DrawLayer(list,args);
                    SafetyChecks.Assert((bitmap.GetPixel(2,bitmap.Height/2).ToArgb()==Mint.ToArgb())==focused,
                        "Selection must remain distinct from keyboard focus.");
                }
            }
        }

        internal void CheckLayerIsolation()
        {
            next.PerformClick();
            var first=Selected;
            StartConfirmed(new List<Cue>{first},false);
            next.PerformClick();
            var second=Selected;
            StartConfirmed(new List<Cue>{second},false);
            var other=running.Find(r=>r.Cue==first);
            SafetyChecks.Assert(first.Layer!=second.Layer && ChangeLayer(LayerTarget(),LayerChange.Hide,0) &&
                running.Contains(other) && other.Visible(clock.ElapsedMilliseconds) && !take.Enabled &&
                take.Text.Contains("مشغولة"),"Hide changed a different layer or released the occupied layer.");
            var hidden=LayerTarget();
            layers.SelectedItem=first.Layer;
            SafetyChecks.Assert(!ChangeLayer(hidden,LayerChange.Show,0),"Visible command retargeted a different layer.");
            SafetyChecks.Assert(ChangeLayer(other,LayerChange.SetTimer,1),"Second layer timer missing.");
            DeviceChecks.Until(()=>running.Count==1);
            SafetyChecks.Assert(Active && running[0]==hidden && hidden.Hidden,"Scheduled exit interrupted a different layer.");
            SafetyChecks.Assert((int)layers.SelectedItem==first.Layer && !remove.Enabled && !animateOut.Enabled &&
                !layerTools.Enabled,"Timer silently armed CUT on a different layer.");
            layers.SelectedItem=second.Layer;
            SafetyChecks.Assert(remove.Enabled && ChangeLayer(hidden,LayerChange.Show,0),"Explicit layer selection did not restore controls.");
            StartConfirmed(new List<Cue>{first},false);
            SafetyChecks.Assert(remove.Enabled && ExitTarget()==first.Layer && running.Count==2,"CUT target not selected on entry.");
            remove.PerformClick();
            remove.PerformClick();
            SafetyChecks.Assert(running.Count==1 && running[0].Cue==second && (int)layers.SelectedItem==first.Layer &&
                !remove.Enabled && !animateOut.Enabled && !layerTools.Enabled,"Double CUT retargeted a different layer.");
            layers.SelectedItem=second.Layer;
            SafetyChecks.Assert(remove.Enabled && animateOut.Enabled && layerTools.Enabled,"Explicit selection must restore OUT and CUT.");
            StopPlayback("Done");
        }
    }
}
