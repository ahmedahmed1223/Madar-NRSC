# MediaDB archive in Madar

Configure MEDIADB_INTERNAL_BASE_URL and MEDIADB_ARCHIVE_PRIVATE_KEY on the Madar server. The MediaDB team supplies the staging address, public key configuration, and source grants for each Madar account. The application uses the signed internal API under /internal/v1/archive. Cookies and signing keys are never forwarded to the browser as archive credentials.

Open «مكتبة الوسائط ← الأرشيف» to search or browse. On a saved news item, assigned task, or episode, choose «إرفاق من الأرشيف». Enter an optional time range in seconds. Madar stores milliseconds, the MediaDB material ID, and the target relation in its own database. An attachment can be viewed only with the current permissions for its parent and for the material. Changes are audited; repeated identical saves reuse the original attachment.

This editorial reference is separate from broadcast delivery and rights approval. Files discovered only in Dropbox can be previewed when allowed. Register a file in MediaDB before using it as a durable attachment. Test with synthetic clips and separate accounts before enabling the integration for real records.

## إدارة الربط من مدار

من «الإعدادات ← التخزين ← ربط أرشيف MediaDB» افتح «فحص ربط الأرشيف». يوضح الفحص ما إذا كانت الخدمة متاحة وما إذا كان حساب المدير مرتبطًا بمصادر مخوّلة. إدارة مجلدات المصدر ومنح الحسابات تتم في MediaDB. يحتاج المستخدم إلى صلاحية مشاهدة الوسائط وإتاحة وحدتها في محطته. ويُعاد التحقق من صلاحية السجل عند فتح أحد مرفقاته.

تحقق الواجهة من موضع المقطع عند المعاينة، ثم يخزّن مدار البداية والنهاية بالمللي ثانية. يتحقق MediaDB من الموقع الحالي للملف قبل الحفظ والتشغيل. يجب تحديث MediaDB إلى إصدار يوفّر مسار /materials/{id}/availability قبل تمكين الإرفاق.
