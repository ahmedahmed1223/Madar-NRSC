namespace MadarPrompter
{
    // Only built-in interface strings belong here. Never translate a script or a catalog title.
    internal static class UiText
    {
        internal static string Get(bool english, string label)
        {
            if (!english) return label;
            switch (label)
            {
                case "ملقّن مدار": return "Madar Prompter";
                case "السابق": return "Prev";
                case "البداية": return "Reset";
                case "تشغيل": return "Play";
                case "التالي": return "Next";
                case "إبطاء": return "Slower";
                case "تسريع": return "Faster";
                case "حجب الشاشة": return "Blank";
                case "قراءة آلية": return "Auto";
                case "تكبير الخط": return "Larger";
                case "تصغير الخط": return "Smaller";
                case "فتح من مدار": return "Open from Madar";
                case "فتح صفحة التحكم": return "Open controller";
                case "تحديث الأخبار التالية": return "Refresh upcoming stories";
                case "تصغير للدرج": return "Minimize to tray";
                case "إنهاء": return "Exit";
                case "إظهار ملقّن مدار": return "Show Madar Prompter";
                case "جارٍ جلب الأخبار التالية…": return "Loading upcoming stories…";
                case "بانتظار صفحة التحكم": return "Waiting for controller";
                case "قيد القراءة": return "Reading";
                case "متوقف": return "Paused";
                case " · الشاشة محجوبة": return " · Blank";
                case " · متصل": return " · Connected";
                case "افتح صفحة التحكم للاتصال": return "Open the controller to connect";
                case "بانتظار نص المذيع": return "Waiting for a script";
                case "راجع الملف في الكنترول": return "Review in controller";
                case "تعذّر فتح الملف": return "Cannot open file";
                case "سطر بسطر": return "By line";
                case " كلمة/د": return " wpm";
                case "قراءة يدوية": return "Manual";
                case "تبديل إلى القراءة الآلية": return "Switch to automatic scrolling";
                case "تبديل إلى القراءة اليدوية": return "Switch to manual scrolling";
                case "أعلى": return "Up";
                case "أسفل": return "Down";
                case "سطر تالٍ": return "Next line";
                case "إيقاف": return "Pause";
                case "إظهار الشاشة": return "Show";
                case "تغيّر الاتصال. راجع النشرة": return "Connection changed. Check the bulletin";
                case "تعذّر التحديث · إعادة المحاولة": return "Refresh failed · Retry";
                case "انتهت الجلسة · افتح من مدار": return "Session expired · Open from Madar";
                case "هناك صفحة متصلة. فتح صفحة جديدة ينقل التحكم إليها، وستحتاج إلى فتح النص من جديد. هل تريد المتابعة؟": return "A controller is connected. Opening a new page transfers control and you will need to reload your script. Continue?";
                case "تعذّر فتح المتصفح الافتراضي": return "Cannot open browser";
                case "خادم مدار الحالي": return "Current Madar server";
                case "تغيير الخادم": return "Server";
                case "نوع الاتصال": return "Connection type";
                case "خادم مدار عبر HTTPS": return "Madar server over HTTPS";
                case "هذا الجهاز فقط عبر HTTP": return "This computer only over HTTP";
                case "عنوان خادم مدار": return "Madar server address";
                case "أضف منفذ خادم مدار على هذا الجهاز. رابط صفحة الملقّن مخصّص للتحكم في القراءة.": return "Add the Madar server port on this computer. The prompter page address is only for controlling the script.";
                case "استخدم العنوان الذي زوّدتك به المحطة. اكتب اسم الخادم والمنفذ فقط دون مسار أو رمز دخول.": return "Use the address from your station. Enter the host and port only, without a path or access token.";
                case "اعتماد العنوان": return "Use address";
                case "إلغاء": return "Cancel";
                case "مسح المحفوظ": return "Forget address";
                case "لم يتغيّر خادم مدار.": return "Madar server unchanged.";
                case "مُسح العنوان المحفوظ وعاد الخادم الافتراضي.": return "Saved address removed. The default server is active.";
                case "تعذّر مسح العنوان المحفوظ. راجع صلاحيات مجلد الإعدادات.": return "Could not remove the address. Check settings folder permissions.";
                case "البريد الإلكتروني": return "Email";
                case "كلمة المرور": return "Password";
                case "رمز التحقق عند تفعيل التحقق بخطوتين": return "Authenticator code if two-step verification is on";
                case "دخول الموظف": return "Staff sign-in";
                case "حساب جهاز الاستوديو": return "Studio device";
                case "للدخول بحساب الجهاز، اربطه مرة واحدة من MadarGraphics.exe بحساب ويندوز نفسه، ثم اطلب موافقة المدير.": return "Link this PC once in MadarGraphics.exe with the same Windows account, then request administrator approval.";
                case "تاريخ العرض": return "Air date";
                case "اليوم": return "Today";
                case "نوع العرض": return "Content type";
                case "نشرة": return "Bulletin";
                case "حلقة": return "Episode";
                case "تحديث": return "Refresh";
                case "بحث": return "Find";
                case "بحث بالعنوان أو الموعد": return "Search by title or time";
                case "تصفية حسب الموعد": return "Filter by air time";
                case "كل المواعيد": return "All times";
                case "بموعد": return "Timed";
                case "دون موعد": return "Untimed";
                case "مسح": return "Clear";
                case "مسح البحث وتصفية الموعد": return "Clear search and time filter";
                case "المواد المتاحة للقراءة": return "Available scripts";
                case "فتح النص في الملقّن": return "Open in prompter";
                case "تسجيل الخروج": return "Sign out";
                case "انتهت جلسة البرنامج.": return "Signed out of the app.";
                case "خادم محلي على هذا الجهاز": return "Local server on this computer";
                case " · سجّل الخروج لتغييره": return " · Sign out to change";
                case "يُحفظ عنوان الخادم فقط عند نجاح تسجيل الدخول.": return "Only the server address is saved after you sign in.";
                case "استخدم عنوانًا محليًا مثل http://127.0.0.1:3010 دون مسار.": return "Use a local address such as http://127.0.0.1:3010 without a path.";
                case "استخدم عنوانًا مثل https://madar.example.org دون مسار أو بيانات دخول.": return "Use https://madar.example.org without a path or credentials.";
                case "تحقّق من عنوان الخادم أعلاه قبل إدخال بيانات حسابك.": return "Check the server address above before signing in.";
                case "اضغط «تحديث» لعرض المواد المتاحة لهذا التاريخ والنوع.": return "Select Refresh to see items for this date and type.";
                case "نشرات ": return "Bulletins ";
                case "حلقات ": return "Episodes ";
                case " من ": return " of ";
                case "لا توجد مواد متاحة للقراءة. اختر تاريخًا أو نوعًا آخر.": return "No scripts available. Choose another date or type.";
                case "لا توجد مواد تطابق البحث. اضغط «مسح» لعرض كل المواد.": return "No matches. Select Clear to view all items.";
                case "ابحث بالعنوان أو الموعد، ثم حدّد المادة لفتح نصّها.": return "Search by title or time, then select an item to open its script.";
                case "تغيّر الخادم. راجع العنوان وأدخل بياناتك مجددًا.": return "Server changed. Check the address and sign in again.";
                case "أدخل بريدك الإلكتروني وكلمة المرور.": return "Enter your email and password.";
                case "تم الاتصال. تعذّر حفظ العنوان للجلسة القادمة.": return "Connected. Could not save the address for next time.";
                case "\n\nهل تريد إيقاف القراءة واستبدال النص الحالي بهذه المادة؟": return "\n\nStop scrolling and replace the current script with this item?";
                case "بقي النص الحالي في الملقّن.": return "The current script is unchanged.";
                case "تغيّرت صفحة التحكم أو انقطع الاتصال. أغلق النافذة وأعد فتحها من الصفحة المتصلة.": return "Controller changed or disconnected. Reopen from the connected controller.";
                case "جارٍ الاتصال بمدار…": return "Connecting to Madar…";
                case "تعذّر الاتصال الآمن بمدار. تحقّق من الشبكة وأعد المحاولة.": return "Could not connect securely to Madar. Check the network and retry.";
                case "جارٍ إغلاق النافذة…": return "Closing window…";
                case "النسخة غير صالحة أو تجاوزت الحجم المسموح.": return "Invalid or oversized copy.";
                case "أدخل رمز التحقق من تطبيق المصادقة.": return "Enter the code from your authenticator app.";
                case "الرمز غير صحيح أو مستخدم مسبقًا. أدخل رمزًا جديدًا.": return "Code invalid or already used. Enter a new code.";
                case "يتطلب الحساب إعداد التحقق بخطوتين. راجع مدير النظام.": return "This account needs two-step verification. Contact your administrator.";
                case "انتهت صلاحية كلمة المرور المؤقتة. راجع مدير النظام.": return "Temporary password expired. Contact your administrator.";
                case "غيّر كلمة المرور في موقع مدار ثم سجّل الدخول مجددًا.": return "Change your password on the Madar website, then sign in again.";
                case "البريد الإلكتروني أو كلمة المرور غير صحيحة.": return "Incorrect email or password.";
                case "هذا الحساب موقوف. راجع مدير النظام.": return "Account disabled. Contact your administrator.";
                case "انتهت الجلسة. سجّل الدخول مجددًا.": return "Session expired. Sign in again.";
                case "لا يتيح حسابك قراءة هذه المادة.": return "Your account cannot read this item.";
                case "تعذّر العثور على المادة المطلوبة في مدار.": return "Madar could not find this item.";
                case "يتجاوز النص حدود الملقّن. قسّمه إلى مواد أقصر.": return "Script too long. Split it into shorter items.";
                case "الحساب مقفل مؤقتًا. أعد المحاولة لاحقًا.": return "Account temporarily locked. Try again later.";
                case "تكررت المحاولات. انتظر قليلًا ثم أعد المحاولة.": return "Too many attempts. Wait a moment and retry.";
                case "تعذّر إكمال الطلب في مدار. أعد المحاولة لاحقًا.": return "Madar could not complete the request. Try again later.";
                case "تحقّق من الخادم وربط الجهاز في MadarGraphics.exe وموافقة المدير.": return "Check the server, MadarGraphics.exe device link and administrator approval.";
                case "تغيّرت بيانات مدار. حدّث القائمة وأعد اختيار المادة.": return "Madar data changed. Refresh and select the item again.";
                case "تعذّر جلب بيانات الجهاز من مدار. تحقّق من الاتصال وأعد المحاولة.": return "Device data unavailable. Check the connection and try again.";
                case "تعذّر حفظ اللغة": return "Could not save language";
                case "تعذّر تشغيل الاتصال المحلي على هذا الجهاز. أغلق البرنامج وأعد المحاولة.": return "Could not start the local connection. Close the app and try again.";
                default: return label;
            }
        }
    }
}
