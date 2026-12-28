using System;
using System.Drawing;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace MadarPrompter
{
    internal sealed class MadarPicker : Form
    {
        private readonly MadarClient client;
        private readonly Controller controller;
        private readonly long generation;
        private readonly Panel login, catalog;
        private readonly TextBox email, password, code;
        private readonly DateTimePicker date;
        private readonly ComboBox kind;
        private readonly ListBox list;
        private readonly Label message;
        private readonly Button signIn, refresh, load;
        private bool busy, cancel;
        private string Kind { get { return kind.SelectedIndex == 1 ? "episode" : "bulletin"; } }

        internal MadarPicker(MadarClient api, Controller state, long target)
        {
            client = api;
            controller = state;
            generation = target;
            Text = "فتح من مدار";
            Font = new Font("Segoe UI", 11);
            RightToLeft = RightToLeft.Yes;
            StartPosition = FormStartPosition.CenterParent;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = MinimizeBox = ShowInTaskbar = false;
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96, 96);
            ClientSize = new Size(476, 423);
            BackColor = Color.FromArgb(11, 19, 30);
            ForeColor = Color.White;
            var heading = Add(this, new Label { Text = MadarClient.Origin, RightToLeft = RightToLeft.No,
                TextAlign = ContentAlignment.MiddleCenter, ForeColor = Color.FromArgb(84, 221, 213) }, 20, 8, 436, 31);
            heading.Font = new Font(Font.FontFamily, 12, FontStyle.Bold);
            login = Add(this, new Panel(), 20, 44, 436, 312);
            email = Input("البريد الإلكتروني", 4, false);
            password = Input("كلمة المرور", 77, true);
            code = Input("رمز التحقق عند تفعيل التحقق بخطوتين", 150, true);
            signIn = Action(login, "تسجيل الدخول", 0, 234, 436, true);
            signIn.Click += async delegate { await Login(); };

            catalog = Add(this, new Panel(), 20, 44, 436, 312);
            date = Add(catalog, new DateTimePicker { Format = DateTimePickerFormat.Custom,
                CustomFormat = "yyyy-MM-dd", RightToLeft = RightToLeft.No }, 268, 5, 168, 34);
            kind = Add(catalog, new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList }, 126, 5, 132, 34);
            kind.Items.AddRange(new object[] { "نشرة", "حلقة" });
            kind.SelectedIndex = 0;
            refresh = Action(catalog, "عرض القائمة", 0, 0, 116, false);
            list = Add(catalog, new ListBox { BackColor = Color.FromArgb(22, 34, 48), ForeColor = ForeColor,
                IntegralHeight = false, BorderStyle = BorderStyle.FixedSingle, ItemHeight = 28,
                HorizontalScrollbar = true }, 0, 54, 436, 196);
            load = Action(catalog, "فتح النص في الملقّن", 160, 264, 276, true);
            load.Enabled = false;
            var logout = Action(catalog, "تسجيل الخروج", 0, 264, 150, false);
            date.ValueChanged += delegate { ResetList(); };
            kind.SelectedIndexChanged += delegate { ResetList(); };
            list.SelectedIndexChanged += delegate { load.Enabled = list.SelectedItem != null; };
            refresh.Click += async delegate { await Run(FetchList); };
            load.Click += async delegate { await Run(LoadSelection); };
            logout.Click += async delegate {
                await Run(async delegate { await Task.Run((Action)client.Logout); message.Text = "انتهت جلسة البرنامج."; });
            };
            message = Add(this, new Label { TextAlign = ContentAlignment.MiddleLeft, UseMnemonic = false,
                ForeColor = Color.FromArgb(255, 209, 81) }, 20, 360, 436, 53);
            SetPage();
            Shown += async delegate { if (client.SignedIn) await Run(FetchList); };
        }

        private static T Add<T>(Control parent, T child, int x, int y, int width, int height) where T : Control
        {
            child.Bounds = new Rectangle(x, y, width, height);
            parent.Controls.Add(child);
            return child;
        }
        private TextBox Input(string label, int y, bool secret)
        {
            Add(login, new Label { Text = label }, 0, y, 436, 27);
            return Add(login, new TextBox { RightToLeft = RightToLeft.No, UseSystemPasswordChar = secret,
                AccessibleName = label, BackColor = Color.FromArgb(22, 34, 48), ForeColor = Color.White,
                BorderStyle = BorderStyle.FixedSingle, AutoCompleteMode = AutoCompleteMode.None }, 0, y + 29, 436, 33);
        }
        private Button Action(Control parent, string text, int x, int y, int width, bool primary)
        {
            var button = Add(parent, new Button { Text = text, FlatStyle = FlatStyle.Flat, Cursor = Cursors.Hand,
                BackColor = primary ? Color.FromArgb(84, 221, 213) : Color.FromArgb(22, 34, 48),
                ForeColor = primary ? BackColor : Color.White }, x, y, width, 42);
            button.FlatAppearance.BorderSize = 0;
            return button;
        }
        private void SetPage()
        {
            login.Visible = !client.SignedIn;
            catalog.Visible = client.SignedIn;
            if (!client.SignedIn) { list.Items.Clear(); load.Enabled = false; }
            AcceptButton = client.SignedIn ? refresh : signIn;
        }
        private void ResetList()
        {
            list.Items.Clear();
            load.Enabled = false;
            message.Text = "اضغط «عرض القائمة» للتاريخ والنوع المحدّدين.";
        }
        private async Task Login()
        {
            string name = email.Text.Trim(), secret = password.Text, otp = code.Text;
            if (name.Length == 0 || secret.Length == 0)
            {
                message.Text = "أدخل بريدك الإلكتروني وكلمة المرور.";
                return;
            }
            code.Clear();
            await Run(async delegate {
                await Task.Run(() => client.Login(name, secret, otp));
                email.Clear(); password.Clear();
                if (cancel) return;
                SetPage();
                await FetchList();
            });
        }
        private async Task FetchList()
        {
            var day = date.Value.Date;
            var type = Kind;
            list.Items.Clear();
            load.Enabled = false;
            var rows = await Task.Run(() => client.Catalog(day, type));
            list.Items.AddRange(rows);
            list.SelectedIndex = -1;
            message.Text = rows.Length == 0 ? "لا توجد مواد متاحة لهذا التاريخ والنوع." : "حدّد المادة ثم اضغط «فتح النص في الملقّن».";
        }
        private async Task LoadSelection()
        {
            var item = list.SelectedItem as CatalogEntry;
            if (item == null) return;
            var day = date.Value.Date;
            var type = Kind;
            var script = await Task.Run(() => client.Script(day, type, item.Id));
            if (cancel) return;
            Deliver(script, delegate {
                return MessageBox.Show(this, "هل تريد إيقاف القراءة واستبدال النص الحالي بالمادة المحدّدة؟",
                    Text, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2,
                    MessageBoxOptions.RightAlign | MessageBoxOptions.RtlReading) == DialogResult.Yes;
            });
        }

        internal void Deliver(object script, Func<bool> confirm)
        {
            var state = controller.Read();
            if (state.Connected && state.Generation == generation &&
                (state.Title.Length != 0 || state.Playing) && !confirm())
            {
                message.Text = "بقي النص الحالي في الملقّن.";
                return;
            }
            if (controller.EnqueueScript(script, generation)) cancel = true;
            else message.Text = "تغيّرت صفحة التحكم أو انقطع الاتصال. أغلق النافذة وأعد فتحها من الصفحة المتصلة.";
        }
        private async Task Run(Func<Task> work)
        {
            if (busy) return;
            busy = true;
            login.Enabled = catalog.Enabled = false;
            message.Text = "جارٍ الاتصال بمدار…";
            bool retryCode = false;
            try { await work(); }
            catch (MadarError error)
            {
                retryCode = error.Code == "TOTP_REQUIRED" || error.Code == "TOTP_INVALID";
                message.Text = error.Message;
            }
            catch (Exception)
            {
                message.Text = "تعذّر الاتصال الآمن بمدار. تحقّق من الشبكة وأعد المحاولة.";
            }
            finally
            {
                busy = false;
                login.Enabled = catalog.Enabled = true;
                if (!retryCode) password.Clear();
                SetPage();
                if (retryCode) code.Focus();
                if (cancel) Close();
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (busy && e.CloseReason == CloseReason.UserClosing)
            {
                cancel = e.Cancel = true;
                message.Text = "جارٍ إغلاق النافذة…";
            }
            else { email.Clear(); password.Clear(); code.Clear(); }
            base.OnFormClosing(e);
        }
    }
}
