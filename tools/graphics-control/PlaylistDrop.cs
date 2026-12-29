using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private readonly Button queueUp=Action("↑"), queueDown=Action("↓");
        private bool LocalDropAllowed
        {
            get { return !ExitRisk && !OgrafRunning && !AutomaticPreview && (loaded==null || currentTab!=null); }
        }
        private bool CanSortQueue
        {
            get { return LocalDropAllowed && localSource && currentTab!=null && !invalidField &&
                !loading && queue.Enabled && search.Text.Trim().Length==0 && queue.Items.Count==entries.Count; }
        }

        private Control QueueHeader()
        {
            var header=Grid(new[]{-100,37,37},new[]{-100});
            header.Controls.Add(queueCount,0,0);
            header.Controls.Add(queueUp,1,0);
            header.Controls.Add(queueDown,2,0);
            queueUp.Margin=queueDown.Margin=new Padding(2,2,2,2);
            queueUp.AccessibleName=Ui.T("نقل لأعلى");
            queueDown.AccessibleName=Ui.T("نقل لأسفل");
            queueUp.Click+=delegate { SortQueue(queue.SelectedIndex,queue.SelectedIndex-1); };
            queueDown.Click+=delegate { SortQueue(queue.SelectedIndex,queue.SelectedIndex+1); };
            return header;
        }

        private void QueueLabels()
        {
            queueCount.Text=loaded==null ? Ui.T("ترتيب التشغيل") :
                (localSource ? Ui.T("ترتيب الجلسة · ") : Ui.T("ترتيب التشغيل    ·    "))+queue.Items.Count;
        }

        private void SortQueue(int source,int target)
        {
            if (!CanSortQueue || source<0 || target<0 || source>=entries.Count || target>=entries.Count || source==target) return;
            // Entry.Number remains the source row key for encrypted sheets, drafts,
            // logging and selection. Only this tab's manual navigation order moves.
            var order=currentTab.Order;
            if (order==null) currentTab.Order=order=entries.ConvertAll(e=>e.Number);
            int number=order[source];
            order.RemoveAt(source);
            order.Insert(target,number);
            Filter(number);
            status.Text=Ui.T("تغيّر ترتيب الجلسة فقط. بقي الملف وتوقيت الخبر كما هما.");
        }

        private void SetupPlaylistDrop()
        {
            new ListDrop(this,queue,()=>LocalDropAllowed,()=>CanSortQueue,SortQueue,
                (documents,slot)=>{
                    if (LocalDropAllowed && CanChangePlaylist() && LocalDropAllowed) OpenDocuments(documents);
                },status,false);
        }

        private sealed partial class ListDrop
        {
            private readonly ListBox list;
            private readonly Func<bool> canOpen, canMove;
            private readonly Action<int,int> move;
            private readonly Action<List<MadarGraphics.Show>,int> open;
            private readonly Label note;
            private readonly bool insertFiles;
            private readonly string format="Madar.Row."+Guid.NewGuid().ToString("N");
            private int source=-1, slot=-1;
            private object origin;
            private Rectangle threshold;
            private bool dragging;
            private long nextScroll;

            internal ListDrop(Form form,ListBox rows,Func<bool> canOpen,Func<bool> canMove,Action<int,int> move,
                Action<List<MadarGraphics.Show>,int> open,Label note,bool insertFiles)
            {
                list=rows; this.canOpen=canOpen; this.canMove=canMove;
                this.move=move; this.open=open; this.note=note; this.insertFiles=insertFiles;
                list.Tag=this;
                foreach (Control target in new Control[]{form,list})
                {
                    target.AllowDrop=true;
                    target.DragEnter+=Over;
                    target.DragOver+=Over;
                    target.DragLeave+=delegate { Mark(-1); };
                    target.DragDrop+=Drop;
                }
                list.DrawItem+=DrawLine;
                list.MouseDown+=delegate(object sender,MouseEventArgs e) {
                    source=e.Button==MouseButtons.Left && canMove() ? list.IndexFromPoint(e.Location) : -1;
                    if (source<0) return;
                    origin=list.Items[source];
                    Size size=SystemInformation.DragSize;
                    threshold=new Rectangle(e.X-size.Width/2,e.Y-size.Height/2,size.Width,size.Height);
                };
                list.MouseUp+=delegate { if (!dragging) Reset(); };
                list.MouseMove+=delegate(object sender,MouseEventArgs e) {
                    if (dragging || e.Button!=MouseButtons.Left || !SourceValid() || threshold.Contains(e.Location)) return;
                    dragging=true;
                    try
                    {
                        list.SelectedIndex=source;
                        list.DoDragDrop(new DataObject(format,"row"),DragDropEffects.Move);
                    }
                    finally { Reset(); }
                };
            }

            private bool SourceValid()
            {
                return source>=0 && source<list.Items.Count && ReferenceEquals(origin,list.Items[source]) && canMove();
            }

            private void Reset()
            {
                source=-1;
                origin=null;
                dragging=false;
                Mark(-1);
            }

            private void Mark(int index)
            {
                if (slot==index) return;
                slot=index;
                list.Invalidate();
            }

            private void DrawLine(object sender,DrawItemEventArgs e)
            {
                if (slot<0 || e.Index<0 || (e.Index!=slot && e.Index+1!=slot)) return;
                int y=e.Index==slot ? e.Bounds.Top : e.Bounds.Bottom-3;
                using(var brush=new SolidBrush(Mint)) e.Graphics.FillRectangle(brush,0,y,list.ClientSize.Width,3);
            }

            private int Position(DragEventArgs e,bool scroll)
            {
                Point p=list.PointToClient(new Point(e.X,e.Y));
                long now=System.Diagnostics.Stopwatch.GetTimestamp();
                if (scroll && list.Items.Count>0 && now>=nextScroll && (p.Y<15 || p.Y>=list.ClientSize.Height-15))
                {
                    nextScroll=now+System.Diagnostics.Stopwatch.Frequency/8;
                    int target=list.TopIndex+(p.Y<15 ? -1 : 1);
                    if (target>=0 && target<list.Items.Count) list.TopIndex=target;
                }
                int index=list.IndexFromPoint(p);
                if (index<0) return p.Y<0 ? 0 : list.Items.Count;
                var row=list.GetItemRectangle(index);
                return p.Y<row.Top+row.Height/2 ? index : index+1;
            }

            private static string[] Paths(IDataObject data)
            {
                if (data==null || !data.GetDataPresent(DataFormats.FileDrop,false)) return null;
                var files=data.GetData(DataFormats.FileDrop,false) as string[];
                if (files==null || files.Length<1 || files.Length>32) return null;
                foreach (string path in files)
                    if (String.IsNullOrEmpty(path) || path.Length>259 || !path.EndsWith(LocalLibrary.Extension,StringComparison.OrdinalIgnoreCase) ||
                        path.Length<4 || path[1]!=':' || path[2]!='\\' || path.IndexOf(':',2)>=0) return null;
                return files;
            }

            private void Over(object sender,DragEventArgs e)
            {
                e.Effect=DragDropEffects.None;
                int line=-1;
                try
                {
                    if (dragging)
                    {
                        if (sender==list && SourceValid() && (e.AllowedEffect&DragDropEffects.Move)!=0 &&
                            e.Data.GetDataPresent(format,false))
                        {
                            line=Position(e,true);
                            e.Effect=DragDropEffects.Move;
                        }
                    }
                    else if (canOpen() && (e.AllowedEffect&DragDropEffects.Copy)!=0 && Paths(e.Data)!=null)
                    {
                        e.Effect=DragDropEffects.Copy;
                        if (insertFiles && sender==list) line=Position(e,true);
                    }
                }
                catch (Exception) { e.Effect=DragDropEffects.None; }
                Mark(line);
            }

            private void Drop(object sender,DragEventArgs e)
            {
                e.Effect=DragDropEffects.None;
                Mark(-1);
                if (dragging)
                {
                    if (sender!=list || !SourceValid() || e.Data==null || (e.AllowedEffect&DragDropEffects.Move)==0 ||
                        !e.Data.GetDataPresent(format,false)) return;
                    int end=Position(e,false);
                    move(source,end>source ? end-1 : end);
                    e.Effect=DragDropEffects.Move;
                    return;
                }
                if (!canOpen() || (e.AllowedEffect&DragDropEffects.Copy)==0) return;
                var documents=new List<MadarGraphics.Show>();
                try
                {
                    var files=Paths(e.Data);
                    if (files==null) throw new InvalidDataException();
                    long remaining=32*1024*1024;
                    foreach (string path in files)
                    {
                        var file=new FileInfo(path);
                        LocalLibrary.Folder(file.DirectoryName,false);
                        if ((file.Attributes&(FileAttributes.ReparsePoint|FileAttributes.Directory))!=0 ||
                            (remaining-=file.Length)<0) throw new InvalidDataException();
                        documents.Add(MadarGraphics.Show.Read(file.FullName));
                    }
                }
                catch (Exception)
                {
                    note.Text=Ui.T("تعذّر فتح المجموعة. اختر ملفات ‎.madar.json محلية صالحة، بحد أقصى 32 ملفًا و32 ميغابايت.");
                    return;
                }
                if (!canOpen()) return;
                open(documents,insertFiles && sender==list ? Position(e,false) : list.Items.Count);
                e.Effect=DragDropEffects.Copy;
            }
        }
    }
}
