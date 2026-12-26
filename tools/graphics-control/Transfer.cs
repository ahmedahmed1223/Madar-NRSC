using System;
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
        private readonly TextBox code = new TextBox {
            UseSystemPasswordChar = true, MaxLength = 2048, RightToLeft = RightToLeft.No,
            AccessibleName = "رمز التسليم من النشرة", Dock = DockStyle.Fill
        };
        private readonly Label hint = new Label { Dock = DockStyle.Fill };
        private readonly Button submit = new Button { Text = "استلام", Enabled = false, Dock = DockStyle.Fill };
        private HttpWebRequest active;
        internal TransferDialog() {
            Text = "استلام بروفة من مدار";
            StartPosition = FormStartPosition.CenterParent;
            MinimizeBox = MaximizeBox = false;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            Font = new Font("Segoe UI", 11);
            RightToLeft = RightToLeft.Yes;
            RightToLeftLayout = true;
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(548, 244);
            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 4, Padding = new Padding(16) };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            foreach (int height in new[] { 46, 40, 74, 50 }) layout.RowStyles.Add(new RowStyle(SizeType.Absolute, height));
            var help = new Label { Text = "الصق رمز التسليم من النشرة. تأكد من عنوان مؤسستك قبل الاستلام.", Dock = DockStyle.Fill };
            var cancel = new Button { Text = "إلغاء", DialogResult = DialogResult.Cancel, Dock = DockStyle.Fill };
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
                submit.Enabled = TryCode(code.Text.Trim(), out origin, out token);
                hint.Text = submit.Enabled ? "الخادم المعتمد لديك؟\n\u200E" + origin.Authority :
                    (code.TextLength > 0 ? "انسخ الرمز كاملًا من مدار." : "الرمز صالح لمرة واحدة خلال ٩٠ ثانية.");
            };
            submit.Click += Receive;
            FormClosed += delegate { if (active != null) active.Abort(); };
        }
        internal static bool TryCode(string input, out Uri origin, out string token) {
            origin = null;
            token = null;
            var match = Regex.Match(input, @"\A(https://[A-Za-z0-9.-]{1,253}(?::[0-9]{1,5})?)/#madar-graphics=([0-9a-f]{64})\z");
            if (!match.Success || !Uri.TryCreate(match.Groups[1].Value, UriKind.Absolute, out origin)
                || origin.Port == 0 || origin.HostNameType != UriHostNameType.Dns || origin.IsLoopback
                || !String.Equals(origin.GetLeftPart(UriPartial.Authority), match.Groups[1].Value, StringComparison.OrdinalIgnoreCase))
                return false;
            token = match.Groups[2].Value;
            return true;
        }
        private async void Receive(object sender, EventArgs args) {
            Uri origin;
            string token;
            if (!TryCode(code.Text.Trim(), out origin, out token)) return;
            code.Clear();
            code.Enabled = false;
            hint.Text = "جارٍ استلام النشرة والتحقق من القوالب…";
            try {
                ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
                active = (HttpWebRequest)WebRequest.Create(new Uri(origin, "/api/v1/graphics-control/redeem"));
                var request = active;
                Result = await Task.Run(() => Fetch(request, token));
                if (!IsDisposed) DialogResult = DialogResult.OK;
            }
            catch (Exception e) {
                if (IsDisposed) return;
                var error = e as WebException;
                using (var response = error == null ? null : error.Response as HttpWebResponse) {
                    int status = response == null ? 0 : (int)response.StatusCode;
                    hint.Text = status == 410 ? "انتهى الرمز أو استُخدم. انسخ رمزًا جديدًا من النشرة." :
                        status == 409 ? "تغيّرت النشرة. حدّثها في مدار وانسخ رمزًا جديدًا." :
                        status == 403 ? "راجع صلاحيات النشرة وعنوان مدار المعتمد." :
                        "تعذّر استلام البروفة. افحص الاتصال واطلب رمزًا جديدًا أو افتح ملف البروفة.";
                }
                code.Enabled = true;
                code.Focus();
            }
            finally { active = null; }
        }
        private static MadarGraphics.Show Fetch(HttpWebRequest request, string token) {
            request.Method = "POST";
            request.ContentType = "application/json";
            request.Headers.Add("X-NRCS-Client", "web");
            request.AllowAutoRedirect = false;
            request.Timeout = request.ReadWriteTimeout = 15000;
            var payload = Encoding.ASCII.GetBytes("{\"token\":\"" + token + "\"}");
            request.ContentLength = payload.Length;
            using (var output = request.GetRequestStream()) output.Write(payload, 0, payload.Length);
            using (var response = (HttpWebResponse)request.GetResponse()) {
                const int max = 16*1024*1024;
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
                    return MadarGraphics.Show.Parse(new UTF8Encoding(false,true).GetString(buffer.GetBuffer(), 0, (int)buffer.Length));
                }
            }
        }
    }
}
