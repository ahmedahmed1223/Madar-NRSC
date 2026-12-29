using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace MadarGraphics
{
    // Separate bounded worker: missing or full storage cannot block the frame clock.
    internal sealed class PlayJournal : IDisposable
    {
        internal readonly string DirectoryPath;
        private readonly BlockingCollection<string> queue = new BlockingCollection<string>(2048);
        private readonly System.Threading.Thread worker;
        internal volatile bool Failed;
        internal PlayJournal(string folder)
        {
            DirectoryPath=folder;
            worker=new System.Threading.Thread(Write) { IsBackground=true, Name="Graphics event journal" };
            worker.Start();
        }
        internal void Add(string action,int row,int layer,string snapshot,long ms)
        {
            if (queue.IsAddingCompleted || Failed) return;
            string item = new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(new {
                utc=DateTime.UtcNow.ToString("o"), action=action, row=row, layer=layer,
                snapshot=Transfer.Hex(snapshot)?snapshot:null, elapsedMs=ms
            });
            if (!queue.TryAdd(item)) Failed=true;
        }
        private void Write()
        {
            try
            {
                var folder=LocalLibrary.Folder(DirectoryPath,true);
                string file=Path.Combine(folder,DateTime.UtcNow.ToString("yyyyMMdd-HHmmss",CultureInfo.InvariantCulture)+"-"+Guid.NewGuid().ToString("N")+".jsonl");
                using (var stream=new FileStream(file,FileMode.CreateNew,FileAccess.Write,FileShare.Read))
                using (var output=new StreamWriter(stream,new UTF8Encoding(false)))
                {
                    output.AutoFlush=true;
                    foreach (string item in queue.GetConsumingEnumerable()) output.WriteLine(item);
                }
            }
            catch (Exception) { Failed=true; }
        }
        public void Dispose()
        {
            if (queue.IsAddingCompleted) return;
            queue.CompleteAdding();
            if (!worker.Join(700)) Failed=true;
        }
    }

    internal sealed class PngRecorder : IFrameSink
    {
        public int Interval { get { return 80; } }
        public string Name { get { return Ui.T("تسجيل PNG شفاف"); } }
        private readonly string folder;
        private readonly DriveInfo disk;
        private readonly StreamWriter log;
        private readonly Stopwatch age = new Stopwatch();
        private long total;
        private int count;
        internal PngRecorder(string destination)
        {
            folder=LocalLibrary.Folder(destination,true);
            disk=new DriveInfo(Path.GetPathRoot(folder));
            log=new StreamWriter(new FileStream(Path.Combine(folder,"frames.csv"),FileMode.CreateNew,FileAccess.Write,FileShare.Read),new UTF8Encoding(false));
            log.AutoFlush=true;
            log.WriteLine("elapsedMs,filename");
        }
        public void Present(Bitmap frame)
        {
            if (!age.IsRunning) age.Start();
            long ms=age.ElapsedMilliseconds;
            if (ms>=1800000 || total>=2147483648L || (count%25==0 && disk.AvailableFreeSpace<536870912))
                throw new IOException();
            string name=(++count).ToString("D7",CultureInfo.InvariantCulture)+".png";
            string full=Path.Combine(folder,name);
            using (var stream=new FileStream(full+".part",FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {
                frame.Save(stream,ImageFormat.Png);
                total+=stream.Length;
            }
            File.Move(full+".part",full);
            log.WriteLine(ms.ToString(CultureInfo.InvariantCulture)+","+name);
        }
        public void Dispose() { log.Dispose(); }
    }

    public sealed partial class ControlWindow
    {
        private readonly Dictionary<int,FrameOutput> channels=new Dictionary<int,FrameOutput>();
        private FrameOutput recording;
        private string recordingPath;
        private PlayJournal journal;
        private readonly HashSet<Cue> observed=new HashSet<Cue>();
        private readonly Label continuity=Caption("");
        private readonly Timer sideTimer=new Timer { Interval=500 };
        private bool auxiliaryError;
        internal void EnableJournal(string root)
        {
            journal=new PlayJournal(Path.Combine(root,"Journal"));
            Audit("open");
        }
        private void Audit(string action,Run run=null)
        {
            if (journal==null) return;
            var item=run==null ? null : entries.Find(e=>e.Cue==run.Cue);
            journal.Add(action,item==null?0:item.Number,run==null?-1:run.Cue.Layer,
                loaded==null?null:loaded.Snapshot,clock.ElapsedMilliseconds);
        }
        private void LogEntries(long now)
        {
            foreach (Run run in running) if (run.Current(now) && observed.Add(run.Cue))
                Audit(run.Priority?"urgent":timed?"sequence":"take",run);
        }
        private void LogEnd(Run item,string action)
        {
            if (observed.Remove(item.Cue)) Audit(action,item);
        }
        private void RefreshContinuity()
        {
            bool error=auxiliaryError || (journal!=null && journal.Failed);
            continuity.ForeColor=error || recording!=null ? Red : Mint;
            continuity.Text=(journal!=null && journal.Failed?Ui.T("تعذّر السجل · "):"")+
                (auxiliaryError?Ui.T("توقّف مسار محلي · "):"")+(recording==null?"":Ui.T("● تسجيل · "))+
                (channels.Count==0?"":(channels.ContainsKey(-1)?Ui.T("احتياطي · "):"")+Ui.T("قنوات ")+channels.Count);
        }
        private void CheckContinuity()
        {
            foreach (int key in new List<int>(channels.Keys))
                if (channels[key].Failed) { EndChannel(key); auxiliaryError=true; Audit("channel_failure"); }
            if (recording!=null && recording.Failed) { EndRecording(); auxiliaryError=true; Audit("recording_failure"); }
            RefreshContinuity();
        }
        private void StartChannel(int layer)
        {
            if (Active || physical || channels.Count>=4 || channels.ContainsKey(layer) || loaded==null ||
                (layer!=-1 && !layers.Items.Contains(layer))) return;
            channels.Add(layer,new FrameOutput(token=>new BrowserOutput()));
            Audit(layer==-1?"backup_open":"channel_open");
            RefreshContinuity();
        }
        private void EndChannel(int layer)
        {
            FrameOutput channel;
            if (!channels.TryGetValue(layer,out channel)) return;
            channels.Remove(layer);
            channel.Dispose();
            Audit("channel_close");
            RefreshContinuity();
        }
        private void StartRecording(string root)
        {
            if (recording!=null || Active || physical || loaded==null) return;
            string path=Path.Combine(root,DateTime.Now.ToString("yyyyMMdd-HHmmss",CultureInfo.InvariantCulture)+"-"+Guid.NewGuid().ToString("N").Substring(0,10));
            recordingPath=path;
            recording=new FrameOutput(token=>new PngRecorder(path));
            Audit("recording_armed");
            RefreshContinuity();
        }
        private void EndRecording()
        {
            if (recording==null) return;
            recording.Dispose();
            auxiliaryError|=recording.Failed;
            recording=null;
            Audit("recording_stop");
            RefreshContinuity();
        }
        private void CloseSideOutputs()
        {
            foreach (int key in new List<int>(channels.Keys)) EndChannel(key);
            EndRecording();
        }
        private void PushChannels()
        {
            if (channels.Count==0 && recording==null) return;
            long ms=clock.ElapsedMilliseconds;
            foreach (var route in channels)
            {
                int key=route.Key;
                var items=running.FindAll(r=>key<0 || r.Cue.Layer==key).ToArray();
                if (items.Length==0) route.Value.Publish(null,0);
                else route.Value.Publish((g,b,t)=>{ foreach (Run run in items) run.Draw(g,b,t); },ms);
            }
            if (recording!=null && Active)
            {
                var all=running.ToArray();
                recording.Publish((g,b,t)=>{ foreach (Run run in all) run.Draw(g,b,t); },ms);
            }
        }
        private void SidePanel()
        {
            using (var dialog=new OperatorDialog(this) { Text=Ui.T("قنوات محلية وتسجيل"), StartPosition=FormStartPosition.CenterParent,
                Font=Font, RightToLeft=Ui.Direction, RightToLeftLayout=!Ui.English, BackColor=Ink, ClientSize=new Size(710,500) })
            using (var poll=new Timer { Interval=400 })
            {
                var panel=Grid(new[]{-100},new[]{64,48,46,48,68,48,76,54});
                dialog.Controls.Add(panel);
                panel.Padding=new Padding(16);
                panel.Controls.Add(Caption(Ui.T("قنوات متصفّح شفافة خاصة بهذا الجهاز. يبدأ الاحتياطي مع العرض ويستمر عند فشل المخرج الأساسي. لا يبدّل كابلات المحطة.")),0,0);
                var tools=Grid(new[]{-46,-27,-27},new[]{-100});
                var select=new ComboBox { Dock=DockStyle.Fill, DropDownStyle=ComboBoxStyle.DropDownList, AccessibleName=Ui.T("قناة مستقلة"), Margin=new Padding(4,9,4,0) };
                select.Items.Add(Ui.T("احتياطي لكل الطبقات"));
                foreach(int layer in layers.Items) select.Items.Add(Ui.T("الطبقة ")+layer);
                select.SelectedIndex=0;
                Button start=Action(Ui.T("فتح قناة")), stopSide=Action(Ui.T("فصل القناة"));
                tools.Controls.Add(select,0,0); tools.Controls.Add(start,1,0); tools.Controls.Add(stopSide,2,0);
                panel.Controls.Add(tools,0,1);
                var url=new TextBox { Dock=DockStyle.Fill, ReadOnly=true, RightToLeft=RightToLeft.No, AccessibleName=Ui.T("رابط القناة") };
                panel.Controls.Add(url,0,2);
                var copy=Action(Ui.T("نسخ الرابط الخاص"));
                panel.Controls.Add(copy,0,3);
                panel.Controls.Add(Caption(Ui.T("تسجيل الخرج التالي كسلسلة صور PNG شفافة مع سجل الوقت. يتوقف بنهاية العرض أو عند ٣٠ دقيقة أو ٢ غيغابايت. تحتوي الصور نصوص النشرة.")),0,4);
                var record=Action(Ui.T("تجهيز تسجيل الخرج التالي"));
                panel.Controls.Add(record,0,5);
                var location=new TextBox { ReadOnly=true,Multiline=true,ScrollBars=ScrollBars.Vertical, Dock=DockStyle.Fill,
                    RightToLeft=RightToLeft.No,AccessibleName=Ui.T("مسار التسجيل والسجل") };
                panel.Controls.Add(location,0,6);
                var actions=Grid(new[]{-50,-50},new[]{-100});
                var close=Action(Ui.T("عودة"));
                close.DialogResult=DialogResult.Cancel;
                actions.Controls.Add(DialogStop(dialog),0,0); actions.Controls.Add(close,1,0);
                panel.Controls.Add(actions,0,7);
                Func<int> key=()=>select.SelectedIndex<=0?-1:(int)layers.Items[select.SelectedIndex-1];
                System.Action refreshSide=delegate {
                    FrameOutput existing;
                    channels.TryGetValue(key(),out existing);
                    string current=existing==null?"":existing.Address??"";
                    if (url.Text!=current) url.Text=current;
                    copy.Enabled=current.Length>0;
                    start.Enabled=existing==null && channels.Count<4 && loaded!=null && !physical && !Active;
                    stopSide.Enabled=existing!=null;
                    record.Enabled=recording!=null || (devicePath!=null && !physical && !Active && loaded!=null);
                    record.Text=recording!=null?Ui.T("إيقاف التسجيل · ")+recording.Sent+Ui.T(" إطار"):Ui.T("تجهيز تسجيل الخرج التالي");
                    string info=(recordingPath??"")+"\r\n"+(journal==null?"":journal.DirectoryPath);
                    if (location.Text!=info) location.Text=info;
                };
                select.SelectedIndexChanged+=delegate{ refreshSide(); };
                start.Click+=delegate{ StartChannel(key()); refreshSide(); };
                stopSide.Click+=delegate{ EndChannel(key()); refreshSide(); };
                record.Click+=delegate{
                    if (recording!=null) EndRecording();
                    else StartRecording(Path.Combine(Path.GetDirectoryName(devicePath),"Recordings"));
                    refreshSide();
                };
                copy.Click+=delegate{ try { Clipboard.SetText(url.Text); } catch { url.Focus(); url.SelectAll(); } };
                poll.Tick+=delegate{refreshSide();};
                poll.Start();
                refreshSide();
                dialog.ShowDialog(this);
            }
        }
    }
}
