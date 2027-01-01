# Production Operations

## تشغيل البناء وقياس الحمل

يقدّم خادم الإنتاج ملفات الواجهة من `dist/` ويشغّل Node من `dist-server/server.cjs` (مع `dist-server/business-worker.cjs` لعمليات PostgreSQL).
عند نسخ البناء يدويًا احتفظ بالمجلدين وشغّل `npm start` من جذر التطبيق.
اجعل جذر الويب في الوكيل العكسي منفصلًا عن ملفات الخادم وخرائط المصدر.

للقياس المحلي استخدم `npm run bench:newsroom` (`npx tsx scripts/bench-newsroom.ts`) أو `npm run bench:gate`. ينشئ القياس بيئة
SQLite مؤقتة (أو PostgreSQL مع `--postgres`) و50 حسابًا وأربع محطات و5,000 خبر. يقيس المئين 95 لتسجيل الدخول
والتهيئة وحفظ التكليف وقراءة التغييرات والبحث في الأرشيف، ويطابق التكليفات
مع ما استلمه الزملاء. احفظ ناتج الأمر لكل نسخة على الجهاز نفسه. استخدم
المناوبة أدناه لقياس الوصول بين المحطات وعلى الأجهزة التي تستخدمها غرفة الأخبار.

## فحص سجل العمل دون اتصال وتثبيت مدار

افتح مدار عبر HTTPS، وثبّته من تنبيه التثبيت أو قائمة المتصفح. على iPhone وiPad استخدم «مشاركة ← إضافة إلى الشاشة الرئيسية» في Safari. خيار «تذكّرني على هذا الجهاز» مخصص للأجهزة الخاصة ويعيد الجلسة ما دامت صالحة.

1. سجّل الدخول بحساب موظف لديه سجل عمل وانتظر ظهور «بيانات العمل جاهزة على هذا الجهاز». يشفّر مدار نسخة الجهاز تلقائيًا بمفتاح يديره المتصفح ويفتحها بجلسة صالحة. اختبر أيضًا اختيار التجهيز اليدوي من شاشة الدخول ثم إنشاء نسخة بعبارة مرور منفصلة.
2. أعد فتح التطبيق دون اتصال. تحقق من فتح مساحة العمل تلقائيًا عند صلاحية الجلسة، وسجّل إنجازًا. أعد تحميل الصفحة مجددًا وتحقق من بقائه بانتظار المزامنة.
3. أعد الاتصال بالحساب نفسه. تحقق من انتقال الإنجاز إلى السجل مرة واحدة ومن ظهور حالة الاعتماد المقرّرة لقسم الموظف. يعيد التطبيق الطلب إذا انقطع الرد بعد الحفظ، ويتعرف الخادم على الطلب المكرر.
4. افتح «الإعدادات» وابحث عن «دروب بوكس» أو «تحديث الإصدار». تحقق من الوصول للقسم المقصود ومن بقاء البحث والقيم المدخلة عند إلغاء الانتقال من نموذج معدّل.

تُشفّر نسخة النماذج والإنجازات المؤجلة على الجهاز. تتحقق المزامنة من الحساب والقسم وهوية قاعدة البيانات، وتبقى المسودات التي تتطلب تصحيحًا على الجهاز. فعّل الاتصال للبحث في المراجع ورفع المرفقات والنشر والتحكم الحي. بعد إغلاق التطبيق بالكامل افتح السجل المحلي مجددًا لاستئناف إرسال الدفعات المشفّرة.

يغطي الاختبار الآلي المسار في `tests/e2e/mobile-offline-forms.spec.ts`، بما فيه فقدان رد النجاح بعد كتابة الإنجاز. استخدم بيانات اختبار على الجهاز عند تجربة حذف بيانات المتصفح أو استعادة قاعدة مختلفة.

## مناوبة مشتركة عبر المحطات

استخدم [ملف تشغيل المناوبة](../docker-compose.rehearsal.yml) على خادم مستقل يشغّل Docker Compose. وجّه اسم نطاق الاختبار إلى الخادم وأتح منافذ HTTP وHTTPS لإصدار الشهادة. يحفظ الملف بيانات المناوبة ونسخها الاحتياطية في مجلدات Docker مخصصة، ويمرّر الوصول إلى مدار عبر HTTPS.

أنشئ `.env.rehearsal` من `.env.example` واضبط `REHEARSAL_DOMAIN` باسم النطاق دون البروتوكول. عيّن `ADMIN_EMAIL` و`ADMIN_PASSWORD` لحساب مدير خاص بالمناوبة، واضبط `TZ` على توقيت المؤسسة. من جذر المشروع شغّل الأمر التالي.

```sh
docker compose --env-file .env.rehearsal -f docker-compose.rehearsal.yml up -d --build
```

لتجربة 7.5 بمحرك PostgreSQL 19، أضف `DATABASE_ENGINE=postgresql` وكلمتي مرور مختلفتين لكل من `MADAR_POSTGRES_PASSWORD` و`MADAR_POSTGRES_ADMIN_PASSWORD` إلى ملف بيئة التدريب. تُهيّئ طبقة PostgreSQL مستخدم تطبيق محدود الصلاحيات على شبكة الحاويات الداخلية. يظل اسم مشروع Compose `madar-rehearsal` وتظل وحداته مستقلة عن الإنتاج.

```sh
docker compose --env-file .env.rehearsal -f docker-compose.rehearsal.yml -f docker-compose.postgres.yml up -d --build
```

لتجربة صورة معدّة من التزام بعينه، اضبط `MADAR_REHEARSAL_IMAGE` إلى اسم الصورة المُختبرة أو بصمتها، واستخدم `--no-build` بعد تحميلها. سجّل الالتزام وبصمة الصورة والمحرك وعدد الحسابات. اختبر تثبيت PWA من عنوان HTTPS على Android وiPhone، ثم حفظ مهمة أو إنجاز دون اتصال وإعادة فتح التطبيق قبل عودة الشبكة. تحقق من بقاء المدخلات على الجهاز وظهورها مرة واحدة فقط بعد المزامنة. ضع في التقرير نوع الجهاز والمتصفح وحالة الاتصال ونتيجة الخادم.

عند إعداد مَشهد وAQ Tasks والجسر، استخدم حساب تدريب مستقلًا لكل طرف. وثّق الرؤوس المثبتة ونطاق الحساب ونتائج القراءة والتعطّل. استخدم نطاقات وطبقات التدريب عند اختبار الواجهات المرتبطة بالبث.

تحقق من `/api/ready` على عنوان المناوبة، ثم أنشئ للمشاركين حسابات منفصلة وأدوارًا تماثل أدوارهم في العمل. استخدم بيانات ووسائط مخصصة للتجربة. نفّذ حلقة ونشرة من محطتين على الأقل بالتوازي، وسجّل وقت الإسناد ووقت ظهور التكليف في الحساب المستلم ووقت تأكيده.

| التمرين | الدليل المطلوب |
|---|---|
| تغيير افتتاحية النشرة أثناء التحضير | يطابق الكنترول والمقدم والاستديو ترتيب الفقرات المعتمد وسجل البث التجريبي. |
| فقد الاتصال عند انتقال الكنترول إلى فقرة تالية | تبقى شاشة المقدم على النص الذي وصلها قبل الانقطاع، وتعرض نص الفقرة الحالية عند عودة الاتصال. قارن موضع القراءة وخرج الاستديو على الأجهزة الفعلية. |
| اعتذار ضيف أو تعديل الحجز | أنشئ تكليف متابعة الحلقة باسم المسؤول وموعده. راقب المراجعة من قسم المتابعة، وأعد تأكيد الموعد المعدّل من حجز الاستديو. |
| استبدال مادة | سجّل طلب الوسائط المرتبط بالحَلقة أو النشرة، وراجع حالة الطلب داخل مساحة العمل، وطابق الملف الذي وصل إلى الكنترول. |
| الأرشيف والصلاحيات | جرّب البحث والرابط المباشر بحساب يملك صلاحية الأخبار وآخر حُجبت عنه، وراجع أي قيود إضافية تطبقها المؤسسة. |
| الاستعادة | تحقّق من البصمات واستعد القاعدة والوسائط على بيئة مستقلة، ثم افتح الحلقة وتكليفها والملف وسجّل زمن الاستعادة. |

## Complete Backups

Scheduled backups and the «نسخة احتياطية كاملة الآن» button (Database screen) run the same
code (`createFullBackup`) and create a `.sqlite.bundle` folder containing `newsroom.sqlite`,
all uploads referenced by that snapshot, and a SHA-256 manifest. Database integrity,
upload sizes and copied file checksums are checked before successful delivery is logged.
Missing files fail the backup instead of producing a success message.

- `BACKUP_DIRECTORY`: an absolute folder outside `DATA_DIR`, on another disk or a mounted network share.
  `docker-compose.yml` mounts a separate `nrcs-backups` volume at `/backups` and sets `BACKUP_DIRECTORY=/backups`;
  bind that volume to another disk so losing the data volume does not lose the backups.
- `BACKUP_REMOTE`: `remote:path` configured in rclone (S3-compatible storage, Azure Blob, Google Cloud Storage, or another supported backend).
- Both can be enabled together. Empty values keep complete bundles locally only.
- The project image includes rclone. Install it separately for direct host installations and make the configuration available to the service account outside Git.
- Local bundles and verified complete bundles in `BACKUP_DIRECTORY` follow `BACKUP_RETENTION`.
  Directory retention starts with bundles carrying this database's origin marker. Keep or retire older and
  incomplete bundles separately. Configure retention and versioning at the provider for `BACKUP_REMOTE`.
- Interrupted staging directories are removed after a failed attempt. Startup also removes abandoned local
  staging and external staging owned by this database after 24 hours. On filesystems that support
  copy-on-write clones, bundles share unchanged disk blocks while remaining independent of the source file.
- When no complete bundle has been delivered, the last delivery is overdue, or the process restarts close
  to the next due time, the scheduler runs within one minute of the due time. It anchors the next run to
  the last complete delivery rather than resetting the clock at every server restart. After a failed
  snapshot or delivery it retries hourly (or sooner for intervals under an hour).
- Downloading a backup file or the database (`/api/v1/db/backups/download`, `/api/v1/db/export`) needs a
  one-time token from `/api/v1/db/confirm-operation` (password, plus the authenticator code when enabled)
  and is written to the audit log (`DB_BACKUP_DOWNLOAD`, `DB_EXPORT`). These files hold every password hash.
- «تصدير بيانات العمل الحالية (JSON)» in the settings is not a backup: it holds only what the browser
  downloaded (no accounts, no uploads, no archived news older than `NEWS_ACTIVE_DAYS`).

### Primary backup storage

The system administrator selects the primary backup destination in the storage settings.
The two cloud destinations use the service account's rclone configuration. Use a restricted
backup-only folder separate from the media browsing tree, especially when the same account
hosts both. On NAS, give the service and backup administrators access to `.madar-backups`
through the mount's permissions.

| Primary choice | Server configuration |
| --- | --- |
| Local | Keeps the standard archive in `DATA_DIR/backups`. Optional secondary copies use `BACKUP_DIRECTORY` and `BACKUP_REMOTE`. |
| Dropbox | Set `BACKUP_DROPBOX_REMOTE` to a configured Dropbox `remote:path`. |
| Google Drive | Set `BACKUP_GDRIVE_REMOTE` to a configured Drive `remote:path`. |
| NAS | Set `BACKUP_NAS_DIRECTORY` to an existing writable mount outside `DATA_DIR`. A mounted `SHARE_DIRECTORY` also works. `BACKUP_DIRECTORY=/backups` configures legacy replication to the Compose backup volume. |

The backend identifies a legacy `BACKUP_REMOTE` by its rclone provider before offering it for a cloud primary. [rclone remote discovery](https://rclone.org/commands/rclone_listremotes/)

The scheduled and manual backup operations use the primary choice. Keep space for temporary
materialization in `DATA_DIR/backup-staging`. A verified transfer publishes the archive to the
primary destination and removes the local staging data. `DATA_DIR/backup-catalog` holds the
small locators used by the database administration screen. With a cloud or NAS primary,
an unavailable destination or a failed checksum ends the backup attempt and raises the normal
backup incident. `BACKUP_RETENTION` rotates the verified generations indexed at that destination.

A primary bundle includes managed uploads available on local disk or through their original
configured carrier. The backup checks each staged upload's size and records its SHA-256 digest.
A managed upload that cannot be read prevents successful delivery. Library records that link
directly to external resources remain references in the database.

#### Recover a primary bundle on a fresh host

1. Use the original carrier configuration and target path. On NAS, list the mount's `.madar-backups` directory.
   For cloud storage, run `rclone lsd remote:path` and use the newest verified generation that
   meets the recovery point. The app stores each generation in a `newsroom_backup_…sqlite.bundle-…`
   folder containing `manifest.json`, `newsroom.sqlite`, `uploads/` and, when listed in the
   manifest, `graphics-certification-private/`. The database administration download
   returns the SQLite image only, not that directory or its manifest. To retain a full
   copy outside the host, transfer the exact generation directory from its primary carrier,
   not the SQLite download or the media library alone.
2. In an isolated recovery workspace, copy the selected directory from NAS or run
   `rclone copy remote:path/<bundle-directory> /absolute/recovery/workspace`. Retain the original
   `STORED_SECRETS_KEY` when the installation encrypts stored credentials.
3. Verify the exact byte size and SHA-256 of every manifest entry and confirm the inventory
   has no managed files kept elsewhere before accepting the copy as self-contained. The
   manifest is shipped with the backup, so the local catalog is optional. Do not infer this
   from the last in-app rehearsal timestamp.
4. For SQLite, place the checked `newsroom.sqlite` and required `uploads/` in an empty, stopped
   test installation's `DATA_DIR`. For a PostgreSQL target, place a temporary copy of the checked
   portable SQLite image under a valid `newsroom_backup_<timestamp>.sqlite` name in the isolated
   instance's `DATA_DIR/backups`, then use **إدارة قاعدة البيانات → استعادة** to import it into
   the isolated PostgreSQL database. Remove the temporary source once the rehearsal is complete.
   For either database engine, restore any checked `graphics-certification-private/` entries
   at the same relative path under that installation's `DATA_DIR`, while the test server is
   stopped. Keep the directory private and readable only by the application account.
5. The in-app database restore applies the database image and retains media storage locations.
   When disaster recovery needs files rehydrated locally because the media carrier is gone,
   copy those checked `uploads/` files to the isolated host and clear their upload registry
   `local_evicted` flag and, where present, `remote_primary` flag. Make this change on the restored
   database only for files present in the checked bundle, then select the intended primary media
   location before resuming work. Boot the matching release image, open a restored
   attachment (prefer one previously carried remotely), and, when the bundle includes
   graphics, reopen a linked story and confirm its exact approved template revision.

Record the generation and snapshot time (UTC), destination outside the source host, release
image reference, manifest verification, count of managed files kept elsewhere (must be zero
for a self-contained copy), isolated startup and restored attachment result, linked graphics
revision when applicable, and recovery duration. Do not include passwords or credentials.
Retain the verified 8.8 generation outside automatic rotation before merging an upgrade that
the deployment system may roll out automatically.

### Replit workflow

The `Start application` workflow enables scheduled full backups every 24 hours. Setting
`BACKUP_INTERVAL_HOURS=0` disables them. This workspace currently has no `BACKUP_DIRECTORY` or
`BACKUP_REMOTE` configured, and rclone is not installed, so successful bundles are local to
`DATA_DIR/backups`; this does not protect against loss of the workspace's data volume. For an
independent copy, configure a mounted directory outside `DATA_DIR` or an rclone remote before relying
on these backups for production recovery.

## Recovery Drill

Restore into an isolated environment for verification. For live recovery, schedule a maintenance window, preserve the original storage and record the recovery decision. The in-app restore and reset close API admission, allow up to ten seconds for admitted requests and background jobs to finish, and defer new background work. A request rejected during maintenance returns `503 DATABASE_MAINTENANCE` with `Retry-After`. Liveness remains available and readiness returns 503 until the window ends. If the drain times out, the operation aborts before taking the safety snapshot. Reconfirm the operation after the active requests have finished. A database-only restore uses the existing storage locations. Stop the target server for a full bundle recovery that also replaces files.
Verify every manifest hash, stop the target server, then restore `newsroom.sqlite`,
`uploads/`, and, where present, the manifest's `graphics-certification-private/` files
into an empty `DATA_DIR`. Keep the private graphics directory readable only by the
application account and out of public media. Preserve the original live volume first.
Start the same application version and test login, media access and a newsroom workflow.
For a graphics bundle, also reopen a linked story and fetch the exact approved template
revision before accepting the restore. Record recovery duration and the timestamp of the
newest recovered write. A real cloud delivery and recovery drill are still required before
claiming production readiness.

### Built-in graphics in 8.9

The built-in editor stages native text and shape documents. A server lease protects
the frozen revision during validation and a private data-only ZIP round trip. The
archive contains only `template.json` and `manifest.json`. It does not contain an
executable OGraf module. External Studio project staging requires the separate
isolated development/test workflow. No approval starts playback.

Assign an active station and department to both users. The author needs media view
and upload. A different reviewer in the same scope needs media view and
`media.graphics_approve`. Check that a retry of a failed submission references
the same candidate. After an interrupted check, resubmit the same revision after
the 150-second lease expires. Verify the reviewed template from the restored
private directory as well as from the current instance. To opt out set
`MADAR_GRAPHICS_STUDIO_DRAFTS=false` on the server and
`VITE_MADAR_GRAPHICS_STUDIO_DRAFTS=false` when building the client.

### Rollback from a release that stores approved OGraf packages

An 8.9 bundle with private graphics entries is **not** an 8.8 rollback point. The 8.8
verifier rejects the new directory even though the manifest version is unchanged. Do
not remove entries or files to make a newer bundle pass, and do not treat switching
container images against the post-upgrade data volume as a tested downgrade.

Before upgrading, keep a verified complete 8.8 generation outside the destination's
automatic retention and keep the matching release image. Restore that exact generation
into an empty isolated 8.8 deployment; check the database and a restored attachment.
Separately restore a complete 8.9 generation into isolated 8.9 and verify the bound
template. Record the snapshot time and which post-upgrade edits would not be present
after rollback. Preserve those writes in the newer volume or a separate full bundle
before any rollback; reconcile them separately rather than assuming automatic replay.

Schema migration 7 builds the Arabic news archive index on first start. Rehearse the
upgrade on an isolated copy and measure the startup time and disk growth for your archive.
After restoring a full bundle, verify archive search, reports and a restored attachment.

## Shutdown And Traffic

On termination, readiness becomes 503, new API requests receive 503 with Retry-After,
and SSE streams close separately. Existing requests may drain until the 10-second deadline.
Long uploads exceeding this deadline can still be interrupted; schedule deployment outside
large uploads or increase the application/container deadlines together.

Health probes bypass traffic quotas. Authenticated quotas are per user; a wider per-IP
limit protects the server before session processing. Configure trusted proxies accurately.
Monitor disk capacity, backup failures, HTTP latency, 429/503 rates and sync errors.

### Local performance baseline

Run `npm exec -- tsx scripts/benchmark-newsroom.ts` on each candidate and save the JSON output
with the candidate commit. The script uses temporary SQLite storage, 50 synthetic accounts in four
stations and 5,000 archived stories. It measures p95 for simultaneous login, bootstrap, writes,
reads by the assigned colleague, and Arabic archive search. It checks that every assignment was
written once and reached its intended user, then reports RSS and event-loop delay.

Use a quiet machine and repeat on the same environment when comparing changes. The fixture exercises
the HTTP API locally. For the production gate, repeat on the deployed database and station network
and record typing responsiveness in the editor, media upload and live broadcast continuity.

## Release Gate

### بوابة الإصدار وحاوية التشغيل

يشغّل `npm run test:e2e` بناء الإنتاج ويفحص كل ملف Playwright على خادم اختبار وقاعدة جديدين. استخدم `npm run test:e2e:work-controls` لفحص واجهة العمل على Chromium وWebKit. يحفظ المشغّل آثار الفشل لكل ملف في `test-results/isolated`. يمكن خفض عدد الخوادم المتزامنة عبر `E2E_FILE_WORKERS=1` على جهاز محدود الموارد.

شغّل **Release candidate** من GitHub Actions، وأدخل وسم المرشح. يتحقق المسار من الـcommit ورقم الإصدار ونجاح CI على `main`. ثم يشغّل اختبارات SQLite وPostgreSQL ومجموعات المتصفح، ويبني صورة الوسم ويتأكد من بقاء بيانات اعتماد المدير بعد استبدال الحاوية مع استخدام وحدة التخزين نفسها.

في مدار 7.5، قد ينتج المسار artifact بحالة `deployment-candidate-not-final` فقط بعد نجاح البوابات التقنية وسائر الأدلة غير الميدانية، مع بقاء فحوص Android وiPhone الفعلية وبروفة غرفة الأخبار المطلوبة بعد التحديث. يتضمن `madar-container-status.json` SHA الالتزام وSHA-256 للحاوية و`finalAcceptance:false`. انقل ملف الحالة وملف الصورة وملف بصمة SHA-256 معًا، وتحقق من البصمة قبل التحديث. لا تُعدّ نجاح البناء أو التحديث قبولًا نهائيًا. استخدم خطة الرجوع المثبتة قبل الاستبدال، ثم نفذ البروفة على الحزمة ذات البصمة نفسها كما هو موضح في [سجل مدار 7.5](releases/7.5.0-backlog.md#أهلية-مرشح-التحديث-وبروفة-ما-بعده). مخرج `final_acceptance` في GitHub يصف اكتمال أدلة المصدر فقط؛ أما كل حاوية يبنيها هذا المسار فتبقى مرشح تحديث غير نهائي لأن أي إعادة بناء ليست الحاوية التي جُرّبت ميدانيًا.

لا يُسجّل `finalAcceptance:true` في سجل القبول إلا بدليل ما بعد التحديث الفعلي: رحلة PWA والعمل دون اتصال على Android وiPhone حقيقيين، ثم بروفة تشغيل غرفة أخبار بين محطتين لمحرر ومشرف تشمل قصة وتكليفًا وسجل عمل ونشرة وحلقة. اربط الدليل المنقّح بالـSHA وبصمة الحاوية المسلّمة نفسها، مع وقت ومتصفح وطراز الجهاز والمحطتين والأدوار والنتائج. لا يوجد نشر أو بث آلي في البروفة. إذا بُنيت أو حُدّثت حاوية أخرى، أعد الاختبار على بصمتها.

مسار المرشح يستطيع بناء حاوية وفحصها على GitHub، ويُخرجها بوسم مرئي يميّز مرشح التحديث غير المقبول عن مرشح اكتمال قبوله. لتنفيذ خطوة النشر يجب تحديد نوع الاستضافة وطريقة التحكم بها. يحتوي هذا الدليل على خطوات Compose لنظام Linux يدعم Docker، ويحتاج التشغيل على منصة Node.js مُدارة إلى وسيلة تشغيل وتخزين معتمدة لتلك المنصة.

قبل الاعتماد على Hostinger، اختبر عنوان HTTPS الفعلي وتحقق من أن التطبيق يرى عنوان العميل من الوكيل الموثوق، واستعد نسخة خارجية مع المرفقات إلى بيئة منفصلة، ثم قِس زمن الاستعادة والزمن بين إصدار التكليف ووصوله. نفّذ بروفة نشرة وحلقة من المحطات المستهدفة وسجّل نتيجة التشغيل والتراجع. يحفظ القرار اسم المشرف ونسخة التطبيق وصورة التشغيل وبصمة النسخة الاحتياطية.

تحقّق من قراءة بيانات الإنتاج بدور مُصرَّح له، وبمراسل مكلّف بحلقة واحدة، وبموظف من محطة أخرى لم يتلقّ التكليف. مشاركة البرامج والنشرات بين الأدوار المصرّح لها تظل سياسة غرفة الأخبار المشتركة. يتغير وصول المكلّف إلى المادة المحددة عند إزالة اسمه من التكليف النشط، وتعيد المزامنة تحميل البيانات المتاحة للحساب.

للتشغيل الميداني اختر دور «الخدمات المساندة» لحسابات النقل والدعم وأسند العمل إليها بالاسم. تحقّق من اختفاء المهمة من حساب صاحبها السابق عند إعادة الإسناد، ومن استمرار ظهورها لصاحبها الجديد في الفترة المناسبة. قواعد المهمة على مستوى المؤسسة ومطبقة على الانتقالات الجديدة. يبدأ سجل التنفيذ المعتمد على الحالة عند تسجيل أول بدء؛ السجلات القديمة التي لا تحمل توقيت بدء لا تُستكمل بتوقيت تقديري.

عيّن حساب مشرف مستقل رئيسًا للقسم، ثم افتح «متابعة الفرق والتكاليف» بحسابه. تحقّق من ظهور مهمة موظف وخطوته في تكليف مشترك من «أعمال فريقي»، واستبعاد موظف قسم مستقل أو محطة تقع خارج نطاق القسم. يستطيع رئيس القسم إسناد مهام فريقه وإدارتها من شاشة «المهام». جرّب تغيير رئيس القسم والتحقق من زوال نطاق المتابعة في الطلب التالي. تظل إدارة المهام العامة متاحة لحسابات الإدارة العامة المخوّلة.

CI now runs critical browser workflows in addition to unit tests, type checks, build and
production smoke tests. Run one active application instance and persist `DATA_DIR` with either database engine.

### Graceful shutdown

In production, the server gives active requests and tracked background jobs 60 seconds to finish after receiving SIGTERM. Set `SHUTDOWN_GRACE_SECONDS` to match the deployment's needs. Keep the container or service-manager stop timeout longer than the application grace period (`MADAR_STOP_GRACE_PERIOD` defaults to 70 seconds in the supplied Compose file). Schedule deployment outside long cloud backups that can exceed this window.

### Stored integration and authenticator secrets

Set `STORED_SECRETS_KEY` to a persistent, securely stored 32-byte hexadecimal key before enabling integrations or enrolling authenticators. Startup encrypts compatible legacy secrets already in the database. Production can still read existing legacy values while the key is absent, but saving new sensitive values requires the key. Keep the key with the recovery material and test a restore from before and after key rotation.

### Database engine selection and switching

The Docker image defaults to PostgreSQL on a fresh data volume. Running via `npm start` defaults to SQLite. An installation with existing data keeps the engine selected in `DATA_DIR`.

For a dedicated host with Docker Compose, copy `.env.example` to `.env`. Generate distinct hexadecimal values with `openssl rand -hex 32` for `MADAR_POSTGRES_PASSWORD` and `MADAR_POSTGRES_ADMIN_PASSWORD`. Configure the HTTPS address, the first administrator or setup token, and the key used to encrypt stored secrets. Then run the production stack.

```sh
docker compose -f docker-compose.yml -f docker-compose.postgres.yml up -d --wait
```

The runtime image uses Node.js 26.13.1 LTS. The second Compose file adds PostgreSQL 19.0 with private networking. Its initialization creates a dedicated application login and a separate administrator. It persists PostgreSQL files in `nrcs-postgres` at `/var/lib/postgresql`. Keep that volume together with `nrcs-data` and the backup location. Bring the stack up with the same Compose project name after updates. Store an independent backup outside the host and follow the recovery rehearsal before switching production.

Madar applies PostgreSQL schema changes at startup in one transaction. A migration statement can run for up to 110 seconds, with a 120-second worker reply deadline. Ordinary application queries retain their shorter timeouts. Rehearse the upgrade on a representative copy before choosing the maintenance window. If the startup fails, check the migration logs and schema version before retrying.

For a volume initialized by PostgreSQL 18, set `MADAR_POSTGRES_IMAGE=postgres:18.7-trixie` before updating the application. Upgrade the database major version separately once a dump and restore or a `pg_upgrade` rehearsal has succeeded.

#### Refreshing a Coolify PostgreSQL image under the same tag

An upstream [Docker tag can move](https://docs.docker.com/build/building/best-practices/#pin-base-image-versions). The application release and the separately managed database have independent lifecycles. A web redeploy does not update a standalone Coolify database.

1. Identify the production database resource. Record its running image digest, platform, server version, extensions and persistent volume mount in the private change record. Compare the candidate digest for the same platform in the [official image](https://hub.docker.com/_/postgres). Keep the previous image available. Stop if the major version, storage layout or volume would change.
2. Agree on a quiet window with the desk. Finish live activity and pending writes. Take a fresh backup, retain a protected copy away from the database host, and verify recovery into a separate instance with outbound workers disabled. A successful scheduled job alone does not verify restoration.
3. After authorization, use **Pull latest and restart** on that database only. Connections will close briefly. Do not recreate or clear volumes. Check the running digest, database version, extensions and health, then verify Madar readiness and a scoped read. Confirm successful worker and producer cycles, pending jobs and no unexpected duplicate effects.
4. Confirm the reported fixes against the refreshed image. Record outstanding findings separately. If startup fails, keep writes paused, preserve logs and return to the saved compatible image with the same volume only after confirming format compatibility. Rehearse any required restore in isolation before switching. Never overwrite the only production copy.

For an existing PostgreSQL server, set `POSTGRES_URL` in `.env` and use `docker compose up -d --wait` with the base file. Restrict the supplied login to the application database and give it ownership of the configured schema or permission to create application schemas. `POSTGRES_SCHEMA` defaults to `madar`. For a fresh SQLite deployment, explicitly set `DATABASE_ENGINE=sqlite` and use the base file.

To install a checked image archive, verify its SHA-256 checksum and load it with `docker load -i madar-container.tar.gz`. Set `MADAR_IMAGE=madar-nrcs:<version>` in `.env` to use that image and add `--no-build` to the Compose command. The release-candidate workflow produces the archive and its checksum from the tested tag.

For an existing deployment, configure `POSTGRES_URL` and choose the destination engine in Database Administration or the organization step of the setup wizard. End active broadcasts first. The request schedules the transfer for the next server startup. The existing deployment keeps serving from its current engine until it is stopped and restarted. Run only one instance against the deployment's `DATA_DIR` during the switch.

Startup checks the local upload inventory, copies the authoritative tables to a fresh destination, compares record counts and checksums, and publishes the selection after the transfer succeeds. The original store remains available. A failed transfer leaves it active and shows a failed status in Database Administration. To return to SQLite after new PostgreSQL writes, schedule a reverse transfer from the active PostgreSQL database. The reverse transfer includes those writes.

Keep `DATA_DIR` mounted across restarts. It contains the engine selection, local uploads and backup files. The `.sqlite` backup format remains portable across both engines. The PostgreSQL backup and database export assemble a logical SQLite snapshot. Schedule snapshots of large deployments outside live broadcasts and measure their impact on request latency. PostgreSQL SQL-console previews use a read-only snapshot of operational tables.

Load testing, metrics/alerts, automatic failover and server-side pagination are separate
remaining work; these changes do not promise zero downtime or zero data loss.

### Hostinger VPS مع Coolify وقاعدة PostgreSQL مستقلة

1. اربط مشروع مدار بالمستودع واستخدم `Dockerfile` من الإصدار المعتمد. اضبط منفذ الحاوية الداخلي `3000` ونطاق HTTPS في `APP_URL`، واترك فحص الجاهزية `/api/ready` المضمّن في الصورة. فعّل `COOKIE_SECURE` وحدّد `TRUST_PROXY` وفق عدد الوكلاء الموثوق بهم أو عناوينهم الفعلية. أتح التطبيق عبر وكيل Coolify فقط. [دليل تطبيقات Dockerfile](https://coolify.io/docs/applications/builds/dockerfile)
2. اربط `/data` بوحدة التخزين الحالية للتطبيق واستمر باستخدامها عند استبدال الحاوية. جهّز `/backups` واضبط `BACKUP_DIRECTORY=/backups` عند استخدامه. لحاوية بجذر للقراءة فقط، اترك هاتين الوجهتين قابلتين للكتابة لحساب `node` واستخدم `tmpfs` لـ`/tmp`. احتفظ بنسخة كاملة خارج الخادم تشمل المرفقات. [دليل التخزين الدائم](https://coolify.io/docs/applications/configuration/persistent-storage)
3. شغّل PostgreSQL على شبكة الوجهة نفسها مع إبقاء الوصول العام مغلقًا. في التثبيت الجديد شغّل `postgres:19.0-trixie` بوحدة دائمة عند `/var/lib/postgresql`. جهّز قاعدة مخصّصة وحساب تشغيل غير فائق الصلاحية، وفعّل `pg_trgm` في قاعدة مدار باستخدام حساب الإدارة. يمكن مراجعة [نمط التهيئة في المشروع](../docker/postgres/10-madar.sh) عند إنشاء مورد جديد. اضبط `POSTGRES_URL` في إعدادات التشغيل السرية باستخدام المضيف الداخلي وبيانات حساب التطبيق. [دليل PostgreSQL في Coolify](https://coolify.io/docs/databases/postgresql)
4. عند نقل تثبيت قائم من SQLite، أنهِ جلسات البث النشطة وخذ نسخة كاملة قبل الانتقال. افتح «إدارة قاعدة البيانات» واختر PostgreSQL، ثم أعد تشغيل حاوية التطبيق بعد جدولة النقل. يظل ملف SQLite الأصلي داخل `/data` ويحدد التطبيق القاعدة النشطة بعد التحقق من النقل. عند التثبيت الجديد يكفي اتصال `POSTGRES_URL` لبدء استخدام PostgreSQL عبر الإعداد الافتراضي للصورة.
5. تحقّق من نجاح `/api/ready` وتطابق إصدار `/api/health`. راجع نجاح النقل والمحرك النشط في «إدارة قاعدة البيانات»، ثم سجّل الدخول بحساب موجود وافتح مرفقًا محفوظًا وابحث عن خبر عربي مؤرشف. افحص أن حساب التطبيق يظهر `rolsuper=false` وأن فهرس `idx_news_archive_terms` موجود في المخطط النشط. احفظ الدليل دون رابط الاتصال أو كلمة المرور.

## In-app Updates

### Prepare a release

`package.json` is the single source for the running server, backup rehearsal and browser version.
Use the release command to update the package manifest, lockfile, first «ما الجديد» version and
latest-release link in the README together:

```sh
npm run release:version -- 4.6.0
```

Replace `4.6.0` with the intended `major.minor.patch` version. Then:

1. Update the date, title and change list in the first «ما الجديد» entry, and add
   `docs/releases/<version>.md` with the release details. The command only updates its version.
2. Run `npm run check` (TypeScript checks, all tests and the production build).
3. Confirm the release-version test passes and the first «ما الجديد» entry describes this release.
   It reports the file and value when package metadata or release notes do not match.
4. Review the changes and follow the normal release and deployment process separately.

Open «ما الجديد» and select «فحص الإصدارات» to compare the browser build, the server build
and the latest stable GitHub release. Once the server is running a newer build, select
«تحميل الواجهة الجديدة» after pending writes have synced.

- `UPDATE_MODE=manual` is the default. Publish the build with the existing deployment process.
  If GitHub requires authentication to list releases, configure a repository-scoped
  `UPDATE_GITHUB_TOKEN` with Contents read on the server.
- `UPDATE_MODE=github` enables dispatch to the configured `UPDATE_GITHUB_WORKFLOW` in this
  repository. Configure `workflow_dispatch` on `main` with a required string input named
  `version`, and use a server token with Actions write and Contents read. The pipeline checks out
  the exact release tag supplied in `version`, uses a protected environment and serializes deployments.
- `UPDATE_MODE=webhook` delegates deployment to an operator-managed HTTPS endpoint such as a
  Docker Compose release service. Set `UPDATE_WEBHOOK_URL` and `UPDATE_WEBHOOK_SECRET` with at
  least 32 characters. The POST JSON contains `version` and `repository`. Validate
  `X-Madar-Signature` against HMAC-SHA256 of `X-Madar-Timestamp + "." + raw request body` using
  the shared secret and a constant-time comparison. Accept recent requests only and deduplicate
  using `Idempotency-Key`. Return a 2xx after placing the exact release tag in the queue.

Only system-settings managers can request deployment. Accepting a request records the dispatch,
while the running version confirms deployment after the external system finishes. The external
system owns backup, maintenance timing, stopping the server and validating readiness after start.
For an automated update in production, Madar requires evidence of a complete, verified backup
delivered to the configured external destination within the last 24 hours. Configure
`BACKUP_DIRECTORY` or `BACKUP_REMOTE` and run a full backup before requesting deployment.
The existing environment and storage configuration remain part of the deployment workflow.
For a manual update from a Git checkout, run `git pull --ff-only`, then rebuild and restart with
the same environment, `DATA_DIR` and storage mounts. Keep a custom `DATA_DIR` outside the checkout
so replacing or cleaning that checkout leaves its data in place.

When an established SQLite database needs a schema upgrade, startup saves a local
`_premigration.sqlite` snapshot in `DATA_DIR/backups` before applying the pending migrations in
one transaction. A failed snapshot or migration stops startup with the original schema and
records intact. This snapshot covers the database. Continue taking the full backup described
above to protect the uploads as well.

Before replacing the app, verify a full backup (SQLite and uploads) stored outside the running
container, preserve the deployment environment and secrets, and keep the same `DATA_DIR` backed
by the same durable storage. For Compose, build the exact release from a clean checkout and keep
the existing data and backup volumes. Keep the Compose project name stable, and avoid `down -v`.
After replacement, verify `/api/ready` and the version at `/api/health`, then sign in to check an
existing record, an attachment and a saved setting. Pause deployment if an on-air session starts
after the initial in-app check.

Cloud Run's writable container filesystem is temporary. Verify the deployment's storage setup
before replacing any revision. SQLite runs in WAL mode and requires a local filesystem shared by
connections on one host. Cloud Run's NFS mount does not support file locking. Keep this SQLite
deployment on a single host with durable local storage if the Cloud Run environment only provides
temporary storage or network mounts. Preserve a full backup outside the service before moving any
existing installation.

## Deployment Checklist

- **Port and proxy.** Compose binds `127.0.0.1:3000`. Put an HTTPS reverse proxy in front and set
  `TRUST_PROXY` only then (`loopback` for a proxy on the host, `1` for a proxy container with the app
  port unpublished). `TRUST_PROXY` with the port open to the network lets anyone forge
  `X-Forwarded-For`: login rate limits and audit IP addresses become meaningless.
- **Cookies.** `COOKIE_SECURE=true` (default in production) needs HTTPS. `false` is reported as a
  deployment warning (log and «مراقبة النظام»).
- **Time zone.** Set `TZ` (compose defaults to `Asia/Riyadh`; the image contains tzdata). Quiet hours
  follow the station zone in the settings, independent of `TZ`.
- **Logs.** One JSON line per API request on stdout; compose limits the json-file log to 5 × 20 MB.
- **Demo data.** With `NODE_ENV=production` the server refuses to start with `SEED_DEMO_DATA=true`
  unless `ALLOW_DEMO_IN_PRODUCTION=true`. At start-up it checks which accounts still use
  `DEMO_USER_PASSWORD` and lists them as an alert until their passwords change.
- **First administrator.** Whether generated or from `ADMIN_PASSWORD`, the first password must be changed
  at first sign-in. Remove `ADMIN_PASSWORD` from `.env` afterwards. A generated password is printed once
  in the server log and expires according to `TEMP_PASSWORD_HOURS`. An expired first password can be
  replaced by setting `ADMIN_EMAIL` to that account and setting a new `ADMIN_PASSWORD`, then restarting.
  Recovery applies only to the unclaimed sole first administrator. The replacement must be changed at sign-in.
- **Browser setup on a fresh database.** Set `SEED_DEMO_DATA=false`, leave `ADMIN_PASSWORD` empty, and
  set `INSTALL_SETUP_TOKEN` to a private value generated with `openssl rand -hex 32` before the first
  start. In the HTTPS sign-in page, choose **بدء إعداد النظام** and enter the token to create the first
  administrator with their own password. Remove the token from the environment afterwards.
- **Temporary passwords.** While an account must change its password, the server answers every API
  call except `/auth/me`, `/auth/logout` and `/auth/change-password` with 403
  `PASSWORD_CHANGE_REQUIRED`. Temporary passwords issued by an administrator expire after
  `TEMP_PASSWORD_HOURS` (72). Each person keeps at most 10 signed-in devices.
- **Session lifetime.** Regular sign-in uses a browser-session cookie and a server expiration
  of `SESSION_TTL_HOURS`. The optional «تذكّرني على هذا الجهاز» checkbox keeps a persistent
  cookie for `REMEMBER_SESSION_DAYS` (14 by default, maximum 30). Logout revokes either session.
- **PostgreSQL writer recovery.** Run the server under a supervisor that restarts off-normal exits.
  When the writer connection is irrecoverably lost, the process drains and exits so the supervisor
  can acquire a fresh database lease. The server does not retry a write whose outcome is unknown.
- **Trusted proxies.** In production, `TRUST_PROXY=true` trusts only loopback. For a separate HTTPS
  proxy, set `TRUST_PROXY` to the exact trusted address or network range before deploying.
- **Health.** `/api/health` shows `dbId`/`instance` to signed-in users only; use `/api/ready` for probes.
- **Audit trail.** Only the server writes audit entries (accounts, roles, permission exceptions,
  suspensions, stations, departments, settings, backups and downloads); browsers cannot add rows.
- **Named media destinations.** Configure station-scoped Dropbox, Google Drive and SMB folders, incoming-file rules, and activity history using [the media destinations guide](MEDIA_DESTINATIONS.md).
- **FTP / FTPS media destinations.** Configure a named `ftp` remote for the server account in rclone and select it under the media storage destination settings. Use explicit or implicit TLS for remote servers and keep the rclone configuration outside Git. [rclone FTP setup](https://rclone.org/ftp/)
- **rclone.** Set `RCLONE_CONFIG` to the configuration available to the `node` user. The project image includes the binary.


### Background jobs on BullMQ

PostgreSQL deployments use BullMQ with a dedicated queue schema derived from the active Madar schema. The app role installs the queue schema at startup. See the official [BullMQ PostgreSQL guide](https://docs.bullmq.io/guide/postgresql).

- Scheduled publishing and bulletin jobs have a separate worker from storage, notifications and transcription. The queues store job types and their state. Workers read current Madar records when each job runs. Backups continue to contain the source records and persisted workflow state.
- The administration overview shows queue readiness and the latest result for each job. When BullMQ cannot start, the overview shows the failure and the local scheduler runs the periodic jobs.
- Set `BACKGROUND_JOB_QUEUE=local` to choose the local runner on PostgreSQL. SQLite uses the local runner.
- Retain the PostgreSQL volume during deployments. A confirmed on-air command stays in its direct bridge workflow.
