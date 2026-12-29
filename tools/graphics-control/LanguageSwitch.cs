using System;
using System.Collections.Generic;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private readonly List<System.Action> localizedLabels = new List<System.Action>();
        private readonly Button languageSwitch=Action(Ui.English?"عربي":"EN");
        private bool relabeling;

        // Capture fixed labels once, before a document, field or account can be
        // loaded. A story named "Settings" must stay exactly as the editor wrote it.
        private void RememberLabels(Control node)
        {
            string name=Ui.Key(node.AccessibleName);
            if(name!=null) localizedLabels.Add(()=>node.AccessibleName=Ui.T(name));
            if((node is Button || node is Label || node==this) &&
                node!=heading && node!=status && node!=mode && node!=queueCount && node!=outputIndicator) {
                string label=Ui.Key(node.Text);
                if(label!=null) localizedLabels.Add(()=>node.Text=Ui.T(label));
            }
            if(node is TableLayoutPanel && node.RightToLeft==Ui.Direction &&
                node.Parent==pair) localizedLabels.Add(()=>node.RightToLeft=Ui.Direction);
            foreach(Control child in node.Controls)RememberLabels(child);
        }

        private void SwitchLanguage()
        {
            options.English=!options.English;
            try { if(devicePath!=null)options.Save(devicePath); }
            catch(Exception) {
                options.English=!options.English;
                status.Text=Ui.T("تعذّر حفظ الإعدادات. تحقّق من إمكانية الكتابة في ملفك المحلي.");
                return;
            }
            ApplyLanguage();
            ApplyOptions();
            RefreshControls();
        }

        private static void SetUiChoices(ComboBox box,string[] choices)
        {
            int selected=box.SelectedIndex;
            box.BeginUpdate();
            try {
                for(int i=0;i<choices.Length;i++)box.Items[i]=choices[i];
                box.SelectedIndex=selected;
            } finally {box.EndUpdate();}
        }

        private void ApplyLanguage()
        {
            if(Ui.English==options.English)return;
            string statusKey=Ui.Key(status.Text), outputKey=Ui.Key(outputIndicator.Text);
            relabeling=syncingField=loading=refreshingTabs=true;
            SuspendLayout();
            try {
                Ui.English=options.English;
                RightToLeft=Ui.Direction;
                foreach(var update in localizedLabels)update();
                languageSwitch.Text=Ui.English?"عربي":"EN";
                if(loaded==null) heading.Text=Ui.T("قائمة تشغيل الجرافيك");
                if(statusKey!=null) status.Text=Ui.T(statusKey);
                if(outputKey!=null) outputIndicator.Text=Ui.T(outputKey);
                mode.Text=blocked?Ui.T("افحص الجهاز"):physical?Ui.T("●  مخرج فعلي"):feed!=null?Ui.T("●  متصفح"):Ui.T("●  معاينة محلية");
                queueCount.Text=loaded==null?Ui.T("ترتيب التشغيل"):Ui.T("ترتيب التشغيل    ·    ")+queue.Items.Count;
                SetUiChoices(workMode,ModeLabels());
                SetUiChoices(motionMode,MotionLabels());
                SetUiChoices(screens,DisplayLabels());
                if(Selected!=null && fieldKeys.Count>0) {
                    var names=new string[fieldKeys.Count];
                    for(int i=0;i<names.Length;i++) {
                        string key=fieldKeys[i];
                        var field=Selected.Fields[key];
                        names[i]=FieldTitle(key,field)+(field.Required?" *":Ui.T(" (اختياري)"));
                    }
                    SetUiChoices(fieldChooser,names);
                }
                if(trayMenu!=null) {
                    trayMenu.RightToLeft=Ui.Direction;
                    trayMenu.Items[1].Text=Ui.T("إظهار الكنترول");
                    trayMenu.Items[2].Text=detached==null?Ui.T("مراقبة خرج المحرك"):Ui.T("إغلاق شاشة المراقبة");
                    trayMenu.Items[3].Text=Ui.T("الإعدادات");
                    trayMenu.Items[5].Text=Ui.T("إنهاء الكنترول…");
                    UpdateTray();
                }
                if(detached!=null) detached.Text=Ui.T("مدار · خرج المحرك قبل الإرسال");
                RefreshContinuity();
            } finally {
                ResumeLayout(true);
                relabeling=syncingField=loading=refreshingTabs=false;
            }
            if(currentTab==null)ShowPlaylistTabs();
            Invalidate(true);
        }
    }
}
