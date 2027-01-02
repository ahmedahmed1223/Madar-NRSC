using System;
using System.Diagnostics;
using System.Net.Sockets;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("ملقّن مدار")]
[assembly: AssemblyProduct("Madar Prompter")]
[assembly: AssemblyVersion("10.11.1.0")]
[assembly: AssemblyFileVersion("10.11.1.0")]
[assembly: AssemblyInformationalVersion("10.11.1")]
[assembly: AssemblyDescription("لوحة التحكم المحلية بملقّن مدار")]

namespace MadarPrompter
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            System.Net.ServicePointManager.SecurityProtocol = System.Net.SecurityProtocolType.Tls12;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var timer = Stopwatch.StartNew();
            var controller = new Controller(delegate { return timer.ElapsedMilliseconds; });
            try
            {
                using (var host = new LocalHost(controller))
                using (var window = new ControlWindow(host, controller)) Application.Run(window);
            }
            catch (SocketException)
            {
                var english = new DisplayPrefs(DisplayPrefs.DefaultDirectory).Language == "en";
                MessageBox.Show(UiText.Get(english, "تعذّر تشغيل الاتصال المحلي على هذا الجهاز. أغلق البرنامج وأعد المحاولة."),
                    UiText.Get(english, "ملقّن مدار"), MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }
    }
}
