# MediaDB archive in Madar

Configure MEDIADB_INTERNAL_BASE_URL and MEDIADB_ARCHIVE_PRIVATE_KEY on the Madar server. The MediaDB team supplies the staging address, public key configuration, and source grants for each Madar account. The application uses the signed internal API under /internal/v1/archive. Cookies and signing keys are never forwarded to the browser as archive credentials.

Open «الوسائط والموارد ← الأرشيف» to search or browse. On a saved news item, assigned task, or episode, choose «إرفاق من الأرشيف». Enter an optional time range in seconds. Madar stores milliseconds, the MediaDB material ID, and the target relation in its own database. An attachment can be viewed only with the current permissions for its parent and for the material. Changes are audited; repeated identical saves reuse the original attachment.

This editorial reference is separate from broadcast delivery and rights approval. Files discovered only in Dropbox can be previewed when allowed. Register a file in MediaDB before using it as a durable attachment. Test with synthetic clips and separate accounts before enabling the integration for real records.

## إدارة الربط من مدار

1. افتح «الإعدادات ← التخزين ← ربط أرشيف MediaDB» بحساب مدير النظام.
2. اختر عنوان MediaDB المعتمد، والصق مفتاح التوقيع الخاص بصيغة PEM، ثم اضغط «حفظ إعداد الربط». يشترط الحفظ تفعيل مفتاح تشفير أسرار مدار `STORED_SECRETS_KEY`، كما في حسابات التخزين.
3. انسخ المفتاح العام من البطاقة إلى إعداد `MADAR_ARCHIVE_PUBLIC_KEY` في MediaDB. عيّن هناك حساب Dropbox ومجلدات المصدر وربط حسابات مدار. اضغط «فحص ربط الأرشيف» للتحقق من الاتصال وصلاحيات حسابك.
4. افتح «الوسائط والموارد ← الأرشيف». يحتاج الموظف إلى إذن «استعراض مكتبة الوسائط» (`media.view`) وإتاحة الوحدة في محطته وشاشة الوسائط ضمن شاشات دوره إذا كانت مقيّدة.

العنوان الداخلي الافتراضي هو `http://mediadb-internal:3000` عند استخدام هذا الاسم على الشبكة الخاصة. لإتاحة عنوان آخر للمدير، أضفه إلى `MEDIADB_INTERNAL_ALLOWED_ORIGINS` على خادم مدار، مفصولًا بفاصلة عند وجود أكثر من عنوان. تُستعمل إعدادات الخادم القديمة إلى أن يحفظ المدير إعدادًا من الواجهة. يبقى المفتاح الخاص مشفّرًا في قاعدة مدار وتعرض الواجهة المفتاح العام فقط. لحماية مراجع العمل عند نقل الأرشيف إلى خدمة مختلفة، يظل كل مرفق مرتبطًا بعنوان المصدر الذي حُفظ منه. عند الترقية من 6.1.0، أبقِ عنوان خادم الأرشيف القديم خلال أول تشغيل حتى يسجّل مدار مصدر المراجع القديمة.

تحقق الواجهة من موضع المقطع عند المعاينة، ثم يخزّن مدار البداية والنهاية بالمللي ثانية. يتحقق MediaDB من الموقع الحالي للملف قبل الحفظ والتشغيل. يجب تحديث MediaDB إلى إصدار يوفّر مسار /materials/{id}/availability قبل تمكين الإرفاق.

## عندما يفتح الأرشيف للمدير ويتعذّر فتحه للموظف

- يشمل فحص الربط حساب من أجراه فقط. إذا ظهرت رسالة «لم يسمح مَشهد بالوصول إلى الأرشيف لهذا الحساب»، يرسل الموظف معرّف حسابه الظاهر في بطاقة الفحص إلى مسؤول مَشهد.
- يتحقق المسؤول من ربط المعرّف بحساب نشط في مَشهد ضمن `MADAR_ARCHIVE_GRANTS`، ومن وجود `read` والمصادر المعتمدة للموظف. يخضع تصفح ملفات التخزين والتشغيل لإذنين مستقلين هما `storage` و`play`.
- بعد تطبيق التعديل في مَشهد يضغط الموظف «إعادة فحص الوصول». يتحقق من إمكان البحث ومن حدود المصادر الممنوحة له. تعطيل سجل الإنجاز في مَشهد لا يمنع البحث في المواد المصرح بها.
