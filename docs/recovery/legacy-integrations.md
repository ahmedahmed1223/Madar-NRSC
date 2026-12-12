# مراجعة الفروع القديمة للأرشيف والاستديو والذكاء الاصطناعي والجسر

نقطة المقارنة هي `1c448ce2f29b0ffc988d651767fb203ae1f4376c` من مدار 7.10 بتاريخ المراجعة 12 ديسمبر 2026. كانت الطلبات الأربعة مسودات مفتوحة وقت الفحص. تصف النتائج ما وصل إلى الشفرة حتى نقطة المقارنة وما استُعيد محليًا في `codex/retain-legacy-ai`.

قورنت رؤوس الطلبات بتغييراتها من السلف المشترك. فُحصت الفروع الأخرى عبر `git merge-base --is-ancestor` و`git cherry`، ثم قورنت الوظائف والاختبارات بالنسخة الحالية عند اختلاف تاريخ الدمج. تكافؤ الوظيفة لا يضمن تطابق الملفات حرفيًا.

## نتائج الطلبات

| الطلب ورأسه | النتيجة | الدليل |
| --- | --- | --- |
| [#148](https://github.com/ahmedahmed1223/Madar-NRSC/pull/148) عند `0462fc93` | استُعيد في `381667d7` | رأس الطلب يضم تغيير `1412bd3f` ودمجًا لاحقًا. أعاد `git diff --stat 1c448ce2...0462fc93` ثلاثة ملفات و65 إضافة وأربعة أسطر محذوفة. أُضيف تحقق في ملف رابع على مستوى الخادم لتغطية قيم القدرة. |
| [#140](https://github.com/ahmedahmed1223/Madar-NRSC/pull/140) عند `0e980a0b` | استُعيد في `59a2a33a` | نُقلت تغييرات سبعة ملفات، تشمل تفضيلات الاستديو وطريقة إعداد جسر التخزين واختبارين. بقيت إضافات 7.10 في الملفات المشتركة. |
| [#153](https://github.com/ahmedahmed1223/Madar-NRSC/pull/153) عند `12090cc0` | موجود عبر `6059ef51` | من ملفات الطلب الستة عشر، تطابق 13 عند المقارنة بدمج الخدمة. احتفظ `aiUsageExportSchedule.ts` بتنظيف صادرات CSV، وتضمن `app.ts` تغييرات متزامنة للمحادثة، وزاد `ai-provider-catalog.spec.ts` اختبار حفظ سياسة الخدمة وإعادة قراءتها. نجح الاختبار على النسخة الحالية. |
| [#139](https://github.com/ahmedahmed1223/Madar-NRSC/pull/139) عند `faf4543e` | مقترح تصميم فقط | [وثيقة الجسر](https://github.com/ahmedahmed1223/Madar-NRSC/blob/faf4543ecebd3d9827a5c93865979eed6dff7b26/docs/MADAR-STATION-DISPLAY-BRIDGE.md) هي التغيير الوحيد. تشمل الفكرة فصل جسر التخزين عن اقتران أجهزة العرض وإدارة كل جهاز وإلغاء ربطه وحزم تثبيت موقّعة. لم يتضمن الطلب تنفيذًا أو اختبارًا لنقل الوسائط عبر NDI أو SRT أو RTP أو AirPlay. |

### ما تغيّر في الأرشيف

يعرض `MediaArchive` زر الإنجازات لحساب يعلن الدعم. عند `false` تظهر حالة التعطيل، وعند غياب الحقل تظهر حالة عدم توفر الميزة في النسخة المتصلة. لا يُرسل طلب إنجازات في الحالتين. تظهر الأصفار عند نجاح قراءة نتيجة فارغة. عند رفض الوصول برمز 403 تختفي الأعداد السابقة. يرتبط عرض النتيجة بالمستخدم والربط والقدرة، وتبقى معاينة `BoundPreview` وروابط توقيت النص المفرغ من 7.10.

يتحقق `archiveAchievements.test.ts` من مرور القيم الثلاث للقدرة في ردود المصدر المصطنع. يختبر `archive-achievements.spec.ts` عرض إنجازات المستخدم والفترة والمعاينة وحالات الدعم والرفض.

### ما تغيّر في الاستديو والتخزين

يحفظ `useStudioDisplayProfile` نمط العرض وحجم الخط منفصلين للشاشة المركزية والشاشة الثانية ضمن الحساب وقاعدة البيانات. يحتفظ كل تبويب باختياره عبر إعادة التحميل، ويمكن تشغيل العرض مؤقتًا عند تعذّر الحفظ. ظلّ صوت تعليمات المخرج محصورًا بحساب المذيع كما في `a31338c0`. غطّى اختبار المتصفح تبويبين وتبديل القاعدة وتعذر التخزين دون أوامر بث.

تُظهر إعدادات جسر التخزين أمثلة ثابتة لـ PowerShell وBash مع عنوان HTTPS وإدخال رمز الربط على حدة. فحص الاختبار محتوى التعليمات فقط. لم يُثبَّت جسر ولم يُختبر جهاز ميداني.

## مراجعة شجرة madar-ai-workspace-78

رأس `codex/7-8-operational-completion` عند `1df7a2af` سلف لنقطة المقارنة. قُرئت خمسة ملفات معدلة وملفان غير متتبعين دون الكتابة فيها.

- اقترحت تغييرات `AiProviderCatalog.tsx` و`aiCredentialVault.ts` و`aiProviderCatalogRouter.ts` واختبارَي الخزنة والمسارات إضافة نطاق `workspace` لخدمة `copilot`. يحدد `permittedChatRoutes` في `remoteChat.ts` المسار من صلاحيات المستخدم والمشروع في الأخبار والبرامج. قارئ 7.10 لا يقبل النطاق المقترح. تُركت صلاحيات الحسابات ومخطط الخزنة دون تغيير.
- تضمّن `chatGeneration.ts` و`aiWorkspaceChatGeneration.test.ts` مسارًا بديلًا لمزوّدين. يغطي تنفيذ `e27d27ee` الحالي ستة مزوّدين عبر `providerStream.ts` و`remoteChat.ts` و`attemptGateway.ts`. اختبارات النسخة الحالية تشمل تجزئة النص العربي وإلغاء البث ومنع ترديد بيانات الاعتماد.
- استُعيدت حالتان في `tests/server/aiWorkspaceProviderStream.test.ts` بمصدر مصطنع. تتحقق الأولى من وجهة OpenRouter وثبات الموجّه وطلب معلومات الاستهلاك وتسجيل التكلفة المعلنة مرة واحدة. تتحقق الثانية من تسجيل التكلفة مجهولة عند غياب الاستهلاك دون افتراض صفر أو إرسال طلب آخر. حافظنا على سياسة المحاسبة الحالية دون نقل المسار البديل.

## مقارنة الفروع ذات الصلة

تُختصر بادئتا `codex/` و`origin/codex/` في الجدول.

| الفروع | ما وجدته المراجعة |
| --- | --- |
| `ai-studios` و`ai-workspace-78-foundation` و`ai-workspace-78` و`ai-workspace-project-memory` و`madar-ai-control` و`workspace-provider-chat` و`ai-settings-78` وفروع `post79` للوكلاء والمعرفة والاسترجاع | رؤوسها ضمن أسلاف نقطة المقارنة. تظهر رقعتا `post79-chat-continuity` و`post79-prompt-approval` مكافئتين عبر `git cherry`، وتقابلهما `a1a94cab` و`6b897bf8`. |
| فروع `madar75-ai-` للميزانية وإدارة الاستخدام والزمن والنتائج والتصدير وPDF، و`madar75-episode-research` | توجد الوظائف في مراجعات التسعير والحصص وتقارير الاستخدام وتصديرها والبحث للحلقة، ومنها `6fcbac66` و`e2ee26df` و`69854c38` و`ee6e7772` و`e943f0ba`. |
| `madar75-gateway-multi` و`madar75-vault-probe` | تطوّر فحص الاتصال إلى `ProviderConnectionCheck` متعدد المزوّدين في سلسلة `2db8aa80` و`600a379f` و`6ab6aa23`. لا حاجة إلى إعادة واجهة الاتصال القديمة. |
| `mediadb-madar-archive-v1` و`archive-workspace` و`archive-storage-browse` و`mashhad-archive-achievements-in-madar` | البحث والفرز والتصفية ومرفقات التحرير موجودة عبر `621a15b6` و`a73e4e1b` و`e93e8285`. وصلت الإنجازات عبر `d5411406` و`83fffb4e`، واستُعيدت حالات توفرها في #148. |
| `workspace2-archive-connector-diagnostics` و`workspace2-archive-cues` و`workspace2-scoped-archive-peek` | توجد الإضافات الخاصة بتشخيص الاتصال ومعاينة الأرشيف محدودة النطاق. بقي اختبار التوقيت، وتستعمل الواجهة `BoundPreview` الأحدث. |
| `7-9-newsroom` و`graphics-operator-notice` | الرأسان `77cd4e77` و`4e2ca7f5` ضمن الأسلاف. |
| `cg-exit-timer-feedback` و`cg-urgent-air-status` و`cg-task-management` و`graphics-bulk-selection` و`graphics-responsive` و`clarify-graphics-play-selection` | وُجدت وظائف التحديد والتشغيل والحالة والمؤقّت ومراجعة المهام في `CgUrgents` و`CgUrgentPlayback` و`CgUrgentOnAir` و`CgUrgentExitTimer` و`CgWorkReview`، ومنها تعديلات `00313cfe` و`a7d6599e` و`40d04841`. المقارنة هنا للشفرة فقط. |

## التحقق المحلي

- نجحت أوامر `npm run build` و`npm run check:bundles` و`npm run lint` مع فحص TypeScript الصارم.
- نجحت 44 حالة في 11 ملفًا باستخدام SQLite والبيانات المصطنعة. تجاوز المشغّل اختبار PostgreSQL في `aiWorkspaceGeneration.test.ts` لعدم ضبط `POSTGRES_TEST_URL`.
- نجحت أربع حالات Chromium معزولة. شملت حالتين للأرشيف وواحدة للاستديو وواحدة لسياسة الخدمة. لم تُستعمل حسابات حقيقية أو مفاتيح مزوّدين أو اتصالات محطة.

لإعادة الاختبارات المحددة من جذر المشروع في بيئة الاختبار المعزولة

```sh
npm test -- tests/server/archiveAchievements.test.ts tests/server/mediaArchiveRouter.test.ts tests/server/mediaArchiveIntegration.test.ts tests/shared/mediaArchiveSearch.test.ts tests/airDisplay.test.ts tests/client/storageBridgeSetup.test.ts tests/server/aiServicePreferences.test.ts tests/server/aiWorkspaceProviderStream.test.ts tests/server/aiCredentialVault.test.ts tests/server/aiProviderCatalogRoutes.test.ts tests/server/aiWorkspaceGeneration.test.ts
node tests/e2e/run-isolated.mjs tests/e2e/archive-achievements.spec.ts tests/e2e/studio-display-profiles.spec.ts
node tests/e2e/run-isolated.mjs tests/e2e/ai-provider-catalog.spec.ts -g "admin saves and reloads AI service policy"
```
