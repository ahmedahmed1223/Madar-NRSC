using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace MadarGraphics
{
    public sealed partial class ControlWindow
    {
        private readonly TextBox inlineDraft = new TextBox {
            Dock=DockStyle.Fill, BackColor=Ink, ForeColor=Color.White, Margin=new Padding(8,3,8,5),
            BorderStyle=BorderStyle.FixedSingle, AccessibleName=Ui.T("نص حقل المعاينة"), MaxLength=250
        };
        private readonly ComboBox fieldChooser = new ComboBox {
            Dock=DockStyle.Fill, DropDownStyle=ComboBoxStyle.DropDownList, AccessibleName=Ui.T("حقل القالب"),
            FlatStyle=FlatStyle.Flat, Margin=new Padding(8,4,4,0), BackColor=Ink, ForeColor=Color.White
        };
        private readonly Button inlineReset=Action(Ui.T("تراجع"));
        private readonly Label inlineHint=Caption(Ui.T("حقول المعاينة")), fieldHelp=Caption("");
        private readonly List<string> fieldKeys = new List<string>();
        private readonly Dictionary<Entry,Dictionary<string,string>> pendingText = new Dictionary<Entry,Dictionary<string,string>>();
        private Entry firstLoadedEntry;
        private Entry editingEntry;
        private bool syncingField,invalidField;

        // Never pool by title or cue id. A reload rebuilds entries even if the
        // file is identical, and automatic previews must show only source data.
        private void RestorePendingInlineDraft()
        {
            var first=entries.Count==0 ? null : entries[0];
            if (firstLoadedEntry!=first)
            {
                pendingText.Clear();
                firstLoadedEntry=first;
            }
            if (Selection==null || AutomaticPreview) return;
            if (editingEntry!=Selection && draft==null) pendingText.TryGetValue(Selection,out draft);
            if (draft==null || (invalidField && editingEntry==Selection)) pendingText.Remove(Selection);
            else pendingText[Selection]=draft;
        }

        private TableLayoutPanel BuildInlinePreview()
        {
            var panel=Grid(new[]{-100},new[]{39,35,34,-100});
            panel.BackColor=Card;
            var title=Grid(new[]{-100,125,103},new[]{-100});
            title.Controls.Add(inlineHint,0,0);
            edit.Margin=tableButton.Margin=new Padding(3,3,3,3);
            tableButton.Click+=delegate { EditRows(); };
            title.Controls.Add(tableButton,1,0);
            title.Controls.Add(edit,2,0);
            panel.Controls.Add(title,0,0);
            var fields=Grid(new[]{-100,94},new[]{-100});
            DarkList(fieldChooser);
            inlineReset.Margin=new Padding(4,2,4,3);
            fields.Controls.Add(fieldChooser,0,0);
            fields.Controls.Add(inlineReset,1,0);
            panel.Controls.Add(fields,0,1);
            panel.Controls.Add(inlineDraft,0,2);
            fieldHelp.TextAlign=ContentAlignment.TopLeft;
            fieldHelp.AccessibleName=Ui.T("تعليمات حقل المعاينة");
            panel.Controls.Add(fieldHelp,0,3);
            fieldChooser.SelectedIndexChanged+=delegate { if (!syncingField) RefreshInlinePreview(); };
            inlineDraft.TextChanged+=delegate {
                if (syncingField || !inlineDraft.Enabled || editingEntry==null || editingEntry!=Selection || fieldChooser.SelectedIndex<0) return;
                string key=fieldKeys[fieldChooser.SelectedIndex];
                var field=Selected.Fields[key];
                string value=inlineDraft.Text.Trim();
                invalidField=(value.Length>0 || field.Required) && !field.Accepts(value);
                if (!invalidField)
                {
                    var changed=new Dictionary<string,string>(PreviewValues());
                    if (value.Length==0) changed.Remove(key);
                    else changed[key]=value;
                    // Editing a draft never triggers TAKE or UPDATE.
                    draft=changed;
                }
                syncingField=true;
                try { RefreshControls(); }
                finally { syncingField=false; }
            };
            inlineReset.Click+=delegate { invalidField=false; draft=null; RefreshControls(); };
            return panel;
        }

        private static string FieldTitle(string key,CueField field)
        {
            if (!String.IsNullOrWhiteSpace(field.Label)) return field.Label;
            switch(key)
            {
                case "headline": return Ui.T("العنوان");
                case "description": return Ui.T("الوصف");
                case "guest": return Ui.T("اسم الضيف");
                case "location": return Ui.T("الموقع");
                default: return key;
            }
        }

        private void RefreshInlinePreview()
        {
            bool editable=Selected!=null && Selected.Fields.Count>0 && !AutomaticPreview;
            if (!syncingField)
            {
                syncingField=true;
                try
                {
                    if (editingEntry!=Selection)
                    {
                        editingEntry=Selection;
                        invalidField=false;
                        fieldChooser.Items.Clear();
                        fieldKeys.Clear();
                        if (Selected!=null)
                            foreach (var item in Selected.Fields)
                            {
                                fieldKeys.Add(item.Key);
                                fieldChooser.Items.Add(FieldTitle(item.Key,item.Value)+(item.Value.Required ? " *" : Ui.T(" (اختياري)")));
                            }
                        if (fieldKeys.Count>0) fieldChooser.SelectedIndex=0;
                    }
                    if (!invalidField)
                    {
                        string value=null;
                        if (fieldChooser.SelectedIndex>=0)
                            PreviewValues().TryGetValue(fieldKeys[fieldChooser.SelectedIndex],out value);
                        if (inlineDraft.Text!=(value ?? "")) inlineDraft.Text=value ?? "";
                    }
                }
                finally { syncingField=false; }
            }
            inlineDraft.Enabled=editable;
            tableButton.Enabled=editable && !invalidField;
            fieldChooser.Enabled=editable && !invalidField;
            inlineReset.Enabled=!AutomaticPreview && (invalidField || draft!=null);
            inlineHint.ForeColor=invalidField ? Red : draft==null ? Pale : Mint;
            inlineHint.Text=invalidField ? Ui.T("صحّح النص أو تراجع") : AutomaticPreview ? Ui.T("معاينة تلقائية") :
                !editable ? Ui.T("لا حقول للتحرير") : draft!=null ? Ui.T("تعديل مؤقت للمعاينة") : Ui.T("حقول المعاينة");
            CueRows rows;
            if (tableButton.Enabled && sheets.TryGetValue(Selection.Number,out rows) && rows.Values.Count>1)
                inlineHint.Text=Ui.T("صفوف البيانات  ·  ")+rows.Values.Count;
            fieldHelp.ForeColor=invalidField ? Red : Pale;
            if (invalidField)
            {
                // Invalid input must never allow stale text to be confirmed, even after device polling.
                take.Enabled=sequence.Enabled=edit.Enabled=workMode.Enabled=false;
                var field=Selected.Fields[fieldKeys[fieldChooser.SelectedIndex]];
                fieldHelp.Text=String.IsNullOrWhiteSpace(inlineDraft.Text) ? Ui.T("هذا الحقل مطلوب.") :
                    Ui.T("أدخل نصًا من ")+field.Min+Ui.T(" إلى ")+field.Max+Ui.T(" حرفًا في سطر واحد.");
            }
            else if (!editable) fieldHelp.Text="";
            else if (draft!=null && SavedRow(currentTab,Selection.Number,draft))
                fieldHelp.Text=Ui.T("صف محفوظ محليًا · أنت في المعاينة فقط.");
            else if (draft!=null) fieldHelp.Text=Ui.T("التعديل مؤقت. لحفظه افتح جدول البيانات في قائمة من ملف محلي.");
            else fieldHelp.Text=Ui.T("يتغيّر نص المعاينة فقط حتى الضغط على دخول أو تطبيق النص.");
        }
    }
}
