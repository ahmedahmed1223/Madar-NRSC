using System;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private readonly TableLayoutPanel pair=Grid(new[]{-50,7,-50},new[]{-100});
        private readonly Button layoutButton=Action(Ui.T("التخطيط"));
        private const int MinHeightShare=38, MaxHeightShare=68, MinWidthShare=35, MaxWidthShare=65;
        private const int MinQueue=24, MaxQueue=40;
        private int queueShare=31, backdrop;
        private bool splitLocked, safeGuide, flipped;
        private readonly Panel queueGrip=new Panel(), pictureGrip=new Panel();

        // Only the flexible rows and widths change. The emergency controls never
        // move into a flyout. Narrow screens reserve room for all primary actions.
        private void SizePanes(int height,int width)
        {
            if (height<MinHeightShare || height>MaxHeightShare || width<MinWidthShare || width>MaxWidthShare) return;
            body.SuspendLayout();
            pair.SuspendLayout();
            body.RowStyles[3].Height=height;
            body.RowStyles[5].Height=100-height;
            pair.ColumnStyles[0].Width=width;
            pair.ColumnStyles[2].Width=100-width;
            pair.ResumeLayout();
            body.ResumeLayout();
        }

        private void FitQueue()
        {
            int width=Math.Max(1,body.ClientSize.Width-7);
            int visible=Math.Min(Math.Max(queueShare*width/100,255),Math.Max(240,width-608));
            int queueColumn=flipped?2:0;
            var list=body.ColumnStyles[queueColumn];
            var workspace=body.ColumnStyles[2-queueColumn];
            if (list.SizeType==SizeType.Absolute && list.Width==visible) return;
            body.SuspendLayout();
            list.SizeType=SizeType.Absolute;
            list.Width=visible;
            workspace.SizeType=SizeType.Percent;
            workspace.Width=100;
            body.ResumeLayout();
        }

        private void AttachGrip(Panel grip,string name,System.Action<Point> move,System.Action reset)
        {
            grip.AccessibleName=name;
            grip.Dock=DockStyle.Fill;
            grip.Margin=Padding.Empty;
            grip.BackColor=Ink;
            grip.MouseDown+=delegate(object s,MouseEventArgs e){
                if (!splitLocked && e.Button==MouseButtons.Left) grip.Capture=true;
            };
            grip.MouseMove+=delegate(object s,MouseEventArgs e){
                if (!splitLocked && grip.Capture && e.Button==MouseButtons.Left) move(grip.PointToScreen(e.Location));
            };
            grip.MouseUp+=delegate { grip.Capture=false; };
            grip.MouseEnter+=delegate { if(!splitLocked) grip.BackColor=Signal; };
            grip.MouseLeave+=delegate { grip.BackColor=Ink; };
            grip.DoubleClick+=delegate { if (!splitLocked) reset(); };
        }

        private void SetupDividers()
        {
            body.Controls.Add(queueGrip,1,3);
            body.SetRowSpan(queueGrip,3);
            pair.Controls.Add(pictureGrip,1,0);
            AttachGrip(queueGrip,Ui.T("عرض قائمة التشغيل"),p=>{
                int w=Math.Max(1,body.ClientSize.Width), x=body.PointToClient(p).X;
                queueShare=Math.Max(MinQueue,Math.Min(MaxQueue,100*(flipped!=Ui.English?x:w-x)/w));
                FitQueue();
            },()=>{ queueShare=31; FitQueue(); });
            AttachGrip(pictureGrip,Ui.T("عرض الخرج والمعاينة"),p=>{
                int share=100*pair.PointToClient(p).X/Math.Max(1,pair.ClientSize.Width);
                SizePanes((int)body.RowStyles[3].Height,Math.Max(MinWidthShare,Math.Min(MaxWidthShare,share)));
            },()=>SizePanes((int)body.RowStyles[3].Height,50));
            body.SizeChanged+=delegate { FitQueue(); };
            SetWorkspace(31,0,false,false,false);
        }

        private void SetWorkspace(int share,int background,bool locked,bool guides,bool left)
        {
            queueShare=share;
            backdrop=background;
            safeGuide=guides;
            splitLocked=locked;
            queueGrip.Cursor=pictureGrip.Cursor=locked?Cursors.Default:Cursors.VSplit;
            if (left!=flipped)
            {
                body.SuspendLayout();
                foreach(Control control in body.Controls)
                {
                    int row=body.GetRow(control), col=body.GetColumn(control);
                    if (row>=3 && row<=5 && col!=1) body.SetColumn(control,2-col);
                }
                flipped=left;
                body.ResumeLayout();
            }
            FitQueue();
            preview.Invalidate();
            program.Invalidate();
        }

        internal void ApplyOperatorLayout(string preset)
        {
            if (preset=="saved")
            {
                SizePanes(63,50);
                SetWorkspace(31,0,false,false,false);
                RestoreLayout();
                return;
            }
            if (splitLocked) return;
            int share=31;
            switch(preset)
            {
                case "news": SizePanes(55,50); share=36; break;
                case "sport": SizePanes(64,58); share=27; break;
                case "show": SizePanes(66,42); break;
                case "laptop": SizePanes(50,50); share=29; break;
                default: return;
            }
            SetWorkspace(share,backdrop,false,safeGuide,flipped);
        }

        private bool TryWriteWorkspaceFile(WorkspaceFiles files,string file,string data,Label note)
        {
            try
            {
                WriteWorkspaceFile(files,file,data);
                return true;
            }
            catch (Exception)
            {
                note.Text=Ui.T("تعذّر الحفظ. تحقّق من ملفات التخطيط ثم أعد فتح النافذة.");
                note.ForeColor=Red;
                return false;
            }
        }

        private void WriteWorkspaceFile(WorkspaceFiles files,string file,string data)
        {
            string root=LocalLibrary.Folder(Path.GetDirectoryName(devicePath),true);
            string path=Path.Combine(root,file);
            string temp=TemporaryFiles.NewName(root,"layout");
            bool created=false;
            try
            {
                using (var output=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                {
                    created=true;
                    byte[] bytes=new UTF8Encoding(false,true).GetBytes(data);
                    output.Write(bytes,0,bytes.Length);
                    output.Flush(true);
                }
                // The default can refer to any named preset. A change to either
                // file invalidates the dialog's view, including a pending delete.
                if (ReadWorkspaceFile(StartupFile,256)!=files.Startup ||
                    ReadWorkspaceFile(PresetFile,16384)!=files.Presets)
                    throw new IOException();
                string expected=file==StartupFile ? files.Startup : files.Presets;
                if (expected==null) File.Move(temp,path);
                else File.Replace(temp,path,null);
                created=false;
                if (file==StartupFile) files.Startup=data;
                else files.Presets=data;
            }
            finally { if (created) File.Delete(temp); }
        }

        private void EditLayout()
        {
            int originalHeight=(int)body.RowStyles[3].Height, originalWidth=(int)pair.ColumnStyles[0].Width;
            int originalQueue=queueShare, originalBackdrop=backdrop;
            bool originalLock=splitLocked, originalGuides=safeGuide, originalLeft=flipped;
            using (var dialog=new OperatorDialog(this) { Text=Ui.T("تخطيط شاشة الكنترول"), Font=Font, ForeColor=Color.White, BackColor=Ink,
                RightToLeft=Ui.Direction, StartPosition=FormStartPosition.CenterParent, ClientSize=new Size(780,572),
                ShowInTaskbar=false, FormBorderStyle=FormBorderStyle.FixedDialog, MaximizeBox=false, MinimizeBox=false, Padding=new Padding(12) })
            {
                var grid=Grid(new[]{-100},new[]{48,29,41,29,41,29,41,43,36,28,48,-100,50});
                var presets=Grid(new[]{-25,-25,-25,-25},new[]{-100});
                var bar=Grid(new[]{-21,-24,-20,-14,-21},new[]{-100});
                var monitors=new TrackBar { Dock=DockStyle.Fill, Minimum=MinHeightShare, Maximum=MaxHeightShare,
                    Value=originalHeight, TickFrequency=5, AccessibleName=Ui.T("ارتفاع الشاشتين") };
                var programSize=new TrackBar { Dock=DockStyle.Fill, Minimum=MinWidthShare, Maximum=MaxWidthShare,
                    Value=originalWidth, TickFrequency=5, AccessibleName=Ui.T("عرض شاشة الخرج") };
                var rows=Strong("",Mint,10);
                var columns=Strong("",Mint,10);
                var listWidth=Strong("",Mint,10);
                var listSlider=new TrackBar { Dock=DockStyle.Fill,Minimum=MinQueue,Maximum=MaxQueue,Value=queueShare,
                    TickFrequency=4,AccessibleName=Ui.T("عرض قائمة التشغيل") };
                var backgroundRow=Grid(new[]{-45,-55},new[]{-100});
                var background=new ComboBox { Dock=DockStyle.Fill,AccessibleName=Ui.T("خلفية المعاينة"),DropDownStyle=ComboBoxStyle.DropDownList,
                    Margin=new Padding(6,8,6,0),BackColor=Card,ForeColor=Color.White,FlatStyle=FlatStyle.Flat };
                background.Items.AddRange(new object[]{Ui.T("مربعات الشفافية"),Ui.T("أسود"),Ui.T("رمادي فاتح"),Ui.T("منظر تجريبي")});
                background.SelectedIndex=backdrop;
                backgroundRow.Controls.Add(Caption(Ui.T("خلفية الشاشتين في الكنترول فقط")),0,0);
                backgroundRow.Controls.Add(background,1,0);
                var flags=Grid(new[]{-34,-33,-33},new[]{-100});
                var guides=new CheckBox { Dock=DockStyle.Fill,Text=Ui.T("حدود أمان النص"),Checked=safeGuide };
                var left=new CheckBox { Dock=DockStyle.Fill,Text=Ui.T("القائمة جهة اليسار"),Checked=flipped };
                var locked=new CheckBox { Dock=DockStyle.Fill,Text=Ui.T("قفل الفواصل"),Checked=splitLocked };
                flags.Controls.Add(guides,0,0);
                flags.Controls.Add(left,1,0);
                flags.Controls.Add(locked,2,0);
                var note=Caption(Ui.T("اسحب الفاصل لتعديل العرض، أو انقره مرتين لإعادته. الحفظ خاص بهذا الجهاز ولا يغيّر الخرج."));
                EventHandler change=delegate {
                    rows.Text=Ui.T("ارتفاع الشاشتين ")+monitors.Value+Ui.T("%   ·   القائمة والطبقات ")+(100-monitors.Value)+"%";
                    columns.Text=Ui.T("عرض الخرج ")+programSize.Value+Ui.T("%   ·   المعاينة ")+(100-programSize.Value)+"%";
                    listWidth.Text=Ui.T("عرض القائمة ")+listSlider.Value+Ui.T("% بحسب مساحة النافذة");
                    SizePanes(monitors.Value,programSize.Value);
                    SetWorkspace(listSlider.Value,background.SelectedIndex,locked.Checked,guides.Checked,left.Checked);
                };
                monitors.ValueChanged+=change;
                programSize.ValueChanged+=change;
                listSlider.ValueChanged+=change;
                background.SelectedIndexChanged+=change;
                guides.CheckedChanged+=change;
                left.CheckedChanged+=change;
                locked.CheckedChanged+=change;
                change(null,EventArgs.Empty);
                Func<string,int,int,Button> preset=(title,h,w)=>{
                    var button=Action(title);
                    button.Click+=delegate { monitors.Value=h; programSize.Value=w; };
                    return button;
                };
                presets.Controls.Add(preset(Ui.T("متوازن"),55,50),0,0);
                presets.Controls.Add(preset(Ui.T("محمول"),50,50),1,0);
                presets.Controls.Add(preset(Ui.T("قائمة أكبر"),42,50),2,0);
                presets.Controls.Add(preset(Ui.T("معاينة أكبر"),66,38),3,0);
                var save=Action(Ui.T("حفظ التخطيط"));
                var files=new WorkspaceFiles();
                save.Enabled=devicePath!=null;
                Accent(save,Signal);
                save.Click+=delegate {
                    if (TryWriteWorkspaceFile(files,StartupFile,CurrentLayout(monitors.Value,programSize.Value),note))
                        dialog.DialogResult=DialogResult.OK;
                };
                var cancel=Action(Ui.T("إلغاء"));
                cancel.DialogResult=DialogResult.Cancel;
                bar.Controls.Add(save,0,0);
                var defaults=preset(Ui.T("استعادة الافتراضي"),63,50);
                defaults.Click+=delegate {
                    listSlider.Value=31;
                    background.SelectedIndex=0;
                    guides.Checked=left.Checked=locked.Checked=false;
                };
                bar.Controls.Add(defaults,1,0);
                var use=Action(Ui.T("لهذه الجلسة"));
                use.DialogResult=DialogResult.OK;
                bar.Controls.Add(use,2,0);
                bar.Controls.Add(cancel,3,0);
                bar.Controls.Add(DialogStop(dialog),4,0);
                grid.Controls.Add(presets,0,0);
                grid.Controls.Add(rows,0,1);
                grid.Controls.Add(monitors,0,2);
                grid.Controls.Add(columns,0,3);
                grid.Controls.Add(programSize,0,4);
                grid.Controls.Add(listWidth,0,5);
                grid.Controls.Add(listSlider,0,6);
                grid.Controls.Add(backgroundRow,0,7);
                grid.Controls.Add(flags,0,8);
                grid.Controls.Add(Strong(Ui.T("تخطيطاتي"),Mint,10),0,9);
                grid.Controls.Add(NamedLayouts(dialog,note,save,files,()=>CurrentLayout(monitors.Value,programSize.Value),v=>{
                    monitors.Value=v[0];
                    programSize.Value=v[1];
                    listSlider.Value=v[2];
                    background.SelectedIndex=v[3];
                    locked.Checked=v[4]!=0;
                    guides.Checked=v[5]!=0;
                    left.Checked=v[6]!=0;
                }),0,10);
                grid.Controls.Add(note,0,11);
                grid.Controls.Add(bar,0,12);
                dialog.Controls.Add(grid);
                if (dialog.ShowDialog(this)!=DialogResult.OK)
                {
                    SizePanes(originalHeight,originalWidth);
                    SetWorkspace(originalQueue,originalBackdrop,originalLock,originalGuides,originalLeft);
                }
            }
        }
    }
}
