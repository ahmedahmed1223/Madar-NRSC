using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using MadarStudioSync;

namespace MadarGraphics
{
    internal static class StudioFollowChecks
    {
        internal static void Run(string sample)
        {
            string folder=Path.Combine(Path.GetTempPath(),"CGSync-"+Guid.NewGuid().ToString("N"));
            string profile=Path.Combine(folder,"device.dpapi");
            string link=Path.Combine(folder,StudioPreference.FileName);
            string source=Path.Combine(folder,"TEST");
            Directory.CreateDirectory(source);
            bool language=Ui.English;
            try
            {
                foreach(string bad in new[]{@"x", @"\tmp", @"C:tmp", @"\\host", @"\\host\..\file", @"\\.\pipe\x",
                    @"\\?\C:\studio", @"\\a@b\share", @"C:\studio:alt", @"C:\..\studio", "https://host/path"})
                    SafetyChecks.Assert(!StudioPreference.FolderValid(bad),"Invalid studio directory accepted");
                SafetyChecks.Assert(StudioPreference.FolderValid(@"\\news01\shared\استوديو") &&
                    StudioPreference.FolderValid(@"Z:\Madar") && StudioPreference.Read(profile)=="","Studio path or default");
                using(var w=new ControlWindow(profile) {Opacity=0,ShowInTaskbar=false}) {
                    w.Show();
                    w.CheckStudioDisabled();
                }
                SafetyChecks.Assert(!File.Exists(link),"Cancel persisted a studio source");
                StudioPreference.Save(profile,"",StudioPreference.Local);
                SafetyChecks.Assert(StudioPreference.Read(profile)==StudioPreference.Local,"This PC setting failed");
                StudioPreference.Save(profile,StudioPreference.Local,source);
                SafetyChecks.Assert(!Encoding.UTF8.GetString(File.ReadAllBytes(link)).Contains(source),"Unprotected studio path");
                var file=Path.Combine(Path.GetDirectoryName(sample),"studio.madar.json");
                using(var w=new ControlWindow(profile) {Opacity=0,ShowInTaskbar=false}) {
                    w.Show();
                    w.CheckStudioFollowing(file,source);
                }
                SafetyChecks.Assert(StudioPreference.Read(profile)=="" && !File.Exists(profile),"Source or credentials changed");
                string writer=Environment.GetEnvironmentVariable("MADAR_TEST_STUDIO_WRITER");
                if (!String.IsNullOrWhiteSpace(writer)) {
                    StudioPreference.Save(profile,"",source);
                    using(var w=new ControlWindow(profile) { Opacity=0,ShowInTaskbar=false }) {
                        w.Show();
                        w.CheckStudioPublisher(writer,file,source);
                    }
                }
                File.WriteAllText(link,"corrupt");
                using(var w=new ControlWindow(profile) {Opacity=0,ShowInTaskbar=false}) {
                    w.Show();
                    w.CheckStudioDamaged();
                }
                SafetyChecks.Assert(File.ReadAllText(link)=="corrupt","Overwrote damaged preferences");
            }
            finally { Ui.English=language; Directory.Delete(folder,true); }
            Console.WriteLine("PASS isolated Studio link source, manual, follow, exact IDs, expiry, preview-only, restrictions and shutdown");
        }
    }

    public sealed partial class ControlWindow
    {
        private void CheckStudioPage(int expect,bool save)
        {
            ExerciseDialog(()=>operatorSettings.PerformClick(),dialog=>{
                var nav=(ListBox)FindControl(dialog,c=>c.AccessibleName==Ui.T("أقسام إعدادات الكنترول"));
                nav.SelectedIndex=5;
                var box=(ComboBox)FindControl(dialog,c=>c.AccessibleName==Ui.T("مصدر Playout"));
                var browse=(Button)FindControl(dialog,c=>c.Text==Ui.T("اختيار مجلد الاستوديو"));
                SafetyChecks.Assert(box.SelectedIndex==expect && browse.Enabled==(expect==2),"Source settings did not restore");
                if (!save)
                {
                    box.SelectedIndex=1;
                    SafetyChecks.Assert(!browse.Enabled,"Local source requested a share");
                    box.SelectedIndex=2;
                    PresetClick(dialog,Ui.T("حفظ الإعدادات"));
                    SafetyChecks.Assert(dialog.DialogResult==DialogResult.None && browse.Enabled,"LAN accepted without explicit folder");
                    box.SelectedIndex=1;
                }
                LanguageScreenshot(dialog,Ui.English?"MADAR_CG_SYNC_SETTINGS_EN":"MADAR_CG_SYNC_SETTINGS_AR");
                if (save) box.SelectedIndex=0;
                PresetClick(dialog,Ui.T(save?"حفظ الإعدادات":"إلغاء"));
            });
        }

        internal void CheckStudioDisabled()
        {
            CheckStudioPage(0,false);
            workMode.SelectedIndex=5;
            SafetyChecks.Assert(!StudioEnabled && !FollowStudio && !studioTimer.Enabled && !studioBar.Visible,"Studio opt-in bypass");
        }

        internal void CheckStudioDamaged()
        {
            SafetyChecks.Assert(studioReadError && !StudioEnabled && !studioTimer.Enabled && !studioToggle.Enabled,
                "Corrupt preference started follower");
        }

        internal void CheckStudioPublisher(string writer,string file,string dir)
        {
            LoadShow(MadarGraphics.Show.Read(file));
            studioToggle.PerformClick();
            var start=new System.Diagnostics.ProcessStartInfo(writer,"--network") {
                UseShellExecute=false, CreateNoWindow=true, WindowStyle=System.Diagnostics.ProcessWindowStyle.Hidden,
                RedirectStandardInput=true, RedirectStandardOutput=true
            };
            // .NET Framework chooses Console.InputEncoding for the redirected stream.
            // A BOM emitted by its default StreamWriter changes the first path character.
            var previousEncoding=Console.InputEncoding;
            System.Diagnostics.Process child;
            try {
                Console.InputEncoding=new UTF8Encoding(false);
                child=System.Diagnostics.Process.Start(start);
            } finally { Console.InputEncoding=previousEncoding; }
            using(var publisher=child)
            using(var input=publisher.StandardInput)
            {
                input.WriteLine(dir);
                string ready=publisher.StandardOutput.ReadLine();
                if (ready!="ready") {
                    input.Close();
                    publisher.WaitForExit(1000);
                    throw new Exception("Publisher startup: "+(ready??"none")+" exit "+(publisher.HasExited?publisher.ExitCode.ToString():"still open"));
                }
                var serializer=new JavaScriptSerializer();
                int takeNumber=0;
                foreach(string id in new[]{"demo0","demo1","demo4","demo5","demo5"})
                {
                    ++takeNumber;
                    for (int beat=0;beat<3;beat++)
                    {
                        var frame=new StudioFrame { Session=new string('1',32), State="playing", ShowId=loaded.BulletinId,
                            StoryId=id, Take=takeNumber, Sequence=takeNumber, Position=.18*beat, NextId="demo0", Beat=beat+1 };
                        input.WriteLine(serializer.Serialize(frame));
                        SafetyChecks.Assert(publisher.StandardOutput.ReadLine()=="ok","Writer rejected test frame");
                        System.Threading.Thread.Sleep(180);
                        Application.DoEvents();
                    }
                    SafetyChecks.Assert(FollowStudio && studioStory!=null && studioStory.Id==id && studioTake==takeNumber &&
                        Selection.Story==studioStory && !Active && !take.Enabled && !physical && feed==null &&
                        channels.Count==0 && output==null, "Published transition failed or affected output");
                }
                input.Close();
                SafetyChecks.Assert(publisher.WaitForExit(3000) && publisher.ExitCode==0,"Writer exit failed");
            }
            System.Threading.Thread.Sleep(1850);
            Application.DoEvents();
            SafetyChecks.Assert(studioFollower.Latest==null && studioStory==null && !take.Enabled &&
                Selection.Story.Id=="demo5","Stalled publisher retained active signal");
            Console.WriteLine("PASS real publisher in private folder: 4 stories, replay, expiry, no active output");
        }

        internal void CheckStudioFollowing(string path,string dir)
        {
            var show=MadarGraphics.Show.Read(path);
            LoadShow(show);
            SafetyChecks.Assert(studioSource==dir && studioBar.Visible && !AutomaticPreview && !Active,"Saved link auto-followed");
            var frame=new StudioFrame { Session=Guid.NewGuid().ToString("N"), ShowId=show.BulletinId,
                StoryId="demo1", NextId="demo4", State="playing", Sequence=1, Take=1 };
            string clockFile=Path.Combine(dir,StudioFrame.FileName);
            System.Action pulse=delegate {
                frame.Beat++;
                string temp=clockFile+".tmp";
                File.WriteAllText(temp,new JavaScriptSerializer().Serialize(frame));
                if (File.Exists(clockFile)) File.Replace(temp,clockFile,null); else File.Move(temp,clockFile);
                Application.DoEvents();
            };
            System.Action advance=delegate {
                frame.Sequence++;
                for (int i=0;i<14;i++) {
                    pulse(); System.Threading.Thread.Sleep(45); Application.DoEvents();
                    var seen=studioFollower.Latest;
                    if (seen!=null && seen.Sequence==frame.Sequence) { UpdateStudio(true); return; }
                }
                throw new Exception("Synthetic heartbeat not received");
            };
            pulse();
            System.Threading.Thread.Sleep(230);
            SafetyChecks.Assert(studioFollower.Latest==null,"One old file activated the link");
            advance();
            SafetyChecks.Assert(studioStory==show.Stories[1] && Selection.Story==show.Stories[0],"Manual selection moved");
            search.Text="demo";
            SafetyChecks.Assert(studioStory==null && !studioToggle.Enabled,"Matched within filtered rundown");
            search.Clear();
            inlineDraft.Text="اختبار مؤقت";
            workMode.SelectedIndex=5;
            SafetyChecks.Assert(!FollowStudio && draft!=null && inlineDraft.Text=="اختبار مؤقت","Lost manual edit");
            inlineReset.PerformClick();
            studioToggle.PerformClick();
            SafetyChecks.Assert(FollowStudio && Selection.Story==show.Stories[1] && Selected==show.Stories[1].Cues[0] &&
                !take.Enabled && !sequence.Enabled && !edit.Enabled && !queue.Enabled,"Follow did not select first exact match");
            var selected=Selection;
            frame.NextId="demo5";
            advance();
            SafetyChecks.Assert(Selection==selected && !Active && studioTake==1,"Standby changed current");
            frame.Take++;
            advance();
            SafetyChecks.Assert(studioTake==2 && Selection==selected,"Repeated take not recognized");
            LanguageScreenshot(this,"MADAR_CG_SYNC_AR");
            frame.Take++; frame.ShowId="wrong";
            advance();
            SafetyChecks.Assert(studioStory==null && Selection==selected && !take.Enabled,"Cross-show selection");
            frame.Take++; frame.ShowId=show.BulletinId; frame.StoryId="DEMO1";
            advance();
            SafetyChecks.Assert(studioStory==null && Selection==selected,"Case mismatch accepted");
            frame.Take++; frame.StoryId="demo4"; frame.State="paused";
            advance();
            SafetyChecks.Assert(Selection.Story==show.Stories[2] && !Active,"Pause match failed");
            frame.State="held";
            advance();
            var held=Selection;
            SwitchLanguage();
            SafetyChecks.Assert(Ui.English && FollowStudio && Selection==held && !Active,"Language reset studio state");
            // This synthetic publisher runs on the UI thread. Rebuilding the RTL
            // window can outlast the heartbeat, legitimately expiring the signal.
            // Resume the same held take before checking its translated status.
            advance();
            SafetyChecks.Assert(FollowStudio && studioTake==frame.Take && Selection==held && !Active &&
                studioStatus.Text.Contains("Held frame"),"Language lost the confirmed held frame");
            Size=MinimumSize;
            LanguageScreenshot(this,"MADAR_CG_SYNC_EN");
            File.Delete(clockFile);
            for (int i=0;i<12 && studioFollower.Latest!=null;i++) System.Threading.Thread.Sleep(45);
            UpdateStudio(true);
            SafetyChecks.Assert(studioStory==null && FollowStudio && !take.Enabled && Selection.Story==show.Stories[2],
                "Lost signal armed output or changed selection");
            PressEscape(this);
            SafetyChecks.Assert(!FollowStudio && workMode.SelectedIndex==0 && queue.Enabled,"Esc did not return to manual");
            var original=Selection;
            StartConfirmed(new List<Cue>{Selected},false);
            var displayed=running[0];
            frame.State="playing";frame.Take++;frame.StoryId="demo5";
            advance();
            workMode.SelectedIndex=5;
            SafetyChecks.Assert(Active && !FollowStudio && running[0]==displayed && Selection==original &&
                feed==null && output==null && !physical && channels.Count==0,"Follower disturbed program");
            StopPlayback("test");
            var incoming=MadarGraphics.Show.Parse(File.ReadAllText(path));
            LoadShow(incoming);
            advance();
            studioToggle.PerformClick();
            SafetyChecks.Assert(FollowStudio && Selection.Story.Id=="demo5" && !Active,"API rundown match failed");
            var duplicate=MadarGraphics.Show.Parse(File.ReadAllText(path));
            duplicate.Stories[0].Id="demo5";
            LoadShow(duplicate);
            advance();
            SafetyChecks.Assert(!FollowStudio && studioStory==null,"Accepted duplicate story IDs");
            frame.State="idle"; frame.StoryId="";
            advance();
            SafetyChecks.Assert(studioStory==null && !Active,"Idle followed standby");
            CheckStudioPage(2,true);
            SafetyChecks.Assert(!StudioEnabled && !studioTimer.Enabled && !studioBar.Visible,"Off did not stop follow");
        }
    }
}
