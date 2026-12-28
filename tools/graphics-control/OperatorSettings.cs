using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private readonly Button operatorSettings=Action("الإعدادات");
        private OperatorPreferences options;
        private readonly ToolTip shortcuts=new ToolTip();
        private int originalRowHeight;
        private Font headlineFont;
        private void SetupOperator()
        {
            options=OperatorPreferences.Read(devicePath);
            originalRowHeight=queue.ItemHeight;
            operatorSettings.Click+=delegate { ConfigureOperator(); };
            ApplyOptions();
        }
        private Button[] CommandButtons()
        {
            return new Button[]{replay,take,edit,null,animateOut};
        }
        private bool OperatorShortcut(Keys key,IntPtr lparam)
        {
            if(key== (Keys.Control|Keys.Oemcomma) && !operatorSettings.ContainsFocus) {
                if((lparam.ToInt64()&0x40000000)==0) operatorSettings.PerformClick();
                return true;
            }
            if(key<Keys.F2 || key>Keys.F12 || !Enabled || !DisplayMonitors ||
                search.ContainsFocus || inlineDraft.ContainsFocus || fieldChooser.DroppedDown ||
                screens.DroppedDown || workMode.DroppedDown || playlists.DroppedDown) return false;
            int action=Array.IndexOf(options.KeysForAction,(int)key-(int)Keys.F1+1);
            if(action<0)return false;
            if((lparam.ToInt64()&0x40000000)!=0) return true; // Ignore held function keys.
            if(action==3) ToggleDetached();
            else {
                Button target=CommandButtons()[action];
                if(target.Enabled) target.PerformClick();
            }
            return true;
        }
        private int PreviewInterval { get { return options.Speed==0 ? 40 : options.Speed==1 ? 66 : 33; } }
        private void ApplyOptions()
        {
            // This is only the operator's display cadence. Never change actual device clocks.
            timer.Interval=Active ? 33 : PreviewInterval;
            int diff=options.Density==1?-5:options.Density==2?8:0;
            var previousFont=headlineFont;
            headlineFont=new Font(Font.FontFamily,options.Headline==1?11.5F:options.Headline==2?12.5F:10F,
                options.Headline==2?FontStyle.Bold:FontStyle.Regular);
            if(previousFont!=null)previousFont.Dispose();
            queue.ItemHeight=Math.Max(2*(headlineFont.Height+3),originalRowHeight+diff);
            queue.Invalidate();
            var controls=CommandButtons();
            for(int i=0;i<controls.Length;i++) if (controls[i]!=null)
                shortcuts.SetToolTip(controls[i],OperatorPreferences.Commands[i]+(options.KeysForAction[i]==0?"":"  ·  F"+options.KeysForAction[i])+
                    (controls[i]!=take ? "" : options.ConfirmSingle ? "  ·  مع مراجعة" : "  ·  تنفيذ فوري عند الاتصال"));
            shortcuts.SetToolTip(operatorSettings,"إعدادات الكنترول  ·  Ctrl + ,");
            ApplyTheme();
        }

        private void ApplyTheme()
        {
            // Preserve contrast and the PVW/PGM colours of the dark monitor,
            // rundown and indicators under all workspace themes.
            bool light=options.Appearance==1 || options.Appearance==2 && SystemColors.Window.GetBrightness()>.5f;
            BackColor=light ? Rgb(0xdde5ec) : Ink;
            var context=body.GetControlFromPosition(0,1);
            if(context!=null) {
                context.BackColor=light?Rgb(0xf6f8fb):Ink;
                foreach(Control control in context.Controls) {
                    if(control is Label || control is CheckBox) control.ForeColor=light?Ink:Pale;
                }
                heading.ForeColor=light?Ink:Color.White;
                destination.ForeColor=light?Ink:Pale;
            }
            foreach(Control c in body.Controls) {
                int row=body.GetRow(c);
                if(row==2||row==6)c.BackColor=Card;
                if(row==4 && c is TableLayoutPanel)c.BackColor=light?Rgb(0xf6f8fb):Ink;
            }
        }
        private ComboBox Choice(string name, string[] values,int selected)
        {
            var box=new ComboBox { AccessibleName=name,DropDownStyle=ComboBoxStyle.DropDownList,FlatStyle=FlatStyle.Flat,
                BackColor=Ink, ForeColor=Color.White,Dock=DockStyle.Fill,Margin=new Padding(8,10,8,2) };
            box.Items.AddRange(values);
            DarkList(box);
            box.SelectedIndex=selected;
            return box;
        }
        private static void Field(TableLayoutPanel page,string label,ComboBox control,int row)
        {
            page.Controls.Add(Caption(label),0,row);
            page.Controls.Add(control,1,row);
        }
        private static void SectionNote(TableLayoutPanel page,string note,int row)
        {
            var info=Caption(note);
            info.TextAlign=ContentAlignment.TopLeft;
            info.Margin=new Padding(8,12,8,4);
            page.Controls.Add(info,0,row); page.SetColumnSpan(info,2);
        }
        private void ConfigureOperator()
        {
            if(!Enabled)return;
            using(var dialog=new OperatorDialog(this) { Text="مدار | إعدادات الكنترول",Icon=ApplicationIcon,Font=Font,RightToLeft=RightToLeft.Yes,
                RightToLeftLayout=true,BackColor=Ink,ForeColor=Color.White,ClientSize=new Size(820,488),
                FormBorderStyle=FormBorderStyle.FixedDialog,MinimizeBox=false,MaximizeBox=false,StartPosition=FormStartPosition.CenterParent })
            using(var tick=new Timer { Interval=800 })
            {
                var layout=Grid(new[]{-100},new[]{48,-100,44,56});
                layout.Padding=new Padding(12,8,12,8);
                dialog.Controls.Add(layout);
                layout.Controls.Add(Strong("إعدادات هذا الجهاز",Color.White,15),0,0);
                var pages=Grid(new[]{184,-100},new[]{-100});
                layout.Controls.Add(pages,0,1);
                var nav=new ListBox { AccessibleName="أقسام إعدادات الكنترول", BackColor=Ink,ForeColor=Color.White,
                    BorderStyle=BorderStyle.None,Dock=DockStyle.Fill,IntegralHeight=false,DrawMode=DrawMode.OwnerDrawFixed,ItemHeight=46 };
                nav.Items.AddRange(new[]{"عام","مساحة العمل","لوحة المفاتيح","الاتصال والمخارج","تشخيص الخرج"});
                nav.DrawItem+=delegate(object sender,DrawItemEventArgs e){
                    if(e.Index<0)return;
                    bool sel=(e.State & DrawItemState.Selected)!=0;
                    using(var fill=new SolidBrush(sel?Signal:Ink)) e.Graphics.FillRectangle(fill,e.Bounds);
                    DrawSettingsItem(e.Graphics,(string)nav.Items[e.Index],Rectangle.Inflate(e.Bounds,-10,0),Font,sel?Color.White:Pale);
                    e.DrawFocusRectangle();
                };
                var content=new Panel { Dock=DockStyle.Fill,BackColor=Card,Padding=new Padding(12) };
                pages.Controls.Add(nav,0,0); pages.Controls.Add(content,1,0);
                var general=Grid(new[]{-40,-60},new[]{46,46,46,46,40,-100});
                var close=Choice("إغلاق النافذة",new[]{"إخفاء بجوار الساعة","السؤال عند الإغلاق","إنهاء بعد فحص الخرج"},options.Close);
                var theme=Choice("مظهر مساحة العمل",new[]{"داكن","إطار فاتح وشاشات داكنة","حسب ألوان نافذة ويندوز"},options.Appearance);
                var cadence=Choice("تحديث المعاينة",new[]{"متوازن · 25 إطارًا/ث","اقتصادي · 15 إطارًا/ث","سلس · 30 إطارًا/ث"},options.Speed);
                Field(general,close.AccessibleName,close,0); Field(general,theme.AccessibleName,theme,1); Field(general,cadence.AccessibleName,cadence,2);
                var headline=Choice("خط عناوين القائمة",new[]{"عادي","كبير","كبير وعريض"},options.Headline);
                Field(general,headline.AccessibleName,headline,3);
                var confirmSingle=new CheckBox { Text="طلب التأكيد عند كل دخول أو تطبيق للنص", Checked=options.ConfirmSingle,
                    AccessibleName="تأكيد الدخول وتطبيق النص", ForeColor=Color.White,Dock=DockStyle.Fill,Margin=new Padding(8,4,8,0) };
                general.Controls.Add(confirmSingle,0,4); general.SetColumnSpan(confirmSingle,2);
                SectionNote(general,"عند إلغاء التأكيد يُنفَّذ الأمر فورًا بالزر أو الاختصار. يبقى تأكيد تفعيل الجهاز وتتابع الخبر والعمل بنسخة قديمة إلزاميًا.",5);
                var view=Grid(new[]{-40,-60},new[]{54,54,52,52,-100});
                var preset=Choice("تخطيط الجلسة",new[]{"احتفظ بالحالي","نشرة","رياضة","برامج","محمول"},0);
                preset.Enabled=!splitLocked;
                var density=Choice("صفوف القائمة",new[]{"عادية","مضغوطة","مريحة"},options.Density);
                Field(view,preset.AccessibleName,preset,0); Field(view,density.AccessibleName,density,1);
                var monitor=Action(detached==null?"فتح شاشة مراقبة مستقلة":"إغلاق شاشة المراقبة");
                monitor.Click+=delegate { ToggleDetached(); monitor.Text=detached==null?"فتح شاشة مراقبة مستقلة":"إغلاق شاشة المراقبة"; };
                view.Controls.Add(monitor,0,2); view.SetColumnSpan(monitor,2);
                var custom=Action("ضبط التخطيط وخلفية الشفافية وحفظهما");
                view.Controls.Add(custom,0,3);view.SetColumnSpan(custom,2);
                SectionNote(view,"اسحب نافذة المراقبة إلى شاشة ثانية واضغط F11 لتكبيرها. تعرض صورة المحرك قبل الإرسال. تُحفظ نسب اللوحات من «التخطيط».",4);
                var keys=Grid(new[]{-66,-34},new[]{46,46,46,46,46,-100});
                var choices=new ComboBox[OperatorPreferences.Commands.Length];
                string[] keyNames=Array.ConvertAll(OperatorPreferences.Available,k=>k==0?"معطّل":"F"+k);
                for(int i=0;i<choices.Length;++i){
                    choices[i]=Choice(OperatorPreferences.Commands[i],keyNames,Array.IndexOf(OperatorPreferences.Available,options.KeysForAction[i]));
                    Field(keys,choices[i].AccessibleName,choices[i],i);
                }
                SectionNote(keys,"يتوقف تنفيذ الاختصارات أثناء الكتابة. Esc للإيقاف في الكنترول، وCtrl مع السهمين للتنقل بين العناصر.",5);
                var links=Grid(new[]{-50,-50},new[]{52,52,52,-100});
                Button redirect=null;
                bool dirty=false;
                var feedback=Caption("لا يؤدي حفظ التفضيلات إلى تفعيل أي مخرج.");
                confirmSingle.CheckedChanged+=delegate {dirty=true;feedback.Text="تعديلات غير محفوظة";};
                layout.Controls.Add(feedback,0,2);
                Action<Button,Button> link=(btn,target)=>{
                    btn.Click+=delegate {
                        if(dirty){ feedback.Text="احفظ تعديلاتك أو ألغها قبل الانتقال."; return; }
                        redirect=target; dialog.Close();
                    };
                };
                link(custom,layoutButton);
                var actions=new[]{deviceSettings,outputs,localLibrary,playlist,open,receive};
                var names=new[]{"اتصال الجهاز بمدار","المخارج والتسجيل","مكتبة الملفات المحلية","إدارة قائمة التشغيل","فتح ملف من الجهاز","استلام برمز"};
                for(int i=0;i<actions.Length;i++){
                    var b=Action(names[i]);link(b,actions[i]);b.Enabled=actions[i].Enabled;links.Controls.Add(b,i%2,i/2);
                }
                SectionNote(links,"تتوقف خيارات تغيير المصدر عند تشغيل عرض فعلي. راجع وجهة الإرسال قبل تفعيل أي جهاز.",3);
                var report=Caption("");report.AccessibleName="تشخيص الخرج";report.TextAlign=ContentAlignment.TopLeft;
                var diagnostics=Grid(new[]{-100},new[]{-100,48,52});
                var watch=Action("مراقبة عودة NDI");
                watch.Click+=delegate { ndiReturn.Toggle(feed); };
                diagnostics.Controls.Add(report,0,0); diagnostics.Controls.Add(watch,0,1);
                diagnostics.Controls.Add(Caption("تفتح نافذة استقبال منفصلة لإشارة هذا الجهاز فقط. لا تثبت الصورة وصول الإشارة إلى المحطة."),0,2);
                System.Action update=delegate {
                    watch.Enabled=ndiReturn.Available(feed);
                    watch.Text=ndiReturn.Running?"إغلاق نافذة عودة NDI":"مراقبة عودة NDI";
                    if(nav.SelectedIndex==4)report.Text=Report()+"\r\n\r\n"+(Active?"الطبقات قيد التشغيل  ·  "+RunningCount:"لا يوجد عرض جارٍ")+
                        "\r\n"+(ConnectionOffline?"انقطع اتصال مدار":"")+ "\r\n"+ndiReturn.Notice;
                };
                tick.Tick+=delegate {update();}; tick.Start();
                var panels=new Control[]{general,view,keys,links,diagnostics};
                foreach(var control in panels){control.Visible=false;content.Controls.Add(control);}
                nav.SelectedIndexChanged+=delegate {
                    for(int i=0;i<panels.Length;i++)panels[i].Visible=i==nav.SelectedIndex;
                    update();
                };
                nav.SelectedIndex=0;
                foreach(var panel in panels)foreach(Control control in panel.Controls)
                    if(control is ComboBox)((ComboBox)control).SelectedIndexChanged+=delegate {dirty=true;feedback.Text="تعديلات غير محفوظة";};
                var buttons=Grid(new[]{-33,-34,-33},new[]{-100});
                var cancel=Action("إلغاء");cancel.DialogResult=DialogResult.Cancel;dialog.CancelButton=cancel;
                var save=Action("حفظ الإعدادات"); Accent(save,Signal);
                save.Click+=delegate {
                    var change=new OperatorPreferences {Close=close.SelectedIndex,Appearance=theme.SelectedIndex,Speed=cadence.SelectedIndex,Density=density.SelectedIndex,Headline=headline.SelectedIndex,ConfirmSingle=confirmSingle.Checked};
                    for(int i=0;i<choices.Length;i++)change.KeysForAction[i]=OperatorPreferences.Available[choices[i].SelectedIndex];
                    if(!change.Valid()){nav.SelectedIndex=2;feedback.Text="اختر مفتاحًا مختلفًا لكل إجراء.";feedback.ForeColor=Red;return;}
                    try { if(devicePath!=null)change.Save(devicePath); }
                    catch(Exception){feedback.Text="تعذّر حفظ الإعدادات. تحقّق من إمكانية الكتابة في ملفك المحلي.";feedback.ForeColor=Red;return;}
                    options=change;
                    ApplyOptions();
                    RefreshControls();
                    if(preset.SelectedIndex>0)ApplyOperatorLayout(OperatorPreferences.Presets[preset.SelectedIndex]);
                    dialog.DialogResult=DialogResult.OK;
                };
                buttons.Controls.Add(save,0,0);buttons.Controls.Add(cancel,1,0);buttons.Controls.Add(DialogStop(dialog),2,0);
                layout.Controls.Add(buttons,0,3);
                dialog.ShowDialog(this);
                tick.Stop();
                if(redirect!=null && redirect.Enabled)redirect.PerformClick();
            }
        }
    }
}
