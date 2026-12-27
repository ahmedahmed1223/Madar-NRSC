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
        private readonly TableLayoutPanel pair=Grid(new[]{-50,-50},new[]{-100});
        private readonly Button layoutButton=Action("التخطيط");
        private const int MinHeightShare=38, MaxHeightShare=68, MinWidthShare=35, MaxWidthShare=65;

        // Only the two flexible rows and monitor widths change. Command rows
        // and the output indicator retain their original positions and sizes.
        private void SizePanes(int height,int width)
        {
            if (height<MinHeightShare || height>MaxHeightShare || width<MinWidthShare || width>MaxWidthShare) return;
            body.SuspendLayout();
            pair.SuspendLayout();
            body.RowStyles[3].Height=height;
            body.RowStyles[5].Height=100-height;
            pair.ColumnStyles[0].Width=width;
            pair.ColumnStyles[1].Width=100-width;
            pair.ResumeLayout();
            body.ResumeLayout();
        }

        private void RestoreLayout()
        {
            if (devicePath==null) return;
            try
            {
                string root=LocalLibrary.Folder(Path.GetDirectoryName(devicePath),false);
                var file=new FileInfo(Path.Combine(root,"layout-v1.txt"));
                if (!file.Exists || file.Length!=5 || (file.Attributes & FileAttributes.ReparsePoint)!=0) return;
                string data=File.ReadAllText(file.FullName,Encoding.ASCII);
                int h,w;
                if (data.Length==5 && data[2]==',' &&
                    Int32.TryParse(data.Substring(0,2),NumberStyles.None,CultureInfo.InvariantCulture,out h) &&
                    Int32.TryParse(data.Substring(3),NumberStyles.None,CultureInfo.InvariantCulture,out w)) SizePanes(h,w);
            }
            catch (Exception) { /* An unavailable profile leaves the original safe layout intact. */ }
        }

        private void SaveLayout(int height,int width)
        {
            string root=LocalLibrary.Folder(Path.GetDirectoryName(devicePath),true);
            string path=Path.Combine(root,"layout-v1.txt");
            string temp=TemporaryFiles.NewName(root,"layout");
            bool created=false;
            try
            {
                using (var output=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                {
                    created=true;
                    byte[] bytes=Encoding.ASCII.GetBytes(String.Format(CultureInfo.InvariantCulture,"{0},{1}",height,width));
                    output.Write(bytes,0,bytes.Length);
                    output.Flush(true);
                }
                if (File.Exists(path))
                {
                    if ((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0) throw new InvalidDataException();
                    File.Replace(temp,path,null);
                }
                else File.Move(temp,path);
                created=false;
            }
            finally { if (created) File.Delete(temp); }
        }

        private void EditLayout()
        {
            int originalHeight=(int)body.RowStyles[3].Height, originalWidth=(int)pair.ColumnStyles[0].Width;
            using (var dialog=new OperatorDialog(this) { Text="تخطيط شاشة الكنترول", Font=Font, ForeColor=Color.White, BackColor=Ink,
                RightToLeft=RightToLeft.Yes, StartPosition=FormStartPosition.CenterParent, ClientSize=new Size(600,320),
                ShowInTaskbar=false, FormBorderStyle=FormBorderStyle.FixedDialog, MaximizeBox=false, MinimizeBox=false, Padding=new Padding(12) })
            {
                var grid=Grid(new[]{-100},new[]{52,30,45,30,45,-100,52});
                var presets=Grid(new[]{-25,-25,-25,-25},new[]{-100});
                var bar=Grid(new[]{-26,-30,-18,-26},new[]{-100});
                var monitors=new TrackBar { Dock=DockStyle.Fill, Minimum=MinHeightShare, Maximum=MaxHeightShare,
                    Value=originalHeight, TickFrequency=5, AccessibleName="ارتفاع الشاشتين" };
                var programSize=new TrackBar { Dock=DockStyle.Fill, Minimum=MinWidthShare, Maximum=MaxWidthShare,
                    Value=originalWidth, TickFrequency=5, AccessibleName="عرض شاشة الخرج" };
                var rows=Strong("",Mint,10);
                var columns=Strong("",Mint,10);
                var note=Caption("يُحفظ التخطيط لهذا المستخدم على هذا الجهاز. لا يتغيّر خرج البث.");
                EventHandler change=delegate {
                    rows.Text="ارتفاع الشاشتين "+monitors.Value+"%   ·   القائمة والطبقات "+(100-monitors.Value)+"%";
                    columns.Text="عرض الخرج "+programSize.Value+"%   ·   المعاينة "+(100-programSize.Value)+"%";
                    SizePanes(monitors.Value,programSize.Value);
                };
                monitors.ValueChanged+=change;
                programSize.ValueChanged+=change;
                change(null,EventArgs.Empty);
                Func<string,int,int,Button> preset=(title,h,w)=>{
                    var button=Action(title);
                    button.Click+=delegate { monitors.Value=h; programSize.Value=w; };
                    return button;
                };
                presets.Controls.Add(preset("متوازن",55,50),0,0);
                presets.Controls.Add(preset("محمول",50,50),1,0);
                presets.Controls.Add(preset("قائمة أكبر",42,50),2,0);
                presets.Controls.Add(preset("معاينة أكبر",66,38),3,0);
                var save=Action("حفظ التخطيط");
                Accent(save,Signal);
                save.Click+=delegate {
                    try
                    {
                        SaveLayout(monitors.Value,programSize.Value);
                        dialog.DialogResult=DialogResult.OK;
                    }
                    catch (Exception) { note.Text="تعذّر حفظ التخطيط. تحقّق من مجلد المستخدم أو اضغط إلغاء."; note.ForeColor=Red; }
                };
                var cancel=Action("إلغاء");
                cancel.DialogResult=DialogResult.Cancel;
                bar.Controls.Add(save,0,0);
                bar.Controls.Add(preset("استعادة الافتراضي",63,50),1,0);
                bar.Controls.Add(cancel,2,0);
                bar.Controls.Add(DialogStop(dialog),3,0);
                grid.Controls.Add(presets,0,0);
                grid.Controls.Add(rows,0,1);
                grid.Controls.Add(monitors,0,2);
                grid.Controls.Add(columns,0,3);
                grid.Controls.Add(programSize,0,4);
                grid.Controls.Add(note,0,5);
                grid.Controls.Add(bar,0,6);
                dialog.Controls.Add(grid);
                if (dialog.ShowDialog(this)!=DialogResult.OK) SizePanes(originalHeight,originalWidth);
            }
        }
    }
}
