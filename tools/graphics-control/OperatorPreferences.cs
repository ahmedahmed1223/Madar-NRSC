using System;
using System.Globalization;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace MadarGraphics
{
    // Closed, versioned format. No device paths, credentials, armed state or
    // executable commands can be represented in a workspace preference.
    internal sealed class OperatorPreferences
    {
        internal int Close, Appearance, Speed, Density, Headline;
        internal bool ConfirmSingle, English;
        internal int[] KeysForAction={4,5,6,7,0};
        internal static string[] Commands { get { return new[]{ Ui.T("إعادة المعاينة"),Ui.T("الدخول أو تطبيق النص"),Ui.T("تعديل الحقول"),Ui.T("عرض شاشة المراقبة"),Ui.T("خروج متحرّك للطبقة المحددة") }; } }
        internal static readonly int[] Available={0,2,3,4,5,6,7,8,9,10,11,12};
        internal static readonly string[] Presets={"saved","news","sport","show","laptop"};
        internal bool Valid()
        {
            if (Close<0||Close>2||Appearance<0||Appearance>2||Speed<0||Speed>2||Density<0||Density>2
                ||Headline<0||Headline>2||KeysForAction==null||KeysForAction.Length!=Commands.Length) return false;
            for(int i=0;i<KeysForAction.Length;++i){
                int key=KeysForAction[i];
                if(Array.IndexOf(Available,key)<0 || (key!=0 && Array.IndexOf(KeysForAction,key)!=i))return false;
            }
            return true;
        }
        internal static OperatorPreferences Read(string profile)
        {
            try {
                if(profile==null)return new OperatorPreferences();
                var file=new FileInfo(Path.Combine(LocalLibrary.Folder(Path.GetDirectoryName(profile),false),"operator-v1.txt"));
                if(!file.Exists||file.Length>80||(file.Attributes & FileAttributes.ReparsePoint)!=0)return new OperatorPreferences();
                string[] fields=File.ReadAllText(file.FullName,Encoding.ASCII).Split(',');
                int end=Commands.Length+4;
                if(fields.Length>=end && fields.Length<=end+3){
                    int[] v=Array.ConvertAll(fields,x=>Int32.Parse(x,NumberStyles.None,CultureInfo.InvariantCulture));
                    var settings=new OperatorPreferences { Close=v[0],Appearance=v[1],Speed=v[2],Density=v[3] };
                    if(v.Length>end)settings.Headline=v[end];
                    if(v.Length>=end+2) {
                        if(v[end+1]>1)return new OperatorPreferences();
                        settings.ConfirmSingle=v[end+1]==1;
                    }
                    if(v.Length==end+3) {
                        if(v[end+2]>1)return new OperatorPreferences();
                        settings.English=v[end+2]==1;
                    }
                    Array.Copy(v,4,settings.KeysForAction,0,Commands.Length);
                    if(settings.Valid())return settings;
                }
            } catch(Exception) { /* An unavailable profile must not stop a local rehearsal. */ }
            return new OperatorPreferences();
        }
        internal void Save(string profile)
        {
            if(!Valid())throw new InvalidDataException();
            string folder=LocalLibrary.Folder(Path.GetDirectoryName(profile),true);
            string path=Path.Combine(folder,"operator-v1.txt"), temp=TemporaryFiles.NewName(folder,"operator");
            int[] v=new int[7+Commands.Length];
            v[v.Length-3]=Headline;
            v[v.Length-2]=ConfirmSingle ? 1 : 0;
            v[v.Length-1]=English ? 1 : 0;
            v[0]=Close;v[1]=Appearance;v[2]=Speed;v[3]=Density;
            KeysForAction.CopyTo(v,4);
            var payload=Encoding.ASCII.GetBytes(String.Join(",",Array.ConvertAll(v,x=>x.ToString(CultureInfo.InvariantCulture))));
            bool own=false;
            try {
                using(var f=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
                    own=true;
                    f.Write(payload,0,payload.Length); f.Flush(true);
                }
                if(File.Exists(path)){
                    if((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException();
                    File.Replace(temp,path,null);
                }else File.Move(temp,path);
                own=false;
            } finally { if(own)File.Delete(temp); }
        }
    }
}
