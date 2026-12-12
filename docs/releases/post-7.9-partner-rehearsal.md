# شواهد محلية بعد 7.9 على الرفع والربط وتغيّر الصلاحيات

اختبارات 12 ديسمبر 2026 على نسخة مبنية من 1499868a مع إصلاحات هذا الفرع. استخدمت كل رحلة متصفح قاعدة تدريب منفصلة وردود جسر مصطنعة. لم تُرسَل أوامر إلى البث أو مكتب إسطنبول أو مخزن شريك. هذه الشواهد تخص السيناريوهات المحددة أدناه، ويبقى القبول الميداني مستقلًا.

| البند | ما نجح محليًا | ما يبقى للمحطة |
| --- | --- | --- |
| T06 وT08 | [إرجاع المخرج الجزئي وحفظ نسختيه حتى الاعتماد](../../tests/e2e/partial-output-review.spec.ts)، و[عرض نقل مهمة وقبولها صراحة](../../tests/e2e/shift-handover-transfer.spec.ts) بعرض 390 و1440 | تحويل في ورديتين على بيانات المحطة ومطابقة الأثر عند عدم الاستلام |
| C01 وC05 وC06 | [سحب صلاحية محطة بعد المعاينة](../../tests/e2e/operational-task-export-live-authority.spec.ts) منع التصدير وأخفى روابطها، و[تطابقت الطباعة وCSV](../../tests/e2e/operational-task-export-parity.spec.ts) لحسابين، و[ظهر نقص عينة التحذير](../../tests/e2e/task-report-measured-warning.spec.ts) مستقلًا عن النتيجة الفارغة | مطابقة ملف PDF النهائي ومعايرة العينة في المحطة |
| I05 وI06 وI09 | [فتح مصدر الجاهزية ومسح النتائج عند سحب الإذن](../../tests/e2e/workspace-assistant.spec.ts)، و[فتح مسودة إنجاز دون إرسالها](../../tests/e2e/workspace-assistant-achievement.spec.ts)، و[عودة الدليل بمصدر مقروء فقط](../../tests/e2e/workspace-assistant-guide.spec.ts) | مطابقة قالب المحطة واختبار مراجع آخر وسحب صلاحية الدليل أثناء الاستخدام |
| F02 | [نقل الموظف ومنع الوصول إلى جلسة الرفع قبل الإكمال وبعده ثم استعادتها عند عودته](../../tests/server/fieldUploadStation.test.ts)، و[استئناف الصف المشفر من الجزء المؤكد بعد فقد الرد وضيق المساحة](../../tests/e2e/field-upload-queue.spec.ts)، و[تسعة اختبارات للنماذج والعمل دون اتصال](../../tests/e2e/mobile-offline-forms.spec.ts) | تجربة Android وiPhone فعليين وملف كبير على الوجهة المعتمدة |
| F03 | [حفظ موعد الحجز بحسب يوم المحطة عند تكرار الساعة](../../tests/e2e/booking-station-time.spec.ts) | تعارض بين عميلين وتقييم البديل |
| F06 | [تقرير مصطنع وقراءة مصنف Excel](../../tests/server/aqTasksAchievementReport.test.ts) بتطابق صريح واحد و19 نتيجة وإعادة فحص التفويض قبل إنشاء الملف وبعده | [اعتماد مصدر الدليل وربط الحسابات وبروفة الشريك](../integrations/AQ-TASKS-ISTANBUL-PHASE-1.md) قبل توفير التقرير في المنتج |
| شريط Cinegy | [منع طلب التسليم بقفل غير صالح وحماية موعد النشر بعد تغيّر النسخة](../../tests/e2e/cg-ticker-lock.spec.ts) في Chromium وWebKit، و[قراءة صورة الموجز والعودة من تعارض النسخة](../../tests/e2e/cg-bulletin-media.spec.ts) | هوية الخدمة والربط بمشغلين مختلفين على جسر تدريب مصرح به |

## حدود الاستئناف

يحمل الملف الميداني الجديد هوية محطة صاحبه عند إضافته. تحفظ الخوادم محطة الجلسة وإيصال الإكمال، وتخفي قائمة المتصفح الملفات المقيّدة بمحطة أخرى. لا تحمل الجلسات القديمة التي سبقت التغيير هوية محطة موثوقة. تستمر فحوص صاحبها وقاعدة البيانات ووجهتها من دون استنتاج محطة من الحساب الحالي أو إعادة تشفير ملفاته. لا يشمل هذا التغيير قواعد مشاركة الملفات بعد تسجيلها في المكتبة.

## إعادة الفحص محليًا

يستخدم اختبار التسليم خيارًا تجريبيًا. شغّل الخطوات في جلسة PowerShell خاصة بالاختبار وببيئة قاعدة بيانات محلية معزولة.

```powershell
npm.cmd run lint
npm.cmd run build
npm.cmd run check:bundles
npm.cmd test -- tests/server/aqTasksAchievementReport.test.ts tests/server/fieldUploadStation.test.ts tests/client/fieldUploadQueueScope.test.ts
node tests/e2e/run-isolated.mjs cg-ticker-lock.spec.ts cg-bulletin-media.spec.ts field-upload-queue.spec.ts
node tests/e2e/run-isolated.mjs cg-ticker-lock.spec.ts cg-bulletin-media.spec.ts field-upload-queue.spec.ts --browser=webkit
node tests/e2e/run-isolated.mjs partial-output-review.spec.ts operational-task-export-live-authority.spec.ts operational-task-export-parity.spec.ts task-report-measured-warning.spec.ts booking-station-time.spec.ts workspace-assistant.spec.ts mobile-offline-forms.spec.ts
$env:MADAR_HANDOVER_TASK_TRANSFER='1'
node tests/e2e/run-isolated.mjs shift-handover-transfer.spec.ts
$env:WORKSPACE_ASSISTANT_ENABLED='true'
node tests/e2e/run-isolated.mjs workspace-assistant-guide.spec.ts workspace-assistant-achievement.spec.ts
```
