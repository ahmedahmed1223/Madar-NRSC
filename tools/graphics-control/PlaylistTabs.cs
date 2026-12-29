using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        // Only local documents may be revisited this way. A device snapshot,
        // follow token, armed output or playback clock never becomes tab state.
        private sealed class LocalPlaylist
        {
            internal MadarGraphics.Show Document;
            internal string Query="";
            internal int Position;
            internal List<int> Order;
            internal readonly HashSet<Cue> Finished=new HashSet<Cue>();
            internal readonly Dictionary<int,Dictionary<string,string>> Drafts=new Dictionary<int,Dictionary<string,string>>();
            internal readonly Dictionary<int,CueRows> Sheets=new Dictionary<int,CueRows>();
            internal CueRowStore RowStore;
        }
        private readonly List<LocalPlaylist> openTabs=new List<LocalPlaylist>();
        private LocalPlaylist currentTab;
        private readonly ComboBox playlists=new ComboBox {
            AccessibleName=Ui.T("قوائم التشغيل المفتوحة"), FlatStyle=FlatStyle.Flat, DrawMode=DrawMode.OwnerDrawFixed,
            DropDownStyle=ComboBoxStyle.DropDownList, BackColor=Ink, ForeColor=Color.White,
            Margin=new Padding(6,5,4,2), Dock=DockStyle.Fill, DropDownWidth=420
        };
        private readonly Button addPlaylist=Action("+"), closePlaylist=Action("×");
        private bool refreshingTabs;

        private Control BuildPlaylistTabs()
        {
            var row=Grid(new[]{-100,37,37},new[]{-100});
            DarkList(playlists);
            addPlaylist.AccessibleName=Ui.T("فتح قوائم تشغيل محلية");
            closePlaylist.AccessibleName=Ui.T("إغلاق القائمة الحالية");
            addPlaylist.Margin=closePlaylist.Margin=new Padding(2,2,2,2);
            var buttonFont=new Font(Font.FontFamily,13F,FontStyle.Bold);
            addPlaylist.Font=closePlaylist.Font=buttonFont;
            row.Disposed+=delegate { buttonFont.Dispose(); };
            shortcuts.SetToolTip(addPlaylist,addPlaylist.AccessibleName);
            shortcuts.SetToolTip(closePlaylist,closePlaylist.AccessibleName);
            row.Controls.Add(playlists,0,0);
            row.Controls.Add(addPlaylist,1,0);
            row.Controls.Add(closePlaylist,2,0);
            addPlaylist.Click+=delegate { open.PerformClick(); };
            closePlaylist.Click+=delegate {
                if (currentTab==null || ExitRisk) return;
                var closing=currentTab;
                bool edited=UnsavedRows();
                if (edited && MessageBox.Show(this,
                    Ui.T("ستفقد التعديلات المحلية غير المحفوظة في هذه القائمة فقط. هل تريد إغلاقها؟"),
                    Ui.T("إغلاق القائمة"),MessageBoxButtons.YesNo,MessageBoxIcon.Warning,
                    MessageBoxDefaultButton.Button2)!=DialogResult.Yes) return;
                if (closing==currentTab && !ExitRisk) CloseCurrentPlaylist();
            };
            playlists.SelectedIndexChanged+=delegate {
                if (refreshingTabs) return;
                int i=playlists.SelectedIndex;
                if (i<0 || i>=openTabs.Count || openTabs[i]==currentTab) return;
                var target=openTabs[i];
                if (!CanChangePlaylist() || !openTabs.Contains(target)) { ShowPlaylistTabs(); return; }
                CaptureCurrentPlaylist();
                ActivateShow(target.Document,null,false,target);
            };
            ShowPlaylistTabs();
            return row;
        }

        private bool CanChangePlaylist(Form owner=null)
        {
            if (ExitRisk) return false;
            if (invalidField || (loaded!=null && currentTab==null))
            {
                string message=currentTab==null ? Ui.T("فتح قائمة محلية يحلّ محل القائمة الواردة وينهي متابعتها. هل تريد المتابعة؟") :
                    Ui.T("لن يُحفظ الحقل غير الصالح. هل تريد الانتقال إلى قائمة أخرى؟");
                if (MessageBox.Show(owner??this,message,Ui.T("تبديل القائمة"),MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes) return false;
            }
            return !ExitRisk;
        }

        private void ShowPlaylistTabs()
        {
            refreshingTabs=true;
            playlists.BeginUpdate();
            try
            {
                playlists.Items.Clear();
                foreach (var tab in openTabs)
                    playlists.Items.Add((playlists.Items.Count+1)+" · "+tab.Document.Title);
                if (currentTab==null)
                    playlists.Items.Add(loaded==null ? Ui.T("افتح قائمة تشغيل") : Ui.T("وارد مدار"));
                playlists.SelectedIndex=currentTab==null ? playlists.Items.Count-1 : openTabs.IndexOf(currentTab);
            }
            finally { playlists.EndUpdate(); refreshingTabs=false; }
            RefreshPlaylistTabs();
        }

        private void RefreshPlaylistTabs()
        {
            bool available=!ExitRisk;
            playlists.Enabled=available && playlists.Items.Count>1;
            closePlaylist.Enabled=available && currentTab!=null;
            open.Enabled=addPlaylist.Enabled=available;
        }

        private void CaptureCurrentPlaylist()
        {
            if (currentTab==null) return;
            currentTab.Query=search.Text;
            currentTab.Position=Selection==null ? 0 : Selection.Number;
            currentTab.Finished.Clear();
            currentTab.Finished.UnionWith(completed);
            currentTab.Drafts.Clear();
            foreach(var item in pendingText) currentTab.Drafts[item.Key.Number]=item.Value;
        }

        private void RestorePlaylist(LocalPlaylist tab)
        {
            // A new remote snapshot starts empty even if the previous file
            // had identical cue titles, identifiers or ordering.
            sheets=tab==null ? new Dictionary<int,CueRows>() : tab.Sheets;
            if (tab!=null && tab.RowStore==null && devicePath!=null && tab.Document.LocalRowsId!=null) {
                tab.RowStore=new CueRowStore(devicePath,tab.Document.LocalRowsId);
                tab.RowStore.Restore(tab,entries);
            }
            firstLoadedEntry=entries.Count==0 ? null : entries[0];
            editingEntry=null;
            fieldKeys.Clear();
            syncingField=true;
            try { fieldChooser.Items.Clear(); inlineDraft.Clear(); }
            finally { syncingField=false; }
            invalidField=false;
            draft=null;
            pendingText.Clear();
            search.Text=tab==null ? "" : tab.Query;
            if (tab==null) return;
            completed.UnionWith(tab.Finished);
            foreach(var item in tab.Drafts)
                if (item.Key>0 && item.Key<=entries.Count) pendingText[entries[item.Key-1]]=item.Value;
        }

        private LocalPlaylist RegisterPlaylist(MadarGraphics.Show document)
        {
            var tab=new LocalPlaylist { Document=document };
            int previous=openTabs.FindIndex(t=>t.Document==document);
            if (previous>=0) openTabs[previous]=tab;
            else openTabs.Add(tab);
            return tab;
        }

        private void OpenLocalPlaylists(string[] files)
        {
            if (ExitRisk) return;
            int skipped=0;
            var documents=new List<MadarGraphics.Show>();
            foreach(string file in files)
            {
                try { documents.Add(MadarGraphics.Show.Read(file)); }
                catch (Exception) { ++skipped; }
            }
            OpenDocuments(documents);
            if (skipped>0) status.Text=Ui.T("تعذّر فتح ")+skipped+Ui.T(" من الملفات المحددة. تحقّق من صيغة قوائم التشغيل.");
        }

        private void OpenDocuments(List<MadarGraphics.Show> documents)
        {
            if (ExitRisk || documents.Count==0) return;
            CaptureCurrentPlaylist();
            var first=RegisterPlaylist(documents[0]);
            for (int i=1;i<documents.Count;i++) RegisterPlaylist(documents[i]);
            ActivateShow(first.Document,null,false,first);
        }

        private void CloseCurrentPlaylist()
        {
            if (currentTab==null || ExitRisk) return;
            int index=openTabs.IndexOf(currentTab);
            openTabs.RemoveAt(index);
            if (openTabs.Count>0)
            {
                var nextTab=openTabs[Math.Min(index,openTabs.Count-1)];
                ActivateShow(nextTab.Document,null,false,nextTab);
                return;
            }
            if (AutomaticPreview) workMode.SelectedIndex=0;
            currentTab=null;
            loaded=null;
            localSource=false;
            heading.Text=Ui.T("قائمة تشغيل الجرافيك");
            entries.Clear();
            completed.Clear();
            loading=true;
            try { RestorePlaylist(null); layers.Items.Clear(); }
            finally { loading=false; }
            ShowPlaylistTabs();
            Filter();
            status.Text=Ui.T("افتح قائمة محلية أو استلم نشرة من مدار.");
        }
    }
}
