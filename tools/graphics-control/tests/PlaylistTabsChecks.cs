using System;
using System.Collections.Generic;
using System.IO;
using System.Windows.Forms;

namespace MadarGraphics
{
    internal static class PlaylistTabsChecks
    {
        internal static void Run(string sample)
        {
            using (var window=new ControlWindow { Opacity=0,ShowInTaskbar=false })
            {
                window.Show();
                window.CheckLocalPlaylists(sample);
            }
            Console.WriteLine("PASS local multi-open, preserved selection/query/drafts, independent matching names, blocked switch while active, close and remote isolation.");
        }
    }

    public sealed partial class ControlWindow
    {
        internal void CheckLocalPlaylists(string sample)
        {
            var first=MadarGraphics.Show.Read(sample);
            var second=MadarGraphics.Show.Read(sample);
            LoadShow(first);
            next.PerformClick();
            search.Text="عمر";
            inlineDraft.Text="لؤي";
            LoadShow(second);
            SafetyChecks.Assert(openTabs.Count==2 && playlists.Enabled && Selection.Number==1 &&
                search.Text=="" && draft==null && inlineDraft.Text=="مريم","Second file borrowed first tab state.");
            inlineDraft.Text="سعيد";
            playlists.SelectedIndex=0;
            SafetyChecks.Assert(loaded==first && Selection.Number==2 && search.Text=="عمر" &&
                inlineDraft.Text=="لؤي" && !Active,"Failed to restore first tab.");
            playlists.SelectedIndex=1;
            SafetyChecks.Assert(loaded==second && inlineDraft.Text=="سعيد","Second tab lost edits.");
            inlineReset.PerformClick();
            StartConfirmed(new List<Cue>{ Selected },false);
            var scene=running[0];
            playlists.SelectedIndex=0;
            closePlaylist.PerformClick();
            LoadShow(first);
            SafetyChecks.Assert(Active && running[0]==scene && loaded==second && !playlists.Enabled &&
                !closePlaylist.Enabled && !addPlaylist.Enabled && playlists.SelectedIndex==1,"Changed program through tabs.");
            StopPlayback("done");
            closePlaylist.PerformClick();
            SafetyChecks.Assert(loaded==first && inlineDraft.Text=="لؤي","Closing second file discarded first tab.");
            inlineReset.PerformClick();
            closePlaylist.PerformClick();
            SafetyChecks.Assert(loaded==null && currentTab==null && !take.Enabled && !closePlaylist.Enabled &&
                Selection==null && entries.Count==0 && inlineDraft.Text=="" && !Active,"Last closed file remained actionable.");
            OpenLocalPlaylists(new[]{sample+".missing",sample,Path.Combine(Path.GetDirectoryName(sample),"studio.madar.json")});
            SafetyChecks.Assert(openTabs.Count==2 && playlists.SelectedIndex==0 && status.Text.Contains("تعذّر") &&
                !Active && !physical,"Mixed-validity file open or no-play guarantee failed.");
            LoadShow(MadarGraphics.Show.Parse(File.ReadAllText(sample)));
            SafetyChecks.Assert(openTabs.Count==2 && currentTab==null && !closePlaylist.Enabled &&
                !localSource && playlists.Items.Count==3,"Remote source was added to the local document list.");
            LoadShow(first);
            SafetyChecks.Assert(openTabs.Count==3 && playlists.Items.Count==3 && draft==null &&
                localSource && loaded==first && !Active,"Remote state escaped into local tabs.");
        }
    }
}
