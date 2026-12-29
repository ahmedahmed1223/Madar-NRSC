using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace MadarGraphics {
    internal sealed class TransferDialog : Form {
        internal MadarGraphics.Show Result;
        internal FollowSession Session;
        private readonly TextBox code = new TextBox {
            UseSystemPasswordChar = true, MaxLength = 2048, RightToLeft = RightToLeft.No,
            AccessibleName = Ui.T("رمز التسليم من النشرة"), Dock = DockStyle.Fill
        };
        private readonly Label hint = new Label { Dock = DockStyle.Fill };
        private readonly Button submit = new Button { Text = Ui.T("استلام"), Enabled = false, Dock = DockStyle.Fill };
        private HttpWebRequest active;
        internal TransferDialog() {
            Text = Ui.T("استلام قائمة تشغيل من مدار");
            StartPosition = FormStartPosition.CenterParent;
            MinimizeBox = MaximizeBox = false;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            Font = new Font("Segoe UI", 11);
            RightToLeft = Ui.Direction;
            RightToLeftLayout=!Ui.English;
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(548, 244);
            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 4, Padding = new Padding(16) };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            foreach (int height in new[] { 46, 40, 74, 50 }) layout.RowStyles.Add(new RowStyle(SizeType.Absolute, height));
            var help = new Label { Text = Ui.T("الصق رمز التسليم من النشرة. تأكد من عنوان مؤسستك قبل الاستلام."), Dock = DockStyle.Fill };
            var cancel = new Button { Text = Ui.T("إلغاء"), DialogResult = DialogResult.Cancel, Dock = DockStyle.Fill };
            layout.Controls.Add(help, 0, 0);
            layout.Controls.Add(code, 0, 1);
            layout.Controls.Add(hint, 0, 2);
            foreach (Control c in new Control[] { help, code, hint }) layout.SetColumnSpan(c, 2);
            layout.Controls.Add(submit, 0, 3);
            layout.Controls.Add(cancel, 1, 3);
            Controls.Add(layout);
            CancelButton = cancel;
            code.TextChanged += delegate {
                Uri origin;
                string token;
                bool follow;
                submit.Enabled = TryCode(code.Text.Trim(), out origin, out token, out follow);
                submit.Text = follow ? Ui.T("استلام ومتابعة") : Ui.T("استلام");
                hint.Text = submit.Enabled ? (follow ? Ui.T("متابعة حتى ٤ ساعات · تطبيق التحديثات يدويًا") : Ui.T("استلام نسخة ثابتة لمرة واحدة")) +
                    "\n\u200E" + origin.Authority :
                    (code.TextLength > 0 ? Ui.T("انسخ الرمز كاملًا من مدار.") : Ui.T("الرمز صالح لمرة واحدة خلال ٩٠ ثانية."));
            };
            submit.Click += Receive;
            FormClosed += delegate { if (active != null) active.Abort(); };
        }
        internal static bool TryCode(string input, out Uri origin, out string token, out bool follow) {
            origin = null;
            token = null;
            follow = false;
            var match = Regex.Match(input, @"\A(https://[A-Za-z0-9.-]{1,253}(?::[0-9]{1,5})?)/#madar-graphics(-follow)?=([0-9a-f]{64})\z");
            if (!match.Success || !Uri.TryCreate(match.Groups[1].Value, UriKind.Absolute, out origin)
                || origin.Port == 0 || origin.HostNameType != UriHostNameType.Dns || origin.IsLoopback
                || !String.Equals(origin.GetLeftPart(UriPartial.Authority), match.Groups[1].Value, StringComparison.OrdinalIgnoreCase))
                return false;
            follow = match.Groups[2].Success;
            token = match.Groups[3].Value;
            return true;
        }
        private async void Receive(object sender, EventArgs args) {
            Uri origin;
            string token;
            bool follow;
            if (!TryCode(code.Text.Trim(), out origin, out token, out follow)) return;
            code.Clear();
            code.Enabled = false;
            hint.Text = Ui.T("جارٍ استلام النشرة والتحقق من القوالب…");
            try {
                active = Transfer.Request(origin, "redeem");
                var request = active;
                var reply = await Task.Run(() => Transfer.Fetch(request, token, null));
                if (reply.Session != null && Transfer.Hex(reply.Session) && (!follow || IsDisposed || reply.Show.BulletinId == null))
                    await Transfer.Revoke(origin, reply.Session);
                if (IsDisposed) return;
                if (follow && (!Transfer.Hex(reply.Session) || reply.Show.BulletinId == null)) {
                    hint.Text = Ui.T("لم يؤكد الخادم جلسة المتابعة. انسخ رمز متابعة جديدًا.");
                    code.Enabled = true;
                    return;
                }
                Result = reply.Show;
                if (follow) Session = new FollowSession(origin, reply.Session, Result);
                DialogResult = DialogResult.OK;
            }
            catch (Exception e) {
                if (IsDisposed) return;
                var error = e as WebException;
                using (var response = error == null ? null : error.Response as HttpWebResponse) {
                    int status = response == null ? 0 : (int)response.StatusCode;
                    hint.Text = status == 410 ? Ui.T("انتهى الرمز أو استُخدم. انسخ رمزًا جديدًا من النشرة.") :
                        status == 409 ? Ui.T("تغيّرت النشرة. حدّثها في مدار وانسخ رمزًا جديدًا.") :
                        status == 403 ? Ui.T("راجع صلاحيات النشرة وعنوان مدار المعتمد.") :
                        Ui.T("تعذّر استلام القائمة. افحص الاتصال واطلب رمزًا جديدًا أو افتح ملف قائمة التشغيل.");
                }
                code.Enabled = true;
                code.Focus();
            }
            finally { active = null; }
        }
    }

    internal sealed class Transfer {
        internal Show Show;
        internal string Session;
        internal string LiveStory;
        internal static bool Hex(string value) { return value != null && Regex.IsMatch(value, @"\A[0-9a-f]{64}\z"); }
        internal static HttpWebRequest Request(Uri origin, string path) {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            var request = (HttpWebRequest)WebRequest.Create(new Uri(origin, "/api/v1/graphics-control/" + path));
            request.Method = "POST";
            request.ContentType = "application/json";
            request.Headers.Add("X-NRCS-Client", "web");
            request.AllowAutoRedirect = false;
            request.Timeout = request.ReadWriteTimeout = 15000;
            return request;
        }
        internal static string Payload(string token, string snapshot) {
            if (!Hex(token) || (snapshot != null && !Hex(snapshot))) throw new InvalidDataException();
            return "{\"token\":\"" + token + "\"" + (snapshot == null ? "" : ",\"snapshot\":\"" + snapshot + "\"") + "}";
        }
        internal static Transfer Fetch(HttpWebRequest request, string token, string snapshot, string state = null, string selector = null) {
            string json = Payload(token, snapshot);
            if (state != null) json = json.Substring(0,json.Length-1) + ",\"state\":" + state + "}";
            if (selector != null) json = json.Substring(0,json.Length-1) + ",\"selector\":" + selector + "}";
            string live,session;
            var raw=Post(request,json,snapshot!=null,16*1024*1024,out live,out session);
            return new Transfer {Show=raw==null?null:MadarGraphics.Show.Parse(raw),Session=session,LiveStory=live};
        }
        internal static string Post(HttpWebRequest request, string json, bool unchanged, int max, out string live, out string session) {
            var payload = Encoding.UTF8.GetBytes(json);
            request.ContentLength = payload.Length;
            using (var output = request.GetRequestStream()) output.Write(payload, 0, payload.Length);
            using (var response = (HttpWebResponse)request.GetResponse()) {
                live = response.Headers["X-Madar-Live-Story"];
                session = response.Headers["X-Madar-Graphics-Session"];
                if (response.StatusCode == HttpStatusCode.NoContent && unchanged) return null;
                if (response.StatusCode != HttpStatusCode.OK || response.ContentLength > max ||
                    !String.Equals(response.ContentType.Split(';')[0].Trim(), "application/json", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException();
                using (var stream = response.GetResponseStream())
                using (var buffer = new MemoryStream()) {
                    byte[] block = new byte[32768];
                    int n;
                    while ((n = stream.Read(block, 0, block.Length)) > 0) {
                        if (buffer.Length + n > max) throw new InvalidDataException();
                        buffer.Write(block, 0, n);
                    }
                    return new UTF8Encoding(false,true).GetString(buffer.GetBuffer(), 0, (int)buffer.Length);
                }
            }
        }
        internal static Task Revoke(Uri origin, string token) {
            return Task.Run(() => {
                try {
                    var request = Request(origin, "disconnect");
                    request.Timeout = request.ReadWriteTimeout = 3000;
                    var payload = Encoding.ASCII.GetBytes(Payload(token, null));
                    request.ContentLength = payload.Length;
                    using (var output = request.GetRequestStream()) output.Write(payload, 0, payload.Length);
                    using (request.GetResponse()) {}
                }
                catch (WebException e) { if (e.Response != null) e.Response.Dispose(); }
                catch (Exception) { /* Local disconnect is final even if the host is offline. */ }
            });
        }
    }

    // All state changes happen on the UI thread. Only the HTTPS round trip runs on a worker.
    internal sealed class FollowSession {
        private readonly Uri origin;
        private readonly Stopwatch age = Stopwatch.StartNew();
        private string token;
        private HttpWebRequest active;
        private bool stale;
        internal Show Current { get; private set; }
        internal Show Pending { get; private set; }
        internal bool Offline { get; private set; }
        internal bool Expired { get { return age.Elapsed >= TimeSpan.FromHours(4); } }
        internal bool Following { get { return token != null; } }
        internal bool CanStart { get { return !stale && Pending == null && (!Following || !Expired); } }
        internal string Snapshot { get { return stale ? new string('0', 64) : (Pending ?? Current).Snapshot; } }
        internal string Message {
            get {
                if (!Following) return stale ? Ui.T("انتهت المتابعة · استلم نسخة جديدة من مدار.") : Ui.T("المتابعة متوقفة · نسخة محلية فقط");
                if (stale) return Offline ? Ui.T("انقطع الاتصال · التشغيل معلّق حتى التحقق من النشرة.") : Ui.T("لا توجد نسخة معتمدة متاحة · بانتظار التحديث.");
                if (Offline) return Ui.T("انقطع الاتصال · ستُعاد المحاولة تلقائيًا.");
                if (Pending != null) return Ui.T("تحديث جاهز · عدد الأخبار ") + Pending.Stories.Count + " · " + Pending.Title;
                return Ui.T("متابعة كل ١٠ ثوانٍ · \u200E") + origin.Authority;
            }
        }
        internal FollowSession(Uri server, string key, Show show) {
            if (!Transfer.Hex(key) || show.BulletinId == null) throw new InvalidDataException();
            origin = server;
            token = key;
            Current = show;
        }
        internal void Observe(int status, Show update) {
            if (!Following) return;
            Offline = false;
            if (Expired || status == 403 || status == 410 || status == 404) {
                token = null;
                Pending = null;
                stale = true;
            } else if (status == 409 || (status == 200 && (update == null || update.BulletinId != Current.BulletinId))) {
                stale = true;
                Pending = null;
            } else if (status == 200) {
                stale = false;
                Pending = update.Snapshot == Current.Snapshot ? null : update;
            } else if (status != 204) Offline = true;
        }
        internal bool Apply() {
            if (Pending == null || Offline || Expired) return false;
            Current = Pending;
            Pending = null;
            return true;
        }
        internal async Task Poll() {
            if (!Following) return;
            if (Expired) { Observe(410, null); return; }
            if (active != null) return;
            try {
                string key = token, snapshot = Snapshot;
                var request = active = Transfer.Request(origin, "follow");
                var reply = await Task.Run(() => Transfer.Fetch(request, key, snapshot));
                Observe(reply.Show == null ? 204 : 200, reply.Show);
            }
            catch (WebException e) {
                using (var response = e.Response as HttpWebResponse) {
                    Observe(response == null ? 0 : (int)response.StatusCode, null);
                }
            }
            catch (Exception) { Observe(409, null); }
            finally { active = null; }
        }
        internal Task Disconnect() {
            string key = token;
            token = null;
            Offline = false;
            if (active != null) active.Abort();
            if (Pending != null || Expired) stale = true;
            Pending = null;
            return key == null ? Task.FromResult(false) : Transfer.Revoke(origin, key);
        }
    }
}
