using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

namespace MadarGraphics
{
    internal static class PlaylistDropChecks
    {
        internal static void Run(string sample)
        {
            string folder=Path.Combine(Path.GetTempPath(),"Madar-Drop-"+Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(folder);
            try
            {
                string first=Path.Combine(folder,"A.madar.json"), second=Path.Combine(folder,"B.MADAR.JSON");
                string broken=Path.Combine(folder,"C.madar.json");
                File.Copy(sample,first);
                File.Copy(sample,second);
                File.WriteAllText(broken,"{bad");
                using (var window=new ControlWindow(Path.Combine(folder,"device.dpapi")) { Opacity=0,ShowInTaskbar=false })
                {
                    window.Show();
                    window.Size=new Size(1366,768);
                    Application.DoEvents();
                    window.CheckPlaylistDrops(first,second,broken);
                }
                SafetyChecks.Assert(File.ReadAllText(first)==File.ReadAllText(sample) &&
                    File.ReadAllText(second)==File.ReadAllText(sample) && !File.Exists(Path.Combine(folder,"device.dpapi")),
                    "Drops modified a source or wrote credentials");
            }
            finally { Directory.Delete(folder,true); }
            Console.WriteLine("PASS file and row drops, batch validation, tab/session order, cue IDs, sheets, drafts, playback and linked restrictions");
        }
    }

    public sealed partial class ControlWindow
    {
        private static void InputEvent(Control target,string method,EventArgs args)
        {
            typeof(Control).GetMethod(method,BindingFlags.Instance | BindingFlags.NonPublic).Invoke(target,new[]{args});
        }

        private static DragDropEffects FileDrop(Control target,Point p,params string[] paths)
        {
            var data=new DataObject();
            data.SetData(DataFormats.FileDrop,false,paths);
            var point=target.PointToScreen(p);
            var e=new DragEventArgs(data,1,point.X,point.Y,DragDropEffects.Copy,DragDropEffects.None);
            InputEvent(target,"OnDragEnter",e);
            InputEvent(target,"OnDragOver",e);
            InputEvent(target,"OnDragDrop",e);
            return e.Effect;
        }

        private sealed partial class ListDrop
        {
            // Send the native control events on a hidden window, without taking
            // over the operator's pointer, initiating a shell drag or using the clipboard.
            internal bool Simulate(int index,int destination,Action between)
            {
                var start=list.GetItemRectangle(index);
                list.SelectedIndex=index;
                InputEvent(list,"OnMouseDown",new MouseEventArgs(MouseButtons.Left,1,8,start.Top+5,0));
                if (!SourceValid()) return false;
                dragging=true;
                try
                {
                    var end=list.GetItemRectangle(destination);
                    var p=list.PointToScreen(new Point(30,index>destination ? end.Top+7 : end.Bottom-7));
                    var data=new DataObject(format,"row");
                    var e=new DragEventArgs(data,1,p.X,p.Y,DragDropEffects.Move,DragDropEffects.None);
                    InputEvent(list,"OnDragEnter",e);
                    InputEvent(list,"OnDragOver",e);
                    SafetyChecks.Assert(slot==(index>destination?destination:destination+1) &&
                        e.Effect==DragDropEffects.Move,"Wrong insertion edge");
                    list.Refresh();
                    if (between!=null) between();
                    InputEvent(list,"OnDragDrop",e);
                    SafetyChecks.Assert(slot==-1,"Drop indicator remained after drop");
                    return e.Effect==DragDropEffects.Move;
                }
                finally { Reset(); }
            }
        }

        internal void CheckPlaylistDrops(string first,string second,string broken)
        {
            var rows=(ListDrop)queue.Tag;
            SafetyChecks.Assert(AllowDrop && queue.AllowDrop && FileDrop(this,Point.Empty,first,broken)==DragDropEffects.None &&
                FileDrop(queue,Point.Empty,first+".txt")==DragDropEffects.None && openTabs.Count==0,"Invalid or mixed drop partially loaded");
            SafetyChecks.Assert(FileDrop(queue,Point.Empty,first,second)==DragDropEffects.Copy && openTabs.Count==2 && !Active,
                "Local drag did not open distinct tabs");
            var a=entries[0]; var b=entries[1];
            var sheet=new CueRows();
            sheet.Values.Add(a.Cue.Values);
            sheets.Add(a.Number,sheet);
            inlineDraft.Text="نديم";
            SafetyChecks.Assert(rows.Simulate(0,1,null) && queue.Items[1]==a && Selection==a && a.Number==1 &&
                entries[0]==a && inlineDraft.Text=="نديم" && sheets[1]==sheet && queueCount.Text.Contains("الجلسة") &&
                loaded.Stories[0].Cues[0]==a.Cue && a.DisplayNumber==2 && !Active,"Move changed identity or content");
            playlists.SelectedIndex=1;
            SafetyChecks.Assert(Selection.Number==1 && sheets.Count==0,"Order leaked across tabs");
            playlists.SelectedIndex=0;
            SafetyChecks.Assert(Selected==a.Cue && queue.SelectedIndex==1 && inlineDraft.Text=="نديم" && sheets[1]==sheet,
                "Tab lost session order, selection or linked draft");
            queueUp.PerformClick();
            SafetyChecks.Assert(queue.SelectedIndex==0 && Selected==a.Cue,"Up button failed");
            queueDown.PerformClick();
            SafetyChecks.Assert(queue.SelectedIndex==1 && Selected==a.Cue,"Down button failed");
            search.Text="عمر";
            SafetyChecks.Assert(!CanSortQueue && !queueUp.Enabled && !queueDown.Enabled && Selected==b.Cue,"Filtered list editable");
            search.Clear();
            SafetyChecks.Assert(rows.Simulate(1,0,null) && Selected==a.Cue,"Reverse drag failed");
            inlineReset.PerformClick();
            SafetyChecks.Assert(!rows.Simulate(0,1,()=>StartConfirmed(new List<Cue>{ Selected },false)) &&
                Active && running[0].Cue==a.Cue && !queueDown.Enabled && queue.SelectedIndex==0,
                "Program changed when a drag became stale");
            var run=running[0];
            SafetyChecks.Assert(FileDrop(queue,Point.Empty,second)==DragDropEffects.None && running[0]==run &&
                openTabs.Count==2,"Drop during playback replaced the rundown");
            StopPlayback("done");
            ExerciseDialog(()=>playlist.PerformClick(),dialog=>{
                var list=(ListBox)FindControl(dialog,c=>c.AccessibleName=="أخبار قائمتي");
                SafetyChecks.Assert(FileDrop(list,Point.Empty,first,second)==DragDropEffects.Copy && collection.Items.Count==2,
                    "Composer did not add files");
                var original=collection.Items[0];
                SafetyChecks.Assert(((ListDrop)list.Tag).Simulate(0,1,null) && collection.Items[1]==original,
                    "Composer row was rebuilt or moved to the wrong slot");
                PresetClick(dialog,"نقل لأعلى");
                SafetyChecks.Assert(collection.Items[0]==original,"Composer button move failed");
                FileDrop(list,new Point(12,list.GetItemRectangle(0).Top+3),second);
                SafetyChecks.Assert(collection.Items[1]==original && collection.Items.Count==3,"Drop did not insert before target");
                FileDrop(list,Point.Empty,first,broken);
                SafetyChecks.Assert(collection.Items.Count==3 && !Active && Selected==a.Cue,"Failed batch replaced composer or output");
                dialog.DialogResult=DialogResult.Cancel;
            });
            var incoming=MadarGraphics.Show.Parse(File.ReadAllText(first));
            LoadShow(incoming);
            SafetyChecks.Assert(!CanSortQueue && FileDrop(this,Point.Empty,second)==DragDropEffects.None &&
                loaded==incoming && currentTab==null && !queueDown.Enabled && !physical && output==null && feed==null,
                "Linked content or output was changed");
        }
    }
}
