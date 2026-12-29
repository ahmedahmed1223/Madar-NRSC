using System;
using System.Collections.Generic;
using System.Globalization;
using System.Web.Script.Serialization;
using MadarStudioSync;

namespace MadarPrompter
{
    internal sealed class Status
    {
        internal string Title = "";
        internal string Studio;
        internal int Wpm;
        internal bool Connected, Playing, Blank, Manual, SupportsMotion;
        internal long Generation, ScriptId;
        internal bool Loading;
        internal string Selection;
    }

    // One browser controller at a time. Nothing here reaches disk or the clipboard.
    internal sealed class Controller
    {
        private readonly Func<long> milliseconds;
        private readonly object gate = new object();
        private readonly HashSet<string> retired = new HashSet<string>(StringComparer.Ordinal);
        private readonly List<Command> queue = new List<Command>();
        private string owner;
        private bool picker;
        private long lastSeen, generation, nextId, issued, acknowledged, scriptId;
        private Status latest = new Status();
        private StudioFollower studio;
        private long studioRevision;

        // Opt-in is native and session-only. Never send a directory or any
        // publisher content, just the IDs used to match the operator's copy.
        internal void Follow(StudioFollower source)
        {
            lock (gate) { studio = source; studioRevision++; }
        }

        private object StudioCue()
        {
            var frame = studio.Latest;
            if (frame == null) return null;
            return new {
                link = studioRevision, session = frame.Session, storyId = frame.StoryId,
                // A native catalog ID stays private. Only a matching opaque
                // selection is echoed. Local JSON copies use their own IDs.
                selection = linked != null && frame.ShowId == linked.Id ? linked.Token : null,
                showId = linked == null || frame.ShowId == "" ? frame.ShowId : null,
                state = frame.State, sequence = frame.Sequence.ToString(CultureInfo.InvariantCulture),
                take = frame.Take.ToString(CultureInfo.InvariantCulture)
            };
        }

        private class Command
        {
            public long id;
            public string action;
        }

        private class LoadCommand : Command
        {
            public object script;
        }
        private sealed class ReviewCommand : Command
        {
            public string name, bytes;
        }
        private sealed class LinkedCommand : LoadCommand
        {
            public string selection;
        }
        internal sealed class BulletinLink
        {
            internal readonly string Token = Guid.NewGuid().ToString("N");
            internal readonly string Id;
            internal readonly DateTime Date;
            internal readonly long LoadId;
            internal BulletinLink(DateTime date, string id, long loadId) { Date = date; Id = id; LoadId = loadId; }
        }
        private BulletinLink linked;

        internal Controller(Func<long> clock) { milliseconds = clock; }

        private void Expire()
        {
            if (!latest.Connected || milliseconds() - lastSeen < 2100) return;
            queue.Clear();
            linked = null;
            picker = false;
            latest = new Status();
        }

        internal Status Read()
        {
            lock (gate) { Expire(); return latest; }
        }

        private static bool Motion(string action) { return action == "manual" || action == "auto"; }
        private static bool Line(string action) { return action == "lineUp" || action == "lineDown"; }
        private static bool Extended(string action)
        {
            return Motion(action) || Line(action) || action == "fontUp" || action == "fontDown";
        }

        internal bool Enqueue(string action, long expectedGeneration, long? expectedScript = null)
        {
            switch (action)
            {
                case "play": case "pause": case "prev": case "next": case "restart":
                case "faster": case "slower": case "black": case "show": break;
                default:
                    if (!Extended(action)) return false;
                    break;
            }
            lock (gate)
            {
                Expire();
                if (!latest.Connected || generation != expectedGeneration || queue.Count >= 32) return false;
                // A click can arrive after the new script was sent, or even
                // after its receipt but before this window has refreshed.
                // Blackout remains available throughout a handover.
                if (action != "black" && ((expectedScript.HasValue && expectedScript.Value != scriptId) ||
                    queue.Exists(item => item.action == "load"))) return false;
                if (!latest.SupportsMotion && Extended(action)) return false;
                bool automatic = action == "play" || action == "faster" || action == "slower";
                if (automatic && latest.Manual) return false;
                if (Line(action) && (!latest.Manual || latest.Blank)) return false;
                if (Motion(action) && latest.Manual == (action == "manual")) return false;
                // Until the browser acknowledges a mode change, a stale click must
                // neither switch twice nor start reading in the new mode.
                if ((Motion(action) || automatic || Line(action)) && queue.Exists(item => Motion(item.action))) return false;
                queue.Add(new Command { id = ++nextId, action = action });
                return true;
            }
        }

        internal int RequestPicker(string body)
        {
            var values = Parse(body);
            object client;
            if (values == null || values.Count != 1 || !values.TryGetValue("client", out client) || !(client is string)) return 400;
            lock (gate)
            {
                Expire();
                if (!latest.Connected || owner != (string)client) return 409;
                picker = true;
                return 200;
            }
        }

        // Check ownership again when publishing a staged change. Keep potentially
        // slow preparation off the lock used by playback commands.
        internal bool IsCurrentClient(string client, Action publish = null)
        {
            lock (gate)
            {
                Expire();
                if (!latest.Connected || owner != client) return false;
                if (publish != null) publish();
                return true;
            }
        }

        internal bool TakePickerRequest(long expectedGeneration)
        {
            lock (gate)
            {
                Expire();
                if (!picker || !latest.Connected || generation != expectedGeneration) return false;
                picker = false;
                return true;
            }
        }

        internal bool EnqueueScript(object script, long expectedGeneration)
        {
            return EnqueueMadarScript(script, expectedGeneration, DateTime.MinValue, null, null);
        }

        // Stage one file in the operator's existing import dialog. Keep the
        // current bulletin and its refresh link until an explicit replacement.
        internal bool EnqueueReview(string name, byte[] content, long expectedGeneration)
        {
            if (content.Length > 4 * 1024 * 1024) return false;
            string bytes = Convert.ToBase64String(content);
            lock (gate)
            {
                Expire();
                if (!latest.Connected || latest.Playing || generation != expectedGeneration ||
                    picker || queue.Count != 0) return false;
                queue.Add(new ReviewCommand { id = ++nextId, action = "reviewFile", name = name, bytes = bytes });
                return true;
            }
        }

        internal bool EnqueueMadarScript(object script, long expectedGeneration, DateTime date, string kind, string id)
        {
            lock (gate)
            {
                Expire();
                if (!latest.Connected || generation != expectedGeneration) return false;
                // Commands intended for the previous script cannot apply to its replacement.
                queue.Clear();
                long load = ++nextId;
                scriptId = load;
                linked = kind == "bulletin" && !String.IsNullOrWhiteSpace(id) ? new BulletinLink(date, id, load) : null;
                if (linked == null) queue.Add(new LoadCommand { id = load, action = "load", script = script });
                else queue.Add(new LinkedCommand { id = load, action = "load", script = script, selection = linked.Token });
                return true;
            }
        }

        internal BulletinLink LinkedBulletin(long expectedGeneration)
        {
            lock (gate) {
                Expire();
                return latest.Connected && generation == expectedGeneration && linked != null &&
                    acknowledged >= linked.LoadId ? linked : null;
            }
        }

        internal void UnlinkBulletin()
        {
            lock (gate) {
                linked = null;
                queue.RemoveAll(item => item is LinkedCommand);
            }
        }

        internal bool EnqueueRefresh(object script, long expectedGeneration, string token)
        {
            lock (gate) {
                Expire();
                if (!latest.Connected || generation != expectedGeneration || linked == null || linked.Token != token ||
                    acknowledged < linked.LoadId || queue.Count >= 32 || queue.Exists(item => item is LoadCommand || item is ReviewCommand)) return false;
                // A refresh must neither replace the current script nor drop pending presenter controls.
                queue.Add(new LinkedCommand { id = ++nextId, action = "refreshUpcoming", script = script, selection = token });
                return true;
            }
        }

        private static Dictionary<string,object> Parse(string body)
        {
            var serializer = new JavaScriptSerializer { MaxJsonLength = 16384, RecursionLimit = 4 };
            try { return serializer.DeserializeObject(body) as Dictionary<string,object>; }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
        }

        internal int Poll(string body, out string response)
        {
            response = "";
            var values = Parse(body);
            if (values == null) return 400;
            object name, client, playing, blank, speed, ack, manual;
            bool supportsMotion = values.TryGetValue("manual", out manual);
            object selection;
            bool linkedLoad = values.TryGetValue("selection", out selection);
            object studioStatus;
            bool hasStudio = values.TryGetValue("studio", out studioStatus);
            if (hasStudio) switch (studioStatus as string) {
                case "offline": case "script": case "manual": case "ready": case "story": case "waiting": break;
                default: return 400;
            }
            if (linkedLoad && (!(selection is string) || ((string)selection).Length != 32)) return 400;
            if (values.Count != (supportsMotion ? 7 : 6) + (linkedLoad ? 1 : 0) + (hasStudio ? 1 : 0) || (supportsMotion && !(manual is bool)) ||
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
                    linked = null;
                    picker = false;
                    issued = acknowledged = scriptId = 0;
                    owner = id;
                    latest = new Status();
                }
                if (received > issued) return 400;
                // An old in-flight response must not roll state back.
                if (received < acknowledged) return 409;
                acknowledged = received;
                if (linked != null && received >= linked.LoadId && !Object.Equals(linked.Token, selection)) UnlinkBulletin();
                queue.RemoveAll(item => item.id <= received || (!supportsMotion && Extended(item.action)));
                if (!latest.Connected) { generation++; studioRevision++; }
                lastSeen = milliseconds();
                bool isManual = supportsMotion && (bool)manual;
                bool isPlaying = !isManual && (bool)playing;
                bool loading = queue.Exists(item => item.action == "load");
                string token = linked == null ? null : linked.Token;
                // The native timer uses reference identity to skip repaints.
                // Lease renewal and command delivery still happen on every poll.
                if (!latest.Connected || latest.Generation != generation || latest.ScriptId != scriptId ||
                    latest.Loading != loading || latest.Selection != token || latest.SupportsMotion != supportsMotion ||
                    latest.Manual != isManual || latest.Title != title || latest.Wpm != (int)speed ||
                    latest.Playing != isPlaying || latest.Blank != (bool)blank || latest.Studio != (studioStatus as string))
                    latest = new Status { Generation = generation, ScriptId = scriptId, Loading = loading, Selection = token,
                        Connected = true, SupportsMotion = supportsMotion, Manual = isManual, Title = title,
                        Wpm = (int)speed, Playing = isPlaying, Blank = (bool)blank, Studio = studioStatus as string };
                if (queue.Count != 0) issued = queue[queue.Count - 1].id;
                var serializer = new JavaScriptSerializer { MaxJsonLength = 6 * 1024 * 1024, RecursionLimit = 12 };
                response = studio == null ? serializer.Serialize(new { commands = queue }) :
                    serializer.Serialize(new { commands = queue,
                        studio = linkedLoad && linked == null ? null : StudioCue() });
                return 200;
            }
        }
    }
}
