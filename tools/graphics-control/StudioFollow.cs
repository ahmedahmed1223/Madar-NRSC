using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Security.Cryptography;
using System.Windows.Forms;
using MadarStudioSync;

namespace MadarGraphics
{
    // Source selection belongs to the Windows operator. A downloaded rundown
    // and the clock itself can never supply a directory or activate follow.
    internal static class StudioPreference
    {
        internal const string Local="local", FileName="studio-link-v1.dpapi";
        private static readonly byte[] purpose=Encoding.UTF8.GetBytes("MadarGraphics.StudioLink.v1");
        private static readonly UTF8Encoding utf8=new UTF8Encoding(false,true);

        internal static bool FolderValid(string value)
        {
            if (String.IsNullOrWhiteSpace(value) || value.Length>230 ||
                !Regex.IsMatch(value,@"\A(?:[A-Za-z]:\\|\\\\[A-Za-z0-9_.-]+\\[^\\]+)") ||
                value.IndexOfAny(Path.GetInvalidPathChars())>=0 || value.IndexOfAny(new[]{'*','?','/'})>=0) return false;
            string rest=value.Substring(value[1]==':'?3:2);
            if (rest.Length==0) return value[1]==':';
            foreach(string part in rest.TrimEnd('\\').Split('\\'))
                if (part.Length==0 || part!=part.Trim() || part.EndsWith(".") || part.Contains(":") ||
                    Regex.IsMatch(part,@"[\p{Cc}\p{Cf}]")) return false;
            return true;
        }

        internal static string Read(string profile)
        {
            if (profile==null) return "";
            string path=Path.Combine(Path.GetDirectoryName(profile),FileName);
            FileAttributes flags;
            try { flags=File.GetAttributes(path); }
            catch(FileNotFoundException) { return ""; }
            catch(DirectoryNotFoundException) { return ""; }
            LocalLibrary.Folder(Path.GetDirectoryName(path),false);
            if ((flags&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=0 ||
                new FileInfo(path).Length>4096) throw new InvalidDataException();
            string stored=utf8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(path),purpose,DataProtectionScope.CurrentUser));
            if (stored!="" && stored!=Local && !FolderValid(stored)) throw new InvalidDataException();
            return stored;
        }

        internal static void Save(string profile,string before,string value)
        {
            if (value!="" && value!=Local && !FolderValid(value)) throw new InvalidDataException();
            if (profile==null) return;
            string folder=LocalLibrary.Folder(Path.GetDirectoryName(profile),true);
            string path=Path.Combine(folder,FileName), temp=TemporaryFiles.NewName(folder,"operator");
            byte[] bytes=ProtectedData.Protect(utf8.GetBytes(value),purpose,DataProtectionScope.CurrentUser);
            bool created=false;
            try
            {
                using(var output=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                    created=true;
                    output.Write(bytes,0,bytes.Length);
                    output.Flush(true);
                }
                if (Read(profile)!=before) throw new IOException();
                if (File.Exists(path)) File.Replace(temp,path,null);
                else File.Move(temp,path);
                created=false;
            }
            finally { if (created) File.Delete(temp); }
        }
    }

    public sealed partial class ControlWindow
    {
        private readonly StudioFollower studioFollower=new StudioFollower();
        private readonly Timer studioTimer=new Timer { Interval=150 };
        private readonly TableLayoutPanel sourceBars=Grid(new[]{-100},new[]{0,0});
        private readonly TableLayoutPanel studioBar=Grid(new[]{-100,167},new[]{-100});
        private readonly Label studioStatus=Caption("");
        private readonly Button studioToggle=Action(Ui.T("متابعة Playout"));
        private string studioSource="", studioSession;
        private bool studioReadError;
        private long studioTake;
        private Story studioStory;
        private bool StudioEnabled { get { return studioSource.Length!=0; } }
        private bool StudioScope
        {
            get {
                if (loaded==null || String.IsNullOrWhiteSpace(loaded.BulletinId) || !Allowed || ConnectionOffline) return false;
                if (loaded.FromFile) return currentTab!=null && currentTab.Document==loaded && loaded.LocalRowsId!=null;
                if (sourceFingerprint!=null) return DeviceMatchesLoaded && device.Connected;
                return session==null || (session.Following && session.Current==loaded && !session.Expired);
            }
        }
        private bool CanFollowStudio
        {
            get { return StudioScope && !Active && !physical && !blocked && !timed && !OgrafRunning &&
                Selected!=null && search.TextLength==0 && draft==null && !invalidField && pendingText.Count==0 && !UnsavedRows(); }
        }

        private void BuildStudioBar()
        {
            studioToggle.Margin=new Padding(5,2,5,2);
            studioToggle.Click+=delegate { workMode.SelectedIndex=FollowStudio?0:5; };
            studioBar.Controls.Add(studioStatus,0,0);
            studioBar.Controls.Add(studioToggle,1,0);
            sourceBars.Controls.Add(followBar,0,0);
            sourceBars.Controls.Add(studioBar,0,1);
            FullRow(sourceBars,2);
        }

        private Control StudioSettings(Form dialog,System.Action changed,out Func<string> selected)
        {
            var page=Grid(new[]{-40,-60},new[]{52,50,46,49,75,-100});
            int modeIndex=!StudioEnabled?0:studioSource==StudioPreference.Local?1:2;
            var source=Choice(Ui.T("مصدر Playout"),new[]{Ui.T("معطّل"),Ui.T("هذا الكمبيوتر"),
                Ui.T("شبكة محلية · مجلد مشترك")},modeIndex);
            Field(page,source.AccessibleName,source,0);
            var browse=Action(Ui.T("اختيار مجلد الاستوديو"));
            page.Controls.Add(browse,0,1);page.SetColumnSpan(browse,2);
            var folder=new TextBox { ReadOnly=true,BackColor=Ink,ForeColor=Color.White,RightToLeft=RightToLeft.No,
                Dock=DockStyle.Fill,Margin=new Padding(8,7,8,0),AccessibleName=Ui.T("مجلد الاستوديو") };
            page.Controls.Add(folder,0,2);page.SetColumnSpan(folder,2);
            string shared=modeIndex==2?studioSource:"";
            System.Action update=delegate {
                folder.Text=source.SelectedIndex==1?StudioFollower.LocalDirectory:source.SelectedIndex==2?shared:"";
                browse.Enabled=source.SelectedIndex==2 && !studioReadError;
            };
            source.SelectedIndexChanged+=delegate { update(); };
            browse.Click+=delegate {
                using(var picker=new FolderBrowserDialog { ShowNewFolderButton=false,
                    Description=Ui.T("اختر المجلد الذي ينشر فيه Playout ساعة الاستوديو.") }) {
                    if (picker.ShowDialog(dialog)!=DialogResult.OK) return;
                    shared=picker.SelectedPath;
                    update();
                    changed();
                }
            };
            source.Enabled=!studioReadError;
            update();
            selected=()=>source.SelectedIndex==0?"":source.SelectedIndex==1?StudioPreference.Local:
                StudioPreference.FolderValid(shared)?shared:null;
            SectionNote(page,studioReadError?Ui.T("تعذّرت قراءة إعدادات ربط الاستوديو. بقي الربط معطّلًا."):
                Ui.T("اختر نفس المجلد في Playout. قد يكون مجلد شبكة أو محركًا معيّنًا في ويندوز."),3);
            SectionNote(page,Ui.T("في الوضع اليدوي تشير العلامة الذهبية إلى الخبر المطابق. لمتابعته تلقائيًا احفظ المصدر ثم اختر «متابعة Playout»."),4);
            SectionNote(page,Ui.T("تقتصر المتابعة على المعاينة عند تطابق معرّفي النشرة والخبر. يبقى الدخول والخروج بيد المشغّل. تبدأ كل جلسة في الوضع اليدوي."),5);
            return page;
        }

        private void RefreshStudioBar(bool deviceVisible)
        {
            bool visible=StudioEnabled || studioReadError;
            studioBar.Visible=visible;
            int first=deviceVisible?44:0, second=visible?34:0;
            sourceBars.RowStyles[0].Height=first;
            sourceBars.RowStyles[1].Height=second;
            body.RowStyles[2].Height=first+second;
        }

        private void SetupStudio()
        {
            studioTimer.Tick+=delegate { UpdateStudio(true); };
            try { SetStudioSource(StudioPreference.Read(devicePath)); }
            catch(Exception) { studioReadError=true; }
        }

        private void SetStudioSource(string value)
        {
            if (FollowStudio) workMode.SelectedIndex=0;
            studioTimer.Stop();
            studioStory=null;
            studioSession=null;
            studioSource=value;
            studioFollower.Configure(value==StudioPreference.Local ? StudioFollower.LocalDirectory : value);
            if (StudioEnabled) studioTimer.Start();
            queue.Invalidate();
        }

        private Entry StudioMatch(StudioFrame frame,out string text)
        {
            text=Ui.T("بانتظار إشارة Playout صالحة");
            if (frame==null) return null;
            if (frame.State=="idle") { text=Ui.T("لا خبر جارٍ في Playout"); return null; }
            if (!StudioScope || loaded.BulletinId!=frame.ShowId) {
                text=Ui.T("النشرة غير مطابقة أو غير متاحة");
                return null;
            }
            if (search.TextLength>0) { text=Ui.T("امسح البحث لمطابقة الخبر"); return null; }
            text=Ui.T("لا مطابقة فريدة لمعرّف الخبر");
            Story match=null;
            foreach(var story in loaded.Stories) {
                if (story.Id!=frame.StoryId) continue;
                if (match!=null) return null;
                match=story;
            }
            if (match==null) return null;
            var entry=entries.Find(e=>e.Story==match);
            if (entry==null || !queue.Items.Contains(entry)) return null;
            text=(frame.State=="paused"?Ui.T("متوقف مؤقتًا"):frame.State=="held"?Ui.T("آخر لقطة"):Ui.T("قيد التشغيل"))+
                "  ·  "+match.Title;
            return entry;
        }

        private void UpdateStudio(bool select)
        {
            if (loading || IsDisposed || Disposing || (!StudioEnabled && !studioReadError)) return;
            string text;
            var frame=studioFollower.Latest;
            var entry=StudioMatch(frame,out text);
            if (studioReadError) text=Ui.T("تعذّرت قراءة إعدادات ربط الاستوديو. بقي الربط معطّلًا.");
            var match=entry==null ? null : entry.Story;
            if (studioStory!=match) { studioStory=match; queue.Invalidate(); }
            studioToggle.Text=FollowStudio?Ui.T("العودة لليدوي"):Ui.T("متابعة Playout");
            studioToggle.Enabled=FollowStudio || (StudioEnabled && CanFollowStudio);
            studioStatus.ForeColor=entry==null?Pale:Color.Gold;
            studioStatus.Text=(FollowStudio?Ui.T("متابعة Playout"):Ui.T("إشارة Playout"))+"  ·  "+text;
            if (!FollowStudio) { studioSession=null; return; }
            if (entry==null || !CanFollowStudio)
            {
                studioSession=null;
                status.Text=Ui.T("لا متابعة مؤكّدة. بقي آخر اختيار. Esc للعودة لليدوي.");
                previewInfo.ForeColor=Red;
                return;
            }
            if (!select || !Enabled || !Visible || WindowState==FormWindowState.Minimized) return;
            // Never act on NextId or a heartbeat. Selecting a row is the only
            // effect of following. Neither playback nor a layer can be invoked.
            if (frame.Session!=studioSession || frame.Take!=studioTake || Selection!=entry)
            {
                studioSession=frame.Session;
                studioTake=frame.Take;
                if (Selection!=entry) queue.SelectedItem=entry;
            }
            previewInfo.ForeColor=Pale;
            status.Text=Ui.T("متابعة للمعاينة فقط. اضغط Esc للعودة لليدوي.");
        }
    }
}
