using System;
using System.Collections.Generic;
using System.Web.Script.Serialization;

namespace MadarPrompter
{
    internal sealed class Status
    {
        internal string Title = "";
        internal int Wpm;
        internal bool Connected, Playing, Blank;
        internal long Generation;
    }

    // One browser controller at a time. Nothing here reaches disk or the clipboard.
    internal sealed class Controller
    {
        private readonly Func<long> milliseconds;
        private readonly object gate = new object();
        private readonly HashSet<string> retired = new HashSet<string>(StringComparer.Ordinal);
        private readonly List<Command> queue = new List<Command>();
        private string owner;
        private long lastSeen, generation, nextId, issued, acknowledged;
        private Status latest = new Status();

        private sealed class Command
        {
            public long id;
            public string action;
        }

        internal Controller(Func<long> clock) { milliseconds = clock; }

        private void Expire()
        {
            if (!latest.Connected || milliseconds() - lastSeen < 2100) return;
            queue.Clear();
            latest = new Status();
        }

        internal Status Read()
        {
            lock (gate) { Expire(); return latest; }
        }

        internal bool Enqueue(string action, long expectedGeneration)
        {
            switch (action)
            {
                case "play": case "pause": case "prev": case "next": case "restart":
                case "faster": case "slower": case "black": case "show": break;
                default: return false;
            }
            lock (gate)
            {
                Expire();
                if (!latest.Connected || generation != expectedGeneration || queue.Count >= 32) return false;
                queue.Add(new Command { id = ++nextId, action = action });
                return true;
            }
        }

        internal int Poll(string body, out string response)
        {
            response = "";
            var serializer = new JavaScriptSerializer { MaxJsonLength = 16384, RecursionLimit = 4 };
            Dictionary<string,object> values;
            try { values = serializer.DeserializeObject(body) as Dictionary<string,object>; }
            catch (ArgumentException) { return 400; }
            catch (InvalidOperationException) { return 400; }
            object name, client, playing, blank, speed, ack;
            if (values == null || values.Count != 6 ||
                !values.TryGetValue("title", out name) || !(name is string) ||
                !values.TryGetValue("client", out client) || !(client is string) ||
                !values.TryGetValue("playing", out playing) || !(playing is bool) ||
                !values.TryGetValue("blank", out blank) || !(blank is bool) ||
                !values.TryGetValue("wpm", out speed) || !(speed is int) ||
                !values.TryGetValue("ack", out ack) || !(ack is int || ack is long)) return 400;
            var id = (string)client;
            long received = Convert.ToInt64(ack);
            if (id.Length == 0 || id.Length > 128 || received < 0 || (int)speed < 0 || (int)speed > 9999) return 400;
            foreach (var c in id) if (c <= 32 || c > 126) return 400;
            var title = ((string)name).Replace('\r', ' ').Replace('\n', ' ').Replace('\0', ' ').Trim();
            if (title.Length > 250) title = title.Substring(0, 249) + "…";
            lock (gate)
            {
                Expire();
                if (retired.Contains(id)) return 409;
                if (owner != id)
                {
                    if (received != 0 || retired.Count >= 1024) return 409;
                    if (owner != null) retired.Add(owner);
                    queue.Clear();
                    issued = acknowledged = 0;
                    owner = id;
                    latest = new Status();
                }
                if (received > issued) return 400;
                // An old in-flight response must not roll state back.
                if (received < acknowledged) return 409;
                acknowledged = received;
                queue.RemoveAll(item => item.id <= received);
                if (!latest.Connected) generation++;
                lastSeen = milliseconds();
                latest = new Status { Generation = generation, Connected = true,
                    Title = title, Wpm = (int)speed, Playing = (bool)playing, Blank = (bool)blank };
                if (queue.Count != 0) issued = queue[queue.Count - 1].id;
                response = serializer.Serialize(new { commands = queue });
                return 200;
            }
        }
    }
}
