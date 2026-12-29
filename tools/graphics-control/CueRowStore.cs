using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace MadarGraphics
{
    internal static class LocalRowFingerprint
    {
        internal static string Hash(byte[] bytes)
        {
            using (var sha=SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();
        }
        internal static string ForFile(string fullPath,string json)
        {
            return Hash(Encoding.UTF8.GetBytes(fullPath.ToUpperInvariant()+"\0"+Hash(Encoding.UTF8.GetBytes(json))));
        }
    }

    public sealed partial class ControlWindow
    {
        // An encrypted per-user sidecar in the operator profile. A device or
        // transfer payload cannot supply a filename, a key or a persisted row.
        private sealed class CueRowStore
        {
            internal static string ReadError { get { return Ui.T("تعذّر فتح جدول البيانات المحلي. أعد فتح القائمة بعد فحص الملف والصلاحيات."); } }
            private const int Format=1, MaxRows=32768, MaxBytes=16*1024*1024;
            private readonly string folder, path;
            private readonly byte[] purpose;
            private string revision;
            internal bool Unavailable { get; private set; }
            internal CueRowStore(string profile,string identity)
            {
                folder=Path.Combine(Path.GetDirectoryName(profile),"CueRows");
                path=Path.Combine(folder,identity+".dpapi");
                purpose=Encoding.UTF8.GetBytes("Madar.Graphics.CueRows.v1:"+identity);
            }

            private byte[] ReadCipher()
            {
                var file=new FileInfo(path);
                if (!file.Exists) return null;
                if ((file.Attributes&FileAttributes.ReparsePoint)!=0 || file.Length>MaxBytes+4096 || file.Length==0)
                    throw new InvalidDataException();
                return File.ReadAllBytes(path);
            }

            internal void Restore(LocalPlaylist tab,List<Entry> entries)
            {
                try
                {
                    if (!Directory.Exists(folder)) return;
                    LocalLibrary.Folder(folder,false);
                    var cipher=ReadCipher();
                    if (cipher==null) return;
                    var plain=ProtectedData.Unprotect(cipher,purpose,DataProtectionScope.CurrentUser);
                    try {
                        using (var input=new BinaryReader(new MemoryStream(plain,false),new UTF8Encoding(false,true))) {
                            if (input.ReadInt32()!=Format) throw new InvalidDataException();
                            int count=input.ReadInt32(), remaining=MaxRows;
                            if (count<1 || count>entries.Count) throw new InvalidDataException();
                            for(int i=0;i<count;i++) {
                                int index=input.ReadInt32();
                                if (index<1 || index>entries.Count) throw new InvalidDataException();
                                var cue=entries[index-1].Cue;
                                if (input.ReadString()!=cue.LocalRowKey) throw new InvalidDataException();
                                int n=input.ReadInt32(), position=input.ReadInt32();
                                if (n<1 || n>RowLimit || n>remaining || position<0 || position>=n) throw new InvalidDataException();
                                remaining-=n;
                                var sheet=new CueRows { Position=position };
                                for (int j=0;j<n;j++) {
                                    var row=new Dictionary<string,string>();
                                    int fields=input.ReadInt32();
                                    if (fields<0 || fields>cue.Fields.Count) throw new InvalidDataException();
                                    for (int k=0;k<fields;k++) {
                                        string key=input.ReadString(), text=input.ReadString();
                                        CueField field;
                                        if (!cue.Fields.TryGetValue(key,out field) || !field.Accepts(text)) throw new InvalidDataException();
                                        row.Add(key,text);
                                    }
                                    foreach (var field in cue.Fields)
                                        if (field.Value.Required && !row.ContainsKey(field.Key)) throw new InvalidDataException();
                                    sheet.Values.Add(row);
                                }
                                tab.Sheets.Add(index,sheet);
                                var selected=sheet.Values[position];
                                if (!SameRow(selected,cue.Values)) tab.Drafts[index]=new Dictionary<string,string>(selected);
                            }
                            if (input.BaseStream.Position!=plain.Length) throw new InvalidDataException();
                        }
                        revision=LocalRowFingerprint.Hash(cipher);
                    } finally { Array.Clear(plain,0,plain.Length); }
                }
                catch (Exception) {
                    // A damaged or mismatched file must never seed a partial
                    // preview or be silently replaced by an empty collection.
                    tab.Sheets.Clear(); tab.Drafts.Clear(); Unavailable=true;
                }
            }

            private byte[] Encrypt(Dictionary<int,CueRows> all,List<Entry> entries)
            {
                using (var buffer=new MemoryStream())
                using (var writer=new BinaryWriter(buffer,new UTF8Encoding(false,true)))
                {
                    try {
                        writer.Write(Format); writer.Write(all.Count);
                        int remaining=MaxRows;
                        foreach(var item in all) {
                            writer.Write(item.Key); writer.Write(entries[item.Key-1].Cue.LocalRowKey);
                            var sheet=item.Value;
                            if (sheet.Values.Count>remaining) throw new InvalidDataException();
                            remaining-=sheet.Values.Count;
                            writer.Write(sheet.Values.Count); writer.Write(sheet.Position);
                            foreach(var row in sheet.Values) {
                                writer.Write(row.Count);
                                foreach(var pair in row) { writer.Write(pair.Key); writer.Write(pair.Value); }
                                if (buffer.Length>MaxBytes) throw new InvalidDataException();
                            }
                        }
                        writer.Flush();
                        var data=buffer.ToArray();
                        try { return ProtectedData.Protect(data,purpose,DataProtectionScope.CurrentUser); }
                        finally { Array.Clear(data,0,data.Length); }
                    } finally { Array.Clear(buffer.GetBuffer(),0,(int)buffer.Length); }
                }
            }

            internal bool Save(Dictionary<int,CueRows> prior,List<Entry> entries,int index,CueRows table)
            {
                if (Unavailable) throw new InvalidDataException();
                LocalLibrary.Folder(folder,true);
                var all=new Dictionary<int,CueRows>(prior);
                all[index]=table;
                var encrypted=Encrypt(all,entries);
                string digest=LocalRowFingerprint.Hash(encrypted);
                // One file may be open in two tabs or Windows sessions. Reject a
                // stale replacement instead of silently overwriting newer edits.
                using (new FileStream(path+".lock",FileMode.CreateNew,FileAccess.Write,FileShare.None,4096,FileOptions.DeleteOnClose))
                {
                    var before=ReadCipher();
                    if ((before==null ? null : LocalRowFingerprint.Hash(before))!=revision) return false;
                    string temp=TemporaryFiles.NewName(folder,"rows");
                    bool created=false;
                    try {
                        using(var output=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                            created=true;
                            output.Write(encrypted,0,encrypted.Length);
                            output.Flush(true);
                        }
                        if (before==null) File.Move(temp,path);
                        else File.Replace(temp,path,null);
                        created=false;
                        revision=digest;
                        return true;
                    } finally { if (created) File.Delete(temp); }
                }
            }
        }

        private static bool SavedRow(LocalPlaylist tab,int number,Dictionary<string,string> value)
        {
            CueRows rows;
            return tab!=null && tab.RowStore!=null && tab.Sheets.TryGetValue(number,out rows) &&
                SameRow(rows.Values[rows.Position],value);
        }
        private static bool TabHasUnsavedRows(LocalPlaylist tab)
        {
            if (tab.RowStore==null && tab.Sheets.Count!=0) return true;
            foreach (var text in tab.Drafts) if (!SavedRow(tab,text.Key,text.Value)) return true;
            return false;
        }
        private bool UnsavedRows()
        {
            if (invalidField || ((currentTab==null || currentTab.RowStore==null) && sheets.Count!=0)) return true;
            foreach (var text in pendingText) if (!SavedRow(currentTab,text.Key.Number,text.Value)) return true;
            return false;
        }
    }
}
