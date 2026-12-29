using System;
using System.IO;
using System.Threading;
using System.Web.Script.Serialization;

namespace MadarStudioSync
{
    // Two instances of this probe use the exact reader linked by CG and Prompter.
    internal static class StudioObserver
    {
        static void Main(string[] args)
        {
            if (args.Length == 2 && args[1] == "--brief-lock")
            {
                using (File.Open(Path.Combine(args[0], StudioFrame.FileName), FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    Console.WriteLine("locked");
                    Thread.Sleep(220);
                }
                return;
            }
            using (var reader = new StudioFollower())
            {
                reader.Configure(args[0]);
                string previous = "";
                var serializer = new JavaScriptSerializer();
                for (int i=0; i<600; i++)
                {
                    var frame = reader.Latest;
                    string json = serializer.Serialize(frame);
                    if (json != previous) Console.WriteLine(json);
                    previous = json;
                    Thread.Sleep(35);
                }
            }
        }
    }
}
