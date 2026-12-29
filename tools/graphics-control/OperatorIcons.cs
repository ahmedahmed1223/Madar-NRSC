using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        // The same stroked symbols work on a dark control, a selected row or a
        // disabled command. They never replace the native, accessible button name.
        private enum Symbol
        {
            None, Folder, Library, Playlist, Link, Inbox, Code, Settings, Layout, Screen, Keyboard,
            Diagnostics, Eye, Play, NextCue, Exit, Cut, Stop, Edit, Layers, Up, Down, Reset, Save,
            Refresh, Copy, Download, Check, Close, Plus, Trash, Lock, Timer, Disconnect, Back
        }

        private static Symbol ActionSymbol(string text)
        {
            switch(Ui.English ? Ui.Key(text) ?? text : text)
            {
                case "فتح ملف": case "فتح ملف من الجهاز": case "فتح المحدد بلا اتصال":
                case "تغيير المجلد": case "المجلد الافتراضي": return Symbol.Folder;
                case "المكتبة": case "مكتبة الملفات المحلية": return Symbol.Library;
                case "قائمتي": case "إدارة قائمة التشغيل": return Symbol.Playlist;
                case "اتصال مدار": case "اتصال الجهاز بمدار": return Symbol.Link;
                case "من مدار": case "وارد مدار": case "مراجعة الوارد": return Symbol.Inbox;
                case "استلام برمز": return Symbol.Code;
                case "الإعدادات": case "عام": return Symbol.Settings;
                case "التخطيط": case "مساحة العمل": case "ضبط التخطيط وخلفية الشفافية وحفظهما": return Symbol.Layout;
                case "لوحة المفاتيح": return Symbol.Keyboard;
                case "المخارج": case "الاتصال والمخارج": case "المخارج والتسجيل": case "فتح شاشة مراقبة مستقلة":
                case "مراقبة عودة NDI": case "عودة NDI": case "فتح قناة": return Symbol.Screen;
                case "مزامنة الآن": return Symbol.Refresh;
                case "فحص الخادم": case "فحص أجهزة SDI": case "تشخيص الخرج": return Symbol.Diagnostics;
                case "معاينة": case "معاينة فقط": case "معاينة التعديل": return Symbol.Eye;
                case "دخول  TAKE": return Symbol.Play;
                case "تتابع الخبر": return Symbol.NextCue;
                case "كل الحقول": case "تطبيق النص": return Symbol.Edit;
                case "جدول البيانات": return Symbol.Playlist;
                case "إضافة صف": return Symbol.Plus;
                case "تكرار الصف": case "لصق صفوف": return Symbol.Copy;
                case "حذف الصف": return Symbol.Trash;
                case "معاينة الصف": case "حفظ ومعاينة الصف": return Symbol.Eye;
                case "ضبط الطبقة": case "استوديو OGraf": return Symbol.Layers;
                case "السابق": case "نقل لأعلى": return Symbol.Up;
                case "التالي": case "نقل لأسفل": return Symbol.Down;
                case "تراجع": case "استعادة الأصل": case "استعادة الافتراضي": case "استعادة نسخة سابقة": return Symbol.Reset;
                case "حفظ الإعدادات": case "حفظ التخطيط": case "حفظ نسخة محلية": case "حفظ نسخة مؤرّخة":
                case "حفظ باسم": return Symbol.Save;
                case "تحديث الملفات": case "تحديث": return Symbol.Refresh;
                case "نسخ الرابط الخاص": case "نسخ الرابط": case "نسخ البصمة العامة": return Symbol.Copy;
                case "تحميل دون تشغيل": case "تحميل القائمة دون تشغيل": case "تحميل في الكنترول": return Symbol.Download;
                case "تأكيد الدخول": case "تأكيد التحديث": case "تطبيق التحديث": return Symbol.Check;
                case "إلغاء": case "إغلاق": case "إغلاق شاشة المراقبة": case "إغلاق نافذة عودة NDI": return Symbol.Close;
                case "إضافة ملف محلي": case "إضافة المحدد": return Symbol.Plus;
                case "إزالة": case "نسيان هذا الجهاز": return Symbol.Trash;
                case "توقيت جديد": case "تفعيل المؤقّت": case "إلغاء المؤقّت": return Symbol.Timer;
                case "قطع الاتصال": case "تعطيل الاتصال": case "فصل المخرج": case "فصل القناة": return Symbol.Disconnect;
                case "عودة": case "عودة دون تغيير": case "العودة إلى الكنترول": return Symbol.Back;
            }
            if (text.EndsWith("  CUT",StringComparison.Ordinal)) return Symbol.Cut;
            if (text.EndsWith("  OUT",StringComparison.Ordinal)) return Symbol.Exit;
            if (text=="CUT") return Symbol.Cut;
            if (text=="OUT") return Symbol.Exit;
            if (text.StartsWith(Ui.T("مشغولة  "),StringComparison.Ordinal)) return Symbol.Lock;
            if (text.StartsWith(Ui.English?"Stop":"إيقاف الكل",StringComparison.Ordinal) || text.StartsWith(Ui.English?"Clear and disconnect":"مسح وفصل",StringComparison.Ordinal)) return Symbol.Stop;
            return Symbol.None;
        }

        // Coordinates use a 24-unit grid. Only command surfaces call this,
        // never the preview renderer or the output engine.
        private static void DrawSymbol(Graphics g,Symbol symbol,int x,int y,int size,Color color)
        {
            var saved=g.Save();
            try
            {
                g.TranslateTransform(x,y);
                g.ScaleTransform(size/24f,size/24f);
                g.SmoothingMode=SmoothingMode.AntiAlias;
                using (var pen=new Pen(color,2.15f) { StartCap=LineCap.Round,EndCap=LineCap.Round,LineJoin=LineJoin.Round })
                using (var brush=new SolidBrush(color))
                {
                    switch(symbol)
                    {
                        case Symbol.Folder:
                            g.DrawPolygon(pen,new[]{new Point(2,5),new Point(9,5),new Point(12,8),new Point(22,8),new Point(22,20),new Point(2,20)});
                            g.DrawLine(pen,2,11,22,11); break;
                        case Symbol.Library:
                            g.DrawRectangle(pen,3,4,5,16);g.DrawLine(pen,3,8,8,8);g.DrawLine(pen,12,4,12,20);
                            g.DrawPolygon(pen,new[]{new Point(15,5),new Point(19,4),new Point(22,19),new Point(18,20)});break;
                        case Symbol.Playlist:
                            g.DrawLine(pen,3,5,21,5);g.DrawLine(pen,3,11,11,11);g.DrawLine(pen,3,17,11,17);
                            g.FillPolygon(brush,new[]{new Point(15,10),new Point(23,15),new Point(15,20)});break;
                        case Symbol.Link:
                            g.DrawLine(pen,8,16,16,8);
                            g.DrawBezier(pen,11,6,18,-4,28,6,18,13);
                            g.DrawBezier(pen,6,11,-4,18,6,28,13,18);break;
                        case Symbol.Inbox:
                            g.DrawBezier(pen,6,17,-1,17,0,8,6,8);
                            g.DrawBezier(pen,6,8,7,1,18,1,18,8);
                            g.DrawBezier(pen,18,8,24,8,25,17,18,17);
                            g.DrawLine(pen,12,10,12,21); Chevron(g,pen,8,17,12,21,16,17);break;
                        case Symbol.Code:
                            g.DrawEllipse(pen,11,3,10,10);
                            g.DrawLine(pen,12,12,3,21);g.DrawLine(pen,4,20,7,23);g.DrawLine(pen,7,17,9,19);break;
                        case Symbol.Settings:
                            g.DrawPolygon(pen,new[]{new Point(10,2),new Point(14,2),new Point(15,5),new Point(18,6),
                                new Point(20,5),new Point(22,9),new Point(20,11),new Point(20,13),new Point(22,15),
                                new Point(20,19),new Point(18,18),new Point(15,19),new Point(14,22),new Point(10,22),
                                new Point(9,19),new Point(6,18),new Point(4,19),new Point(2,15),new Point(4,13),
                                new Point(4,11),new Point(2,9),new Point(4,5),new Point(6,6),new Point(9,5)});
                            g.DrawEllipse(pen,9,9,6,6);break;
                        case Symbol.Layout:
                            g.DrawRectangle(pen,2,4,20,16);g.DrawLine(pen,15,4,15,20);g.DrawLine(pen,2,13,15,13);break;
                        case Symbol.Screen:
                            g.DrawRectangle(pen,2,4,20,13);g.DrawLine(pen,12,17,12,21);g.DrawLine(pen,7,21,17,21);break;
                        case Symbol.Keyboard:
                            g.DrawRectangle(pen,2,5,20,14);
                            for(int col=6;col<20;col+=4)for(int row=9;row<14;row+=4)g.FillRectangle(brush,col-1,row-1,2,2);
                            g.DrawLine(pen,8,16,16,16);break;
                        case Symbol.Diagnostics:
                            g.DrawLines(pen,new[]{new Point(2,12),new Point(7,12),new Point(10,3),new Point(14,21),new Point(17,12),new Point(22,12)});break;
                        case Symbol.Eye:
                            g.DrawBezier(pen,2,12,7,3,17,3,22,12);g.DrawBezier(pen,2,12,7,21,17,21,22,12);
                            g.DrawEllipse(pen,9,9,6,6);break;
                        case Symbol.Play: case Symbol.NextCue:
                            int left=symbol==Symbol.Play?5:3;
                            g.FillPolygon(brush,new[]{new Point(left,3),new Point(left+15,12),new Point(left,21)});
                            if(symbol==Symbol.NextCue)g.DrawLine(pen,20,4,20,20);break;
                        case Symbol.Exit:
                            g.DrawLines(pen,new[]{new Point(11,3),new Point(3,3),new Point(3,21),new Point(11,21)});
                            g.DrawLine(pen,9,12,22,12);Chevron(g,pen,17,7,22,12,17,17);break;
                        case Symbol.Cut:
                            g.DrawEllipse(pen,2,3,6,6);g.DrawEllipse(pen,2,15,6,6);
                            g.DrawLine(pen,8,8,21,20);g.DrawLine(pen,8,16,21,4);break;
                        case Symbol.Stop: g.FillRectangle(brush,4,4,16,16);break;
                        case Symbol.Edit:
                            g.DrawPolygon(pen,new[]{new Point(3,21),new Point(4,15),new Point(16,3),new Point(21,8),new Point(9,20)});
                            g.DrawLine(pen,13,6,18,11);break;
                        case Symbol.Layers:
                            g.DrawPolygon(pen,new[]{new Point(12,3),new Point(22,8),new Point(12,13),new Point(2,8)});
                            Chevron(g,pen,2,12,12,17,22,12);Chevron(g,pen,2,16,12,21,22,16);break;
                        case Symbol.Up: case Symbol.Down:
                            int top=symbol==Symbol.Up?5:19;
                            g.DrawLine(pen,12,5,12,19);Chevron(g,pen,6,12,12,top,18,12);break;
                        case Symbol.Reset:
                            Chevron(g,pen,8,3,3,8,8,13);g.DrawLine(pen,3,8,15,8);
                            g.DrawArc(pen,9,8,12,12,-90,180);g.DrawLine(pen,15,20,8,20);break;
                        case Symbol.Refresh:
                            g.DrawArc(pen,4,4,16,16,18,140);g.DrawArc(pen,4,4,16,16,198,140);
                            g.DrawLines(pen,new[]{new Point(3,10),new Point(3,15),new Point(8,15)});
                            g.DrawLines(pen,new[]{new Point(16,9),new Point(21,9),new Point(21,14)});break;
                        case Symbol.Save:
                            g.DrawPolygon(pen,new[]{new Point(3,3),new Point(16,3),new Point(21,8),new Point(21,21),new Point(3,21)});
                            g.DrawRectangle(pen,7,13,10,8);g.DrawLine(pen,8,4,8,8);g.DrawLine(pen,8,8,14,8);break;
                        case Symbol.Copy:
                            g.DrawRectangle(pen,3,3,13,13);g.DrawLines(pen,new[]{new Point(8,17),new Point(8,21),new Point(21,21),new Point(21,8),new Point(17,8)});break;
                        case Symbol.Download:
                            g.DrawLine(pen,12,3,12,16);Chevron(g,pen,7,11,12,16,17,11);
                            g.DrawLines(pen,new[]{new Point(3,16),new Point(3,21),new Point(21,21),new Point(21,16)});break;
                        case Symbol.Check: Chevron(g,pen,3,12,9,18,21,5);break;
                        case Symbol.Close: g.DrawLine(pen,5,5,19,19);g.DrawLine(pen,5,19,19,5);break;
                        case Symbol.Plus: g.DrawLine(pen,4,12,20,12);g.DrawLine(pen,12,4,12,20);break;
                        case Symbol.Trash:
                            g.DrawLine(pen,4,6,20,6);g.DrawLine(pen,9,3,15,3);g.DrawRectangle(pen,6,6,12,15);
                            g.DrawLine(pen,10,10,10,17);g.DrawLine(pen,14,10,14,17);break;
                        case Symbol.Lock: g.DrawArc(pen,7,3,10,13,180,180);g.DrawRectangle(pen,4,10,16,11);break;
                        case Symbol.Timer:
                            g.DrawEllipse(pen,4,6,16,16);g.DrawLine(pen,9,2,15,2);g.DrawLine(pen,12,10,12,14);g.DrawLine(pen,12,14,15,15);break;
                        case Symbol.Disconnect:
                            g.DrawArc(pen,4,5,16,16,-55,290);g.DrawLine(pen,12,2,12,12);break;
                        case Symbol.Back: g.DrawLine(pen,3,12,21,12);Chevron(g,pen,15,6,21,12,15,18);break;
                    }
                }
            }
            finally { g.Restore(saved); }
        }

        private static void Chevron(Graphics g,Pen pen,int x1,int y1,int x2,int y2,int x3,int y3)
        {
            g.DrawLine(pen,x1,y1,x2,y2);g.DrawLine(pen,x2,y2,x3,y3);
        }

        private static void DrawSettingsItem(Graphics g,string title,Rectangle bounds,Font font,Color color)
        {
            var symbol=ActionSymbol(title);
            int size=(int)Math.Round(18*g.DpiX/96f);
            if (symbol!=Symbol.None && bounds.Width>size+font.Height*6)
            {
                DrawSymbol(g,symbol,Ui.English?bounds.Left:bounds.Right-size,bounds.Y+(bounds.Height-size)/2,size,color);
                if(Ui.English)bounds.X+=size+size/2;
                bounds.Width-=size+size/2;
            }
            TextRenderer.DrawText(g,title,font,bounds,color,
                Ui.TextDirection|TextFormatFlags.VerticalCenter|TextFormatFlags.SingleLine);
        }

        private sealed class OperatorButton : Button
        {
            private Symbol symbol;
            private bool hover,space;
            private int measured,measuredDpi;
            private static TextFormatFlags Flags { get { return TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter |
                (Ui.English?0:TextFormatFlags.RightToLeft) | TextFormatFlags.HorizontalCenter | TextFormatFlags.NoPadding |
                TextFormatFlags.NoPrefix; } }

            protected override void OnTextChanged(EventArgs e)
            {
                measured=0;
                symbol=ActionSymbol(Text);
                base.OnTextChanged(e);
            }
            protected override void OnFontChanged(EventArgs e) { measured=0; base.OnFontChanged(e); }
            protected override void OnMouseEnter(EventArgs e) { hover=true; base.OnMouseEnter(e); }
            protected override void OnMouseLeave(EventArgs e) { hover=false; base.OnMouseLeave(e); }
            protected override void OnKeyDown(KeyEventArgs e) { if(e.KeyCode==Keys.Space)space=true; base.OnKeyDown(e); }
            protected override void OnKeyUp(KeyEventArgs e) { space=false; base.OnKeyUp(e); }
            protected override void OnLostFocus(EventArgs e) { space=false; base.OnLostFocus(e); }

            protected override void OnPaint(PaintEventArgs e)
            {
                var g=e.Graphics;
                int dpi=(int)g.DpiX;
                if(measured==0 || measuredDpi!=dpi)
                {
                    measuredDpi=dpi;
                    measured=TextRenderer.MeasureText(g,Text,Font,Size.Empty,Flags).Width;
                }
                int size=Math.Min(ClientSize.Height-8,(int)Math.Round(18*dpi/96f));
                int gap=Math.Max(4,size/3);
                if (measured+size+gap+10>ClientSize.Width)
                {
                    size=Math.Min(size,(int)Math.Round(15*dpi/96f));
                    gap=Math.Max(3,size/4);
                }
                // Never shorten a layer number or key label to fit decoration.
                bool show=symbol!=Symbol.None && size>=14 && measured+size+gap+10<=ClientSize.Width;
                var color=Enabled?ForeColor:Rgb(0x8da4bc);
                bool down=Enabled && (space || (hover && Capture && (MouseButtons & MouseButtons.Left)!=0));
                var fill=Enabled ? BackColor : Card;
                if(Enabled && (hover || down))
                    fill=down ? ControlPaint.Dark(fill,.13f) : fill==Card ? FlatAppearance.MouseOverBackColor : ControlPaint.Light(fill,.12f);
                g.Clear(fill);
                if(Enabled) ControlPaint.DrawBorder(g,ClientRectangle,FlatAppearance.BorderColor,ButtonBorderStyle.Solid);
                var label=ClientRectangle;
                if(down)label.Offset(0,1);
                if(show)
                {
                    int left=(label.Width-measured-size-gap)/2;
                    DrawSymbol(g,symbol,Ui.English?left:left+measured+gap,label.Y+(label.Height-size)/2,size,color);
                    if(Ui.English)label.X+=size+gap;
                    label.Width-=size+gap;
                }
                TextRenderer.DrawText(g,Text,Font,label,color,Flags);
                if(Enabled && Focused && ShowFocusCues)
                    ControlPaint.DrawFocusRectangle(g,Rectangle.Inflate(ClientRectangle,-4,-4),ForeColor,fill);
            }
        }
    }
}
