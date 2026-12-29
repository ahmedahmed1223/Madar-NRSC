// Build-time only. Put the same ICO used by BrowserWindow and Tray in the
// verified, unsigned copy of Electron that becomes MadarPlayout.exe.
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;

namespace MadarPlayout
{
    public static class DesktopIcon
    {
        // Electron 45.8.2 win32-x64 has one icon group (1, en-US).
        const ushort Language = 1033;
        const int Icon = 3, GroupIcon = 14;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool UpdateResource(IntPtr update, IntPtr type, IntPtr name,
            ushort language, byte[] data, int size);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool EndUpdateResource(IntPtr update, bool discard);

        static void Put(IntPtr update, int type, int id, byte[] bytes)
        {
            if (!UpdateResource(update, (IntPtr)type, (IntPtr)id, Language, bytes, bytes.Length))
                throw new Win32Exception(Marshal.GetLastWin32Error());
        }

        public static void Embed(string executable, string iconPath)
        {
            byte[] ico = File.ReadAllBytes(iconPath);
            int count = BitConverter.ToUInt16(ico, 4);
            if (BitConverter.ToUInt32(ico, 0) != 0x10000 || count != 9)
                throw new InvalidDataException("Expected the nine Playout icon resolutions");

            // Each group entry stores a resource ID in place of the ICO file offset.
            var group = new byte[6 + 14 * count];
            Array.Copy(ico, group, 6);
            var update = BeginUpdateResource(executable, false);
            if (update == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
            try
            {
                for (int i = 0; i < count; i++)
                {
                    int entry = 6 + 16 * i;
                    int offset = BitConverter.ToInt32(ico, entry + 12);
                    int length = BitConverter.ToInt32(ico, entry + 8);
                    if (length <= 0 || offset < 6 + count * 16 || offset > ico.Length - length)
                        throw new InvalidDataException("Invalid icon image bounds");
                    var image = new byte[length];
                    Array.Copy(ico, offset, image, 0, length);
                    Put(update, Icon, i + 1, image);
                    Array.Copy(ico, entry, group, 6 + i * 14, 12);
                    group[6 + i * 14 + 12] = (byte)(i + 1);
                }
                Put(update, GroupIcon, 1, group);
            }
            catch
            {
                EndUpdateResource(update, true);
                throw;
            }
            if (!EndUpdateResource(update, false)) throw new Win32Exception(Marshal.GetLastWin32Error());
        }
    }
}
