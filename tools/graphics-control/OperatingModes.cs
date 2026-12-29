using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace MadarGraphics
{
    internal static class Timecode25
    {
        internal static int Parse(string value)
        {
            if (value==null || !Regex.IsMatch(value,@"\A(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]:(?:[01][0-9]|2[0-4])\z"))
                return -1;
            return int.Parse(value.Substring(0,2))*3600000 + int.Parse(value.Substring(3,2))*60000 +
                int.Parse(value.Substring(6,2))*1000 + int.Parse(value.Substring(9,2))*40;
        }
        internal static int Read(string path)
        {
            try
            {
                if (String.IsNullOrEmpty(path) || !Regex.IsMatch(path,@"\A[A-Za-z]:\\[^:]+\.txt\z",RegexOptions.IgnoreCase)) return -1;
                LocalLibrary.Folder(Path.GetDirectoryName(path),false);
                var file=new FileInfo(path);
                if (!file.Exists || file.Length>16 || (file.Attributes & FileAttributes.ReparsePoint)!=0 ||
                    Math.Abs((DateTime.UtcNow-file.LastWriteTimeUtc).TotalSeconds)>2) return -1;
                using (var raw=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
                {
                    var bytes=new byte[17];
                    int count=raw.Read(bytes,0,bytes.Length);
                    if (count>=bytes.Length) return -1;
                    return Parse(Encoding.ASCII.GetString(bytes,0,count).TrimEnd('\r','\n'));
                }
            }
            catch (Exception) { return -1; }
        }
    }

    public sealed partial class ControlWindow
    {
        private readonly ComboBox workMode = new ComboBox { AccessibleName=Ui.T("نمط التشغيل"), Dock=DockStyle.Fill,
            DropDownStyle=ComboBoxStyle.DropDownList, FlatStyle=FlatStyle.Flat, BackColor=Ink, ForeColor=Color.White, Margin=new Padding(4,9,4,0) };
        private readonly Timer chaseTimer = new Timer { Interval=100 };
        private int chaseAt = -1;
        private bool readingClock;
        private string timecodePath;
        private bool UrgentMode { get { return workMode.SelectedIndex==2; } }
        private bool FollowingStory { get { return workMode.SelectedIndex==3; } }
        private bool Chasing { get { return workMode.SelectedIndex==4; } }
        private bool FollowStudio { get { return workMode.SelectedIndex==5; } }
        private bool AutomaticPreview { get { return FollowingStory || Chasing || FollowStudio; } }

        private static string[] ModeLabels()
        {
            return new[]{Ui.T("يدوي"),Ui.T("برامج · تجهيز التالي"),Ui.T("عاجل · أولوية أمامية"),Ui.T("متابعة الخبر · معاينة"),Ui.T("توقيت خارجي · معاينة"),Ui.T("متابعة Playout")};
        }
        private void SetupModes()
        {
            workMode.Items.AddRange(ModeLabels());
            workMode.DrawMode=DrawMode.OwnerDrawFixed;
            workMode.DrawItem+=delegate(object sender,DrawItemEventArgs e) {
                if (e.Index<0) return;
                bool selected=(e.State & DrawItemState.Selected)!=0;
                using (var brush=new SolidBrush(selected?Signal:Ink)) e.Graphics.FillRectangle(brush,e.Bounds);
                Cell(e.Graphics,(string)workMode.Items[e.Index],e.Bounds,Color.White,false);
            };
            workMode.SelectedIndex=0;
            chaseTimer.Tick += delegate { ReadTimecode(); };
            workMode.SelectedIndexChanged += delegate {
                if (relabeling) return;
                chaseTimer.Stop();
                timecodePath=null;
                chaseAt=-1;
                if (FollowStudio && (!StudioEnabled || !CanFollowStudio))
                {
                    workMode.SelectedIndex=0;
                    status.Text=!StudioEnabled ? Ui.T("فعّل ربط الاستوديو من الإعدادات أولًا.") :
                        Ui.T("راجع النشرة وأوقف العرض وامسح البحث وأنهِ التعديلات أولًا.");
                    return;
                }
                if (AutomaticPreview && (Active || physical || draft!=null || Selected==null || (FollowingStory && !DeviceMatchesLoaded)))
                {
                    workMode.SelectedIndex=0;
                    status.Text=Ui.T("أوقف العرض وأغلق التعديل أولًا. تتطلب متابعة الخبر نشرة محمّلة من الجهاز المرتبط.");
                    return;
                }
                previewClock.Reset();
                previewRange=null;
                motionCue=null;
                if (Chasing)
                {
                    using (var dialog=new OpenFileDialog { Title=Ui.T("توقيت الخبر من ملف محلي · HH:mm:ss:ff / 25"),Filter="Timecode (*.txt)|*.txt",RestoreDirectory=true })
                    {
                        if (dialog.ShowDialog(this)!=DialogResult.OK) { workMode.SelectedIndex=0; return; }
                        timecodePath=dialog.FileName;
                        chaseTimer.Start();
                        ReadTimecode();
                    }
                }
                if (device!=null && device.Connected && !device.Busy) deviceTimer.Interval=FollowingStory?2000:10000;
                FollowLiveStory();
                RefreshControls();
                if (FollowStudio) UpdateStudio(true);
                if (!AutomaticPreview && !Active) status.Text = UrgentMode ? Ui.T("العاجل يتكرّر فوق الطبقات العادية حتى OUT أو CUT.") :
                    workMode.SelectedIndex==1 ? Ui.T("بعد الدخول اليدوي تنتقل المعاينة إلى العنصر التالي.") : Ui.T("وضع يدوي · راجع العنصر ثم اضغط دخول.");
            };
        }

        private void FollowLiveStory()
        {
            if (!FollowingStory || !DeviceMatchesLoaded || !device.Connected || device.LiveStory==null ||
                Active || physical || draft!=null) return;
            var entry=entries.Find(e=>e.Story.Id==device.LiveStory);
            if (entry==null || (Selection!=null && Selection.Story==entry.Story)) return;
            if (search.TextLength>0) search.Clear();
            queue.SelectedItem=entry;
            previewClock.Restart();
            timer.Start();
        }

        private void RefreshModes()
        {
            bool locked=FollowingStory || FollowStudio;
            queue.Enabled=search.Enabled=!locked;
            if (locked) next.Enabled=previous.Enabled=false;
            workMode.Enabled=!timed;
            previewInfo.ForeColor=Pale;
            if (!AutomaticPreview) return;
            take.Text=Ui.T("معاينة فقط");
            if (FollowStudio) return;
            if (FollowingStory)
            {
                bool known=DeviceMatchesLoaded && device.Connected && device.LiveStory!=null;
                bool matches=known && Selection!=null && Selection.Story.Id==device.LiveStory;
                if (!matches)
                {
                    previewInfo.ForeColor=Red;
                    previewInfo.Text=Selection==null ? Ui.T("لا معاينة مطابقة") : Ui.T("معاينة سابقة · ") + Selection.Story.Title;
                }
                status.Text = matches ? Ui.T("متابعة الخبر الحي في المعاينة · Esc لتثبيت الاختيار يدويًا.") :
                    known ? Ui.T("المعاينة لا تطابق الخبر الحي. Esc للعودة إلى اليدوي.") :
                    Ui.T("لا خبر حي مؤكّد · بقي آخر اختيار. Esc للعودة إلى اليدوي.");
            }
            else
            {
                previewCounter.Text=chaseAt<0?"--:--.--":TimeLabel(chaseAt);
                status.Text=chaseAt<0?Ui.T("التوقيت مفقود أو قديم. توقفت المعاينة. Esc للعودة إلى اليدوي."):
                    Ui.T("توقيت خارجي 25 إطارًا في الثانية · معاينة تتابع الخبر فقط · Esc للعودة إلى اليدوي.");
            }
        }

        private async void ReadTimecode()
        {
            if (readingClock || timecodePath==null) return;
            string path=timecodePath;
            readingClock=true;
            int time=await Task.Run(()=>Timecode25.Read(path));
            readingClock=false;
            if (IsDisposed || !Chasing || path!=timecodePath) return;
            chaseAt=time;
            RefreshModes();
            preview.Invalidate();
        }

        private void DrawTimecodePreview(Graphics g,Rectangle frame)
        {
            if (Selection==null || chaseAt<0) return;
            var cues=Selection.Story.Cues.FindAll(c=>c.Start>=0 && c.Start<=chaseAt && c.Start+c.Duration>chaseAt);
            cues.Sort((a,b)=>a.Layer.CompareTo(b.Layer));
            foreach (var cue in cues) Renderer.Draw(g,frame,cue.Doc,cue.Values,chaseAt-cue.Start);
        }
    }
}
