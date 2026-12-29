using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

namespace MadarStudioSetup
{
    internal static class Links
    {
        [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
        private class ShellLink { }

        [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IShellLink
        {
            void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dest, int n, IntPtr find, uint flags);
            void GetIDList(out IntPtr list);
            void SetIDList(IntPtr list);
            void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int n);
            void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
            void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int n);
            void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string path);
            void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int n);
            void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string text);
            void GetHotkey(out short key);
            void SetHotkey(short key);
            void GetShowCmd(out int cmd);
            void SetShowCmd(int cmd);
            void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int n, out int index);
            void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
            void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, int reserved);
            void Resolve(IntPtr window, int flags);
            void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
        }

        internal static string Name(string program)
        {
            string app = Path.GetFileNameWithoutExtension(program).Substring(5);
            return "Madar " + (app == "Studio" ? "Studio OGraf" : app) + " " + Package.Version + ".lnk";
        }

        internal static bool Check(string menu, string folder, string program)
        {
            string file = Path.Combine(menu, Name(program));
            if (!Install.Exists(file, false)) return false;
            var link = (IShellLink)new ShellLink();
            try
            {
                ((IPersistFile)link).Load(file, 0);
                var dest = new StringBuilder(1024);
                var args = new StringBuilder(1024);
                var work = new StringBuilder(1024);
                link.GetPath(dest, dest.Capacity, IntPtr.Zero, 4); // raw path only, never Resolve
                link.GetArguments(args, args.Capacity);
                link.GetWorkingDirectory(work, work.Capacity);
                string target = Path.Combine(folder, program);
                if (args.Length != 0 || !String.Equals(dest.ToString(), target, StringComparison.OrdinalIgnoreCase) ||
                    !String.Equals(work.ToString(), Path.GetDirectoryName(target), StringComparison.OrdinalIgnoreCase))
                    throw Install.Conflict();
                return true;
            }
            finally { Marshal.ReleaseComObject(link); }
        }

        internal static void Add(string menu, string folder, string program)
        {
            if (Check(menu, folder, program)) return;
            string target = Path.Combine(folder, program);
            string temp = Path.Combine(menu, Guid.NewGuid().ToString("N") + ".lnk");
            var link = (IShellLink)new ShellLink();
            try
            {
                link.SetPath(target);
                link.SetWorkingDirectory(Path.GetDirectoryName(target));
                ((IPersistFile)link).Save(temp, true);
                File.Move(temp, Path.Combine(menu, Name(program)));
            }
            finally
            {
                Marshal.ReleaseComObject(link);
                File.Delete(temp);
            }
        }
    }
}
