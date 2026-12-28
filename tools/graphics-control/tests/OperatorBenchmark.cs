using System;
using System.Diagnostics;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;

namespace MadarGraphics {
    // A separate test entry point. Never load the operator profile or output devices.
    static class OperatorBenchmark {
        static void Pump(int ms) {
            var t=Stopwatch.StartNew();
            while(t.ElapsedMilliseconds<ms) { Application.DoEvents(); Thread.Sleep(5); }
        }
        [STAThread] static void Main(string[] args) {
            var started=Stopwatch.StartNew();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var show=Show.Read(args[0]);
            using(var win=new ControlWindow { ShowInTaskbar=false, Opacity=0, Size=new Size(1366,728) }) {
                win.Show();
                win.LoadShow(show);
                win.Update();
                Application.DoEvents();
                long opened=started.ElapsedMilliseconds;
                if(win.queue.Items.Count<2 || win.Selected==null) throw new Exception("missing rundown");
                Pump(300);
                var process=Process.GetCurrentProcess();
                var cpu=process.TotalProcessorTime;
                var idle=Stopwatch.StartNew();
                Pump(4000);
                double usage=(process.TotalProcessorTime-cpu).TotalMilliseconds*100/(idle.Elapsed.TotalMilliseconds*Environment.ProcessorCount);
                var selection=new double[100];
                var command=new double[100];
                for(int i=0;i<100;++i) {
                    var t=Stopwatch.StartNew();
                    win.queue.SelectedIndex=(i+1)%win.queue.Items.Count;
                    win.Update();
                    Application.DoEvents();
                    selection[i]=t.Elapsed.TotalMilliseconds;
                    t.Restart();
                    win.replay.PerformClick();
                    Application.DoEvents();
                    command[i]=t.Elapsed.TotalMilliseconds;
                }
                Array.Sort(command); Array.Sort(selection);
                Console.WriteLine("open_ms={0} selection_p95_ms={1:F2} preview_handler_p95_ms={2:F2} idle_cpu_pct={3:F2} logical_cpu={4}",
                    opened,selection[94],command[94],usage,Environment.ProcessorCount);
                var large=new Show {Title="جدول قياس الأداء"};
                for(int i=0;i<1000;i++) {
                    var story=new Story { Id="test"+i,Title=(i%2==0?"بيروت ":"غزة ")+i };
                    story.Cues.Add(show.Stories[0].Cues[0]);
                    large.Stories.Add(story);
                }
                var load=Stopwatch.StartNew();
                win.LoadShow(large);
                win.Update(); Application.DoEvents();
                long filled=load.ElapsedMilliseconds;
                if(win.queue.Items.Count!=1000)throw new Exception("Incomplete list");
                for(int i=0;i<100;i++) {
                    var t=Stopwatch.StartNew();
                    win.search.Text=(i%2==0?"بيروت":"");
                    win.Update(); Application.DoEvents();
                    command[i]=t.Elapsed.TotalMilliseconds;
                    if(win.queue.Items.Count!=(i%2==0?500:1000))throw new Exception("Filter mismatch");
                    t.Restart();
                    win.queue.SelectedIndex=(17*i+1)%win.queue.Items.Count;
                    win.Update(); Application.DoEvents();
                    selection[i]=t.Elapsed.TotalMilliseconds;
                }
                Array.Sort(command); Array.Sort(selection);
                Console.WriteLine("rows=1000 load_ms={0} search_p95_ms={1:F2} selection_p95_ms={2:F2}",filled,command[94],selection[94]);
            }
        }
    }
}
