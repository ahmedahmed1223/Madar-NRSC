using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

namespace MadarPrompterTests
{
    // Invoke only the built application's listener and hidden control window.
    // Never enter Main or Show(), which would open the user's default browser.
    internal static class HiddenHost
    {
        private const BindingFlags Internal = BindingFlags.NonPublic | BindingFlags.Instance;
        private static readonly Assembly App = Assembly.LoadFrom(Path.Combine(
            AppDomain.CurrentDomain.BaseDirectory, "MadarPrompter.exe"));
        private static object Create(string name, params object[] args)
        {
            return Activator.CreateInstance(App.GetType("MadarPrompter." + name, true), Internal, null, args, null);
        }

        [STAThread]
        private static void Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            var watch = Stopwatch.StartNew();
            var state = Create("Controller", new Func<long>(() => watch.ElapsedMilliseconds));
            var testId = args.Length == 0 ? Guid.NewGuid() : Guid.Parse(args[0]);
            var prefs = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "test-display-" + testId.ToString("N"));
            using (var host = (IDisposable)Create("LocalHost", state, prefs))
            using (var window = (Form)Create("ControlWindow", host, state))
            {
                Console.WriteLine(host.GetType().GetProperty("Url", Internal).GetValue(host, null));
                string key;
                while ((key = Console.ReadLine()) != null && key != "exit")
                {
                    if (window.Visible) throw new Exception("Unexpected visible window");
                    var current = state.GetType().GetMethod("Read", Internal).Invoke(state, null);
                    var generation = current.GetType().GetField("Generation", Internal).GetValue(current);
                    // Acknowledge the real local endpoint without ever opening a login window.
                    if (key == "picker")
                    {
                        var accepted = state.GetType().GetMethod("TakePickerRequest", Internal)
                            .Invoke(state, new object[] { generation });
                        Console.WriteLine((bool)accepted ? "picker" : "missing");
                        continue;
                    }
                    if (key == "load" || key == "invalid")
                    {
                        var script = new { version = 1, active = key == "invalid" ? 7 : 0, title = "نشرة تجريبية", items = new[] {
                            new { id = "test", title = "نص من مدار", text = "عبارة خاصة من اختبار النسخة المصرح بها" } } };
                        var accepted = state.GetType().GetMethod("EnqueueScript", Internal)
                            .Invoke(state, new object[] { script, generation });
                        Console.WriteLine((bool)accepted ? key : "rejected");
                        continue;
                    }
                    if (key == "linkedLoad" || key == "linkedRefresh")
                    {
                        bool refresh = key == "linkedRefresh";
                        var script = new { version = 1, active = 0, title = "نشرة اختبار", items = new[] {
                            new { id = "first", title = "الحالي", text = refresh ? "تغيير لا يعرض" : "فقرة ثابتة" },
                            new { id = "second", title = refresh ? "التالي المعدل" : "التالي", text = refresh ? "تعديل جديد" : "نص قديم" } } };
                        if (!refresh)
                        {
                            var accepted = state.GetType().GetMethod("EnqueueMadarScript", Internal)
                                .Invoke(state, new object[] { script, generation, new DateTime(2026, 11, 29), "bulletin", "fixture" });
                            Console.WriteLine((bool)accepted ? key : "rejected");
                            continue;
                        }
                        var linked = state.GetType().GetMethod("LinkedBulletin", Internal).Invoke(state, new[] { generation });
                        if (linked == null) { Console.WriteLine("unlinked"); continue; }
                        var token = linked.GetType().GetField("Token", Internal).GetValue(linked);
                        var queued = state.GetType().GetMethod("EnqueueRefresh", Internal)
                            .Invoke(state, new object[] { script, generation, token });
                        Console.WriteLine((bool)queued ? key : "rejected");
                        continue;
                    }
                    if (key == "close")
                    {
                        var handle = window.Handle;
                        window.Close();
                        Console.WriteLine(!window.IsDisposed && !window.Visible ? "tray" : "unexpected");
                        continue;
                    }
                    window.GetType().GetMethod("Sync", Internal).Invoke(window, null);
                    if (key == "language" || key == "switch")
                    {
                        if (key == "switch")
                            typeof(Button).GetMethod("OnClick", Internal).Invoke(window.Controls["language"], new object[] { EventArgs.Empty });
                        Console.WriteLine(window.Text);
                        continue;
                    }
                    string name = key == "lineUp" ? "slower" : key == "lineDown" ? "faster" :
                        key == "manual" || key == "auto" ? "mode" : key;
                    var button = window.Controls[name];
                    if (key == "online")
                    {
                        Console.WriteLine((bool)current.GetType().GetField("Connected", Internal).GetValue(current) ? "yes" : "no");
                        continue;
                    }
                    switch (name)
                    {
                        case "play": case "next": case "prev": case "restart":
                        case "mode": case "fontUp": case "fontDown":
                        case "faster": case "slower": case "black": break;
                        default: throw new InvalidDataException("Not a local playback key");
                    }
                    if (button == null || !button.Enabled) throw new InvalidOperationException("Not enabled: " + key);
                    var action = (string)button.GetType().GetProperty("Action", Internal).GetValue(button, null);
                    if (key != name && action != key) throw new InvalidOperationException("Unexpected command: " + action);
                    typeof(Button).GetMethod("OnClick", Internal).Invoke(button, new object[] { EventArgs.Empty });
                    Console.WriteLine(action);
                }
            }
        }
    }
}
