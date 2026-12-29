using System;
using System.Drawing;
using System.Globalization;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace MadarPrompter
{
    internal sealed class MadarPicker : Form
    {
        private readonly MadarClient client;
        private readonly Controller controller;
        private readonly long generation;
        private readonly Panel login, catalog, settings;
        private readonly TextBox email, password, code, serverAddress, destination, search;
        private readonly DateTimePicker date;
        private readonly ComboBox kind, serverMode, schedule;
        private readonly ListBox list;
        private readonly Label message, heading, serverHint, summary;
        private readonly Button signIn, studio, refresh, load, logout, changeServer, applyServer, forgetServer, cancelServer;
        private readonly Button today, clearFilters, closePicker;
        private CatalogEntry[] rows;
        private bool busy, cancel, editingServer;
        private string Kind { get { return kind.SelectedIndex == 1 ? "episode" : "bulletin"; } }

        private readonly bool english;
        private string T(string label) { return UiText.Get(english, label); }

        internal MadarPicker(MadarClient api, Controller state, long target, bool english = false)
        {
            this.english = english;
            client = api;
            controller = state;
            generation = target;
            Text = T("فتح من مدار");
            Font = new Font("Segoe UI", 11);
            RightToLeft = english ? RightToLeft.No : RightToLeft.Yes;
            StartPosition = FormStartPosition.CenterParent;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = MinimizeBox = ShowInTaskbar = false;
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96, 96);
            ClientSize = new Size(476, 500);
            BackColor = Color.FromArgb(11, 19, 30);
            ForeColor = Color.White;
            heading = Add(this, new Label { ForeColor = Color.FromArgb(84, 221, 213) }, 20, 8, 436, 27);
            destination = Add(this, new TextBox { AccessibleName = T("خادم مدار الحالي"), ReadOnly = true,
                TabStop = false, BorderStyle = BorderStyle.None, RightToLeft = RightToLeft.No,
                BackColor = BackColor, ForeColor = Color.White }, 158, 42, 298, 32);
            changeServer = Action(this, T("تغيير الخادم"), 20, 34, 126, false);
            changeServer.Click += delegate { EditServer(); };
            settings = Add(this, new Panel(), 20, 103, 436, 312);
            Add(settings, new Label { Text = T("نوع الاتصال") }, 0, 4, 436, 26);
            serverMode = Add(settings, new ComboBox { AccessibleName = T("نوع الاتصال"),
                DropDownStyle = ComboBoxStyle.DropDownList }, 0, 31, 436, 33);
            serverMode.Items.AddRange(new object[] { T("خادم مدار عبر HTTPS"), T("هذا الجهاز فقط عبر HTTP") });
            Add(settings, new Label { Text = T("عنوان خادم مدار") }, 0, 75, 436, 26);
            serverAddress = Add(settings, new TextBox { AccessibleName = T("عنوان خادم مدار"), RightToLeft = RightToLeft.No,
                BackColor = Color.FromArgb(22, 34, 48), ForeColor = Color.White, BorderStyle = BorderStyle.FixedSingle,
                AutoCompleteMode = AutoCompleteMode.None }, 0, 102, 436, 33);
            serverHint = Add(settings, new Label { ForeColor = Color.FromArgb(190, 207, 224) }, 0, 146, 436, 74);
            serverMode.SelectedIndexChanged += delegate {
                bool local = serverMode.SelectedIndex == 1;
                serverAddress.Text = local ? "http://127.0.0.1:" : "https://";
                serverAddress.Select(serverAddress.TextLength, 0);
                serverHint.Text = local ? T("أضف منفذ خادم مدار على هذا الجهاز. رابط صفحة الملقّن مخصّص للتحكم في القراءة.") :
                    T("استخدم العنوان الذي زوّدتك به المحطة. اكتب اسم الخادم والمنفذ فقط دون مسار أو رمز دخول.");
            };
            applyServer = Action(settings, T("اعتماد العنوان"), 282, 232, 154, true);
            cancelServer = Action(settings, T("إلغاء"), 162, 232, 110, false);
            forgetServer = Action(settings, T("مسح المحفوظ"), 0, 232, 152, false);
            applyServer.Click += delegate { ApplyServer(); };
            cancelServer.Click += delegate { ReturnToLogin(T("لم يتغيّر خادم مدار.")); };
            forgetServer.Click += delegate {
                if (!editingServer || busy) return;
                if (client.ForgetServer()) ReturnToLogin(T("مُسح العنوان المحفوظ وعاد الخادم الافتراضي."));
                else message.Text = T("تعذّر مسح العنوان المحفوظ. راجع صلاحيات مجلد الإعدادات.");
            };
            login = Add(this, new Panel(), 20, 86, 436, 344);
            email = Input(T("البريد الإلكتروني"), 0, false);
            password = Input(T("كلمة المرور"), 68, true);
            code = Input(T("رمز التحقق عند تفعيل التحقق بخطوتين"), 136, true);
            signIn = Action(login, T("دخول الموظف"), 227, 209, 209, true);
            studio = Action(login, T("حساب جهاز الاستوديو"), 0, 209, 217, false);
            Add(login, new Label { ForeColor = Color.FromArgb(190, 207, 224), Text =
                T("للدخول بحساب الجهاز، اربطه مرة واحدة من MadarGraphics.exe بحساب ويندوز نفسه، ثم اطلب موافقة المدير.") },
                0, 261, 436, 81);
            signIn.Click += async delegate { await Login(false); };
            studio.Click += async delegate { await Login(true); };

            catalog = Add(this, new Panel(), 20, 86, 436, 344);
            date = Add(catalog, new DateTimePicker { AccessibleName = T("تاريخ العرض"), Format = DateTimePickerFormat.Custom,
                CustomFormat = "yyyy-MM-dd", RightToLeft = RightToLeft.No }, 286, 6, 150, 34);
            today = Action(catalog, T("اليوم"), 208, 0, 70, false);
            kind = Add(catalog, new ComboBox { AccessibleName = T("نوع العرض"), DropDownStyle = ComboBoxStyle.DropDownList }, 102, 6, 98, 34);
            kind.Items.AddRange(new object[] { T("نشرة"), T("حلقة") });
            kind.SelectedIndex = 0;
            refresh = Action(catalog, T("تحديث"), 0, 0, 94, false);
            Add(catalog, new Label { Text = T("بحث") }, 389, 58, 47, 28);
            search = Add(catalog, new TextBox { AccessibleName = T("بحث بالعنوان أو الموعد"), MaxLength = 300,
                BackColor = Color.FromArgb(22, 34, 48), ForeColor = Color.White, BorderStyle = BorderStyle.FixedSingle }, 191, 56, 194, 33);
            schedule = Add(catalog, new ComboBox { AccessibleName = T("تصفية حسب الموعد"),
                DropDownStyle = ComboBoxStyle.DropDownList }, 68, 56, 115, 33);
            schedule.Items.AddRange(new object[] { T("كل المواعيد"), T("بموعد"), T("دون موعد") });
            schedule.SelectedIndex = 0;
            clearFilters = Action(catalog, T("مسح"), 0, 50, 60, false);
            clearFilters.AccessibleName = T("مسح البحث وتصفية الموعد");
            summary = Add(catalog, new Label { ForeColor = heading.ForeColor, UseMnemonic = false }, 0, 99, 436, 26);
            list = Add(catalog, new ListBox { AccessibleName = T("المواد المتاحة للقراءة"), FormattingEnabled = true,
                BackColor = Color.FromArgb(22, 34, 48), ForeColor = ForeColor,
                IntegralHeight = false, BorderStyle = BorderStyle.FixedSingle, ItemHeight = 28,
                HorizontalScrollbar = true }, 0, 127, 436, 162);
            list.Format += delegate(object sender, ListControlConvertEventArgs e) { e.Value = EntryName((CatalogEntry)e.ListItem); };
            load = Action(catalog, T("فتح النص في الملقّن"), 218, 300, 218, true);
            load.Enabled = false;
            closePicker = Action(catalog, T("إلغاء"), 140, 300, 70, false);
            logout = Action(catalog, T("تسجيل الخروج"), 0, 300, 132, false);
            today.Click += async delegate { date.Value = DateTime.Today; await Run(FetchList); };
            closePicker.Click += delegate { Close(); };
            date.ValueChanged += delegate { ResetList(); };
            kind.SelectedIndexChanged += delegate { ResetList(); };
            search.TextChanged += delegate { FilterList(); };
            schedule.SelectedIndexChanged += delegate { FilterList(); };
            clearFilters.Click += delegate { search.Clear(); schedule.SelectedIndex = 0; search.Focus(); };
            list.SelectedIndexChanged += delegate {
                var selected = list.SelectedItem as CatalogEntry;
                load.Enabled = selected != null;
                if (selected != null) message.Text = EntryName(selected);
            };
            refresh.Click += async delegate { await Run(FetchList); };
            load.Click += async delegate { await Run(LoadSelection); };
            logout.Click += async delegate {
                controller.UnlinkBulletin();
                await Run(async delegate { await Task.Run((Action)client.Logout); message.Text = T("انتهت جلسة البرنامج."); });
            };
            message = Add(this, new Label { TextAlign = ContentAlignment.MiddleLeft, UseMnemonic = false,
                ForeColor = Color.FromArgb(255, 209, 81) }, 20, 435, 436, 57);
            SetPage();
            Shown += async delegate { if (client.SignedIn) await Run(FetchList); };
        }

        private T Add<T>(Control parent, T child, int x, int y, int width, int height) where T : Control
        {
            child.Bounds = new Rectangle(english ? parent.ClientSize.Width - x - width : x, y, width, height);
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
            bool local = client.Origin.StartsWith("http://", StringComparison.Ordinal);
            heading.Text = (client.UsingDevice ? T("حساب جهاز الاستوديو") : local ? T("خادم محلي على هذا الجهاز") : T("خادم مدار عبر HTTPS")) +
                (client.SignedIn ? T(" · سجّل الخروج لتغييره") : "");
            destination.Text = client.Origin;
            destination.Select(0, 0);
            changeServer.Enabled = !client.SignedIn && !busy && !editingServer;
            settings.Visible = editingServer;
            login.Visible = login.Enabled = !editingServer && !client.SignedIn;
            catalog.Visible = client.SignedIn;
            if (!client.SignedIn) ClearCatalog(true);
            AcceptButton = editingServer ? applyServer : client.SignedIn ? null : signIn;
            CancelButton = client.SignedIn ? closePicker : null;
        }
        private void ClearCredentials()
        {
            foreach (var input in new[] { email, password, code })
            {
                input.Clear();
                input.ClearUndo();
            }
        }
        private void EditServer()
        {
            if (busy || client.SignedIn || editingServer) return;
            ClearCredentials();
            editingServer = true;
            serverMode.SelectedIndex = client.Origin.StartsWith("http://", StringComparison.Ordinal) ? 1 : 0;
            serverAddress.Text = client.Origin;
            message.Text = T("يُحفظ عنوان الخادم فقط عند نجاح تسجيل الدخول.");
            SetPage();
            serverAddress.Focus();
            serverAddress.SelectAll();
        }
        private void ApplyServer()
        {
            if (!editingServer || busy) return;
            string origin;
            bool local = serverMode.SelectedIndex == 1;
            if (!MadarServer.TryOrigin(serverAddress.Text.Trim(), out origin) ||
                local != origin.StartsWith("http://", StringComparison.Ordinal) || !client.SelectServer(origin))
            {
                message.Text = local ? T("استخدم عنوانًا محليًا مثل http://127.0.0.1:3010 دون مسار.") :
                    T("استخدم عنوانًا مثل https://madar.example.org دون مسار أو بيانات دخول.");
                return;
            }
            ReturnToLogin(T("تحقّق من عنوان الخادم أعلاه قبل إدخال بيانات حسابك."));
        }
        private void ReturnToLogin(string status)
        {
            ClearCredentials();
            editingServer = false;
            serverAddress.Clear();
            serverAddress.ClearUndo();
            message.Text = status;
            SetPage();
            email.Focus();
        }
        private void ResetList()
        {
            ClearCatalog(true);
            message.Text = T("اضغط «تحديث» لعرض المواد المتاحة لهذا التاريخ والنوع.");
        }
        private void ClearCatalog(bool resetFilters)
        {
            rows = null;
            list.Items.Clear();
            summary.Text = "";
            search.Enabled = schedule.Enabled = clearFilters.Enabled = load.Enabled = false;
            if (resetFilters)
            {
                search.Clear();
                search.ClearUndo();
                schedule.SelectedIndex = 0;
            }
        }
        private string EntryName(CatalogEntry item)
        {
            string time = String.IsNullOrWhiteSpace(item.Time) ? T("دون موعد") : "\u200e" + item.Time + "\u200e";
            return time + "   ·   " + item.Title.Replace('\r', ' ').Replace('\n', ' ');
        }
        private static string SearchKey(string value)
        {
            var key = new StringBuilder(value.Length);
            foreach (char ch in value)
            {
                if (ch == 'ـ' || Char.GetUnicodeCategory(ch) == UnicodeCategory.NonSpacingMark) continue;
                if (ch >= '٠' && ch <= '٩') key.Append((char)('0' + ch - '٠'));
                else if (ch >= '۰' && ch <= '۹') key.Append((char)('0' + ch - '۰'));
                else if ("أإآٱ".IndexOf(ch) >= 0) key.Append('ا');
                else key.Append(ch);
            }
            return key.ToString();
        }
        private string CatalogName()
        {
            string day = date.Value.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            return (Kind == "bulletin" ? T("نشرات ") : T("حلقات ")) + "\u200e" + day + "\u200e";
        }
        private void FilterList()
        {
            if (rows == null) return;
            string query = SearchKey(search.Text.Trim());
            int filter = schedule.SelectedIndex;
            search.Enabled = schedule.Enabled = rows.Length != 0;
            clearFilters.Enabled = filter != 0 || search.Text.Length > 0;
            list.BeginUpdate();
            try
            {
                list.Items.Clear();
                foreach (var item in rows)
                {
                    bool timed = !String.IsNullOrWhiteSpace(item.Time);
                    if (filter == 1 && !timed || filter == 2 && timed) continue;
                    if (query.Length > 0 && SearchKey(item.Title + " " + item.Time).IndexOf(query, StringComparison.OrdinalIgnoreCase) < 0) continue;
                    list.Items.Add(item);
                }
                list.SelectedIndex = -1;
                load.Enabled = false;
            }
            finally { list.EndUpdate(); }
            summary.Text = CatalogName() + "   ·   " + list.Items.Count + T(" من ") + rows.Length;
            message.Text = rows.Length == 0 ? T("لا توجد مواد متاحة للقراءة. اختر تاريخًا أو نوعًا آخر.") :
                list.Items.Count == 0 ? T("لا توجد مواد تطابق البحث. اضغط «مسح» لعرض كل المواد.") :
                T("ابحث بالعنوان أو الموعد، ثم حدّد المادة لفتح نصّها.");
        }
        private async Task Login(bool device)
        {
            if (busy || editingServer || client.SignedIn) return;
            string endpoint = destination.Text;
            if (endpoint != client.Origin)
            {
                ReturnToLogin(T("تغيّر الخادم. راجع العنوان وأدخل بياناتك مجددًا."));
                return;
            }
            if (device)
            {
                ClearCredentials();
                await Run(() => FetchList(endpoint));
                return;
            }
            string name = email.Text.Trim(), secret = password.Text, otp = code.Text;
            if (name.Length == 0 || secret.Length == 0)
            {
                message.Text = T("أدخل بريدك الإلكتروني وكلمة المرور.");
                return;
            }
            code.Clear();
            code.ClearUndo();
            await Run(async delegate {
                await Task.Run(() => client.Login(name, secret, otp, endpoint));
                ClearCredentials();
                if (cancel) return;
                SetPage();
                await FetchList();
            });
        }
        private Task FetchList() { return FetchList(null); }
        private async Task FetchList(string studioOrigin)
        {
            var day = date.Value.Date;
            var type = Kind;
            ClearCatalog(false);
            var result = await Task.Run(() => studioOrigin == null ? client.Catalog(day, type) :
                client.OpenStudio(studioOrigin, day, type));
            if (cancel || day != date.Value.Date || type != Kind) return;
            rows = result;
            FilterList();
            if (client.RememberFailed) message.Text = T("تم الاتصال. تعذّر حفظ العنوان للجلسة القادمة.");
        }
        private async Task LoadSelection()
        {
            var item = list.SelectedItem as CatalogEntry;
            if (item == null) return;
            var day = date.Value.Date;
            var type = Kind;
            var script = await Task.Run(() => client.Script(day, type, item.Id));
            if (cancel || day != date.Value.Date || type != Kind || list.SelectedItem != item) return;
            Deliver(script, delegate {
                return MessageBox.Show(this, CatalogName() + "\n" + EntryName(item) +
                    T("\n\nهل تريد إيقاف القراءة واستبدال النص الحالي بهذه المادة؟"),
                    Text, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2,
                    english ? 0 : MessageBoxOptions.RightAlign | MessageBoxOptions.RtlReading) == DialogResult.Yes;
            }, day, type, item.Id);
        }

        internal void Deliver(object script, Func<bool> confirm)
        {
            Deliver(script, confirm, default(DateTime), null, null);
        }

        internal void Deliver(object script, Func<bool> confirm, DateTime day, string type, string id)
        {
            var state = controller.Read();
            if (state.Connected && state.Generation == generation &&
                (state.Title.Length != 0 || state.Playing) && !confirm())
            {
                message.Text = T("بقي النص الحالي في الملقّن.");
                return;
            }
            bool delivered = id == null ? controller.EnqueueScript(script, generation)
                : controller.EnqueueMadarScript(script, generation, day, type, id);
            if (delivered) cancel = true;
            else message.Text = T("تغيّرت صفحة التحكم أو انقطع الاتصال. أغلق النافذة وأعد فتحها من الصفحة المتصلة.");
        }
        private async Task Run(Func<Task> work)
        {
            if (busy) return;
            busy = true;
            changeServer.Enabled = login.Enabled = catalog.Enabled = false;
            message.Text = T("جارٍ الاتصال بمدار…");
            bool retryCode = false;
            try { await work(); }
            catch (MadarError error)
            {
                if (!client.SignedIn) controller.UnlinkBulletin();
                if (error.Code == "DEVICE_CHANGED") ClearCatalog(false);
                retryCode = error.Code == "TOTP_REQUIRED" || error.Code == "TOTP_INVALID";
                message.Text = T(error.Message);
            }
            catch (Exception)
            {
                message.Text = T("تعذّر الاتصال الآمن بمدار. تحقّق من الشبكة وأعد المحاولة.");
            }
            finally
            {
                busy = false;
                login.Enabled = catalog.Enabled = true;
                if (!retryCode) { password.Clear(); password.ClearUndo(); }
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
                message.Text = T("جارٍ إغلاق النافذة…");
            }
            else ClearCredentials();
            base.OnFormClosing(e);
            if (!e.Cancel) client.DiscardSelection();
        }
    }
}
