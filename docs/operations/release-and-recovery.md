# الإصدار والنشر والاسترجاع (مسودة)

أُنشئ: 2026-11-19 (جلسة Claude Code الأولى) · الحالة: مسودة محلية، لم يُنفَّذ منها شيء على السيرفر · المرجع: D21، `code-and-canvas-hosting.md`

كل خطوة تمس السيرفر (اتصال، إنشاء مسار أو شبكة، NPM، DNS، نشر، migration، استرجاع) تنتظر موافقة صريحة من أحمد على **الإجراء المحدد**. الموافقة على خطوة لا تشمل غيرها.

## 1. المسار من الكود إلى السيرفر

```
فرع feat/NNN-*  ──PR──>  تشغيل محلي كامل (scripts/ci/local-verify.sh) + مراجعة GPT على head SHA  ──دمج──>  main
main  ──[قرار المالك: release.yml يدوي أو طريقة بناء تانية]──>  ghcr.io/<owner>/masaha/masaha-{api,web}:sha-<7>   (صورة ثابتة + digest)
[موافقة أحمد على: النسخة sha-<7> + الوقت]  ──>  على السيرفر: scripts/ops/deploy.sh sha-<7>
```

- النسخة القابلة للنشر = وسم `sha-<7>` من `main` (أو `vX.Y.Z` لاحقاً). `latest` مرفوض في `deploy.sh`.
- `release.yml` يبني ويدفع الصور فقط، ومن 2026-11-29 (D52) بيتشغّل يدوي بس، ومفيش صور بتتبني تلقائي عند الدمج. لا يوجد workflow ينشر على السيرفر، عمداً.
- **قبل أي إصدار (D52):** التشغيل المحلي ما بيغطيش دول، ولازم ينجحوا على جهاز فيه Docker على نفس الـ commit قبل النشر:
  1. `scripts/ci/docker-checks.sh` كله: بناء صورة api وتلات صور web (api، والمراجعة mock، والمشاركين بالواجهة مفعّلة)، والـ stack الكامل من الصور (`test_fullstack_images.sh`)، والنشر الأول بـ `deploy.sh` و`compose.yaml` (`test_compose_first_deploy.sh`)، وإن واجهة المشارك قرار وقت البناء (`test_web_image_participant_surface.sh` ورفض بناء mock بالواجهة)، وصورة المراجعة في متصفح من غير واجهة المشارك (`run_review_surface_e2e.sh`)، وهيدرز الأمان على صور الويب (`test_web_image_headers.sh`)، وproxy الويب (`test_web_image_proxy.sh`)، و`participant-api.spec.ts` على الـ API الحقيقي وصورة المشاركين المبنية، والـ migration من صورة api (`test_migration_image.sh`)، ونص nginx في `test_shared_early_refusal.sh`.
  2. الـ drift: `pnpm --filter api exec prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url "$SHADOW_DATABASE_URL" --exit-code` على قاعدة shadow منفصلة.
- ملفات التشغيل: `deploy/compose.yaml` و`deploy/env.example` و`scripts/ops/`.

## 2. ترتيب النشر (`scripts/ops/deploy.sh`)

1. تثبيت `MASAHA_VERSION` في `.env` (يرفض الوسوم المتغيرة).
2. سحب صور api وweb وmigrate لهذه النسخة. فشل السحب يعيد `.env` كما كان.
3. نسخة احتياطية `pre-<version>`.
4. `prisma migrate deploy` كخدمة منفصلة (`migrate`). فشلها يوقف النشر قبل إعادة تشغيل التطبيق ويعيد `.env`.
5. `up -d` ثم انتظار health لكل الخدمات، والتأكد من عدم نشر أي منفذ على الـ host.
6. تسجيل السطر في `releases.log`: الوقت، النسخة، السابقة.

مختبر محلياً بـ `tests/ops/test_deploy_rollback.sh` (docker وهمي، بلا سيرفر).

## 3. سياسة الـ migrations

- إضافية أولاً (additive-first): عمود أو جدول جديد يُضاف دون كسر النسخة السابقة. الحذف أو إعادة التسمية على إصدارين: (أ) إضافة الجديد والكتابة للاثنين، (ب) بعد استقرار النشر، حذف القديم في إصدار لاحق.
- كل migration تمر في CI على قاعدة فارغة، مع فحص انحراف المخطط عن ملفات الـ migrations.
- لا migration تُكتب يدوياً على السيرفر. لا `migrate dev` ولا `db push` خارج جهاز المطوّر.
- ملفات `schema.prisma` و`prisma/migrations/` لها مالك واحد في كل لحظة (`docs/delivery/ownership.md`).
- قبل أي migration تمس بيانات سريرية: مراجعة صريحة في الـ PR لأثرها على التشفير وعلى الحذف بالمعرّف العشوائي.

## 4. الفحوص الصحية (health)

| الخدمة | المسار | المعنى |
| --- | --- | --- |
| api | `GET /api/health/live` | العملية تعمل. لا يلمس القاعدة |
| api | `GET /api/health/ready` | القاعدة متاحة، وآخر migration مطبقة تطابق ما تتوقعه النسخة. يرجع `version` |
| web | `GET /healthz` | الخادم يعمل. يرجع `version` |
| db | `pg_isready` | داخل الشبكة الداخلية فقط |

لا تكشف مسارات الصحة أي بيانات أو أسرار. تفاصيلها في العقد `contracts/openapi/masaha-v0.yaml`.

## 5. النسخ الاحتياطي والاسترجاع

- `scripts/ops/backup.sh [label]`: `pg_dump` بصيغة custom لقاعدة masaha وحدها، مع ملف `.sha256`، في `/opt/codeandcanvas/backups/masaha` بصلاحية 700. حذف ما يتجاوز `BACKUP_RETENTION_DAYS`.
- `scripts/ops/restore.sh <file>`: الوضع الافتراضي آمن: يتحقق من البصمة، يسترجع إلى قاعدة مؤقتة `masaha_restore_check`، يفحص الجداول وآخر migration، ثم يحذفها. لا يلمس قاعدة الإنتاج.
- الاسترجاع إلى الإنتاج يحتاج `--into-production --i-have-owner-approval`، بعد إيقاف التطبيق، وبموافقة أحمد على هذا الإجراء. السكربت ما بيكتبش على قاعدة الإنتاج مباشرة: بيسترجع في قاعدة منفصلة `masaha_restore_stage`، وبعدين بيشغّل **بوابة الاسترجاع** (العقد 0.15.1-draft، D50/D51): `node dist/cli/apply-deletions.js --fence` بيقفل الكتابة القديمة على سجل الحذف اللي خارج السيرفر، ويقرا السجل كله ويتأكد من التسلسل، ويطبّق كل عمليات الحذف بنفس كود الـ API، ويتأكد إن مفيش حاجة من الحسابات المحذوفة رجعت. لو عدّت، بيبدّل القواعد (القاعدة القديمة بتفضل باسم `masaha_pre_restore_<الوقت>`)، ويعيد صلاحيات المستخدمين (`db_roles.sh`)، ويشغّل الـ API، والـ API بيعمل مصالحة تانية قبل ما يستقبل طلبات.
- الاسترجاع للإنتاج بياخد قفل الصيانة نفسه اللي بياخده `deploy.sh` و`rollback.sh` (`$APP_DIR/.ops.lock`) لحد ما التبديل يخلص، وبيرفض لو مش قادر يعرف حالة الحاويات، وتغيير الاسم بيتم في transaction واحدة (يا الاتنين يا ولا واحد). والجداول المسترجعة بتبقى ملك `masaha_migrator` زي الإنتاج، والـ runtime ليه DML بس.
- من غير مخزن خارج السيرفر، مفيش حاجة على السيرفر تثبت إن الحذف عمره ما اتعمل (أي نسخة قبل أول حذف سجلها فاضي، والإضافة في المخزن ممكن تتم قبل ما الـ API يكتب السجل المحلي). فالبوابة بترفض إلا بقرار المالك المسجّل `--deletion-never-enabled` (بيتكتب في `restore-decisions.log`)، وحتى معاه بترفض لو فيه أي دليل على حذف: سجل في النسخة أو في القاعدة الحية، أو `MASAHA_DELETION_JOURNAL` متظبط. والـ API لازم يكون واقف أو مش موجود (مش شغال ولا متوقف مؤقتاً ولا بيعيد التشغيل)، ولو القاعدة الحية ضاعت خالص، النسخة المتراجعة بتتنقل مكانها بس.
- البوابة **بترفض** والإنتاج ما يتلمسش لو السجل ما اتقراش، أو التسلسل مكسور، أو فضل أي صف لحساب محذوف، أو لو النسخة فيها عمليات حذف والمكان اللي خارج السيرفر مش متظبط. وساعتها الاستمرار محتاج قرار مسجّل من المالك. الوضع الآمن (من غير `--into-production`) بيشغّل البوابة على القاعدة المؤقتة من غير ما يقفل الكتابة القديمة.
- مختبرة بـ `tests/ops/test_restore_gate.sh` (في CI مع مهمة الـ migrations) على عنقود مؤقت، ومعاها مخزن ملف للاختبار بس (`MASAHA_TEST_LEDGER_FILE`، مرفوض بره NODE_ENV=test).
- مفتاح التشفير على مستوى الحقل يُحفظ منفصلاً عن النسخ الاحتياطية.
- مختبر محلياً بـ `tests/ops/test_backup_restore.sh` على عنقود PostgreSQL مؤقت معزول.

مفتوح قبل أول نشر (القسم 7 في وثيقة الاستضافة): الجدول (مقترح يومي عبر cron للمستخدم المسؤول عن النشر)، مدة الاحتفاظ، نسخة خارج السيرفر، واختبار استرجاع دوري (مقترح شهري بـ `restore.sh` الآمن).

## 6. الرجوع عن نسخة (`scripts/ops/rollback.sh`)

- يعيد api وweb إلى النسخة السابقة في `releases.log` أو نسخة محددة، ويفحص الصحة، ويسجل السطر.
- لا يلمس القاعدة: النسخة N-1 يجب أن تعمل على مخطط N، وهذا ما تضمنه سياسة القسم 3.
- استرجاع القاعدة الملاذ الأخير، بإجراء منفصل وموافقة منفصلة (القسم 5).
- محفزات الرجوع: فشل health بعد النشر، أخطاء 5xx متكررة، خلل في وضع المراجع أو الدعوات يمنع اختبار القبول.

## 7. قبل أول نشر

راجع `docs/operations/server-check-request.md` للفحوص المطلوب إذنها، وD24 (الـ subdomain)، وD27 (مسار الـ API).

## Changing a consent text (e.g. the participant privacy notice)

- **Before the first deploy** (no published database exists anywhere): edit
  `packages/assessment/src/consent-seed.ts` with a NEW `textVersion`; `version-seed` publishes
  `assessment-v0` with it on the first deploy (`scripts/ops/deploy.sh` runs it after the
migrations and stops the deploy if it refuses). This is how D39 + D41 shipped (2026-11-28.1).
- **After the first deploy:** never edit the seed for this — `version-seed` refuses a changed
  `assessment-v0` (a published version is immutable). Instead, from the admin console: create a
  draft from the active version, replace the consent with a NEW `textVersion` (validation rejects
  a changed text under an old `textVersion`), approve, publish. Every participant is asked to
  accept the new wording once (409 `CONSENT_VERSION_STALE` until then); attempts already started
  keep the version they were pinned to (D25). Covered by the integration test "re-opens the gate
  when the notice's text version changes".

## Participant-launch gate (before `NEXT_PUBLIC_PARTICIPANT_SURFACE=on` anywhere real)

The notice promises deletion of unregistered answers after 30 days (D41), so the participant
surface may not open until ALL of these are true and recorded in the release report:
1. The daily purge schedule (`scripts/ops/guest_purge.sh`, cron or systemd timer as `deploy`) is
   installed on the server — a server action approved by the owner.
2. One run started BY the installed schedule completed on that server: its log shows
   `guest purge done` preceded by the CLI's result line `guest purge (cutoff …): N account(s), …
   deleted`. Zero deletions is valid evidence on a fresh database (no audit row is written then);
   when the run deleted guest data, the matching audit row must exist. A run that printed
   `guest purge: another run holds the lock; nothing deleted` does not count.
3. The mail relay is configured and verified (D38), since registration needs it.
4. The consultant's review gate for participant content is passed (decision log).

## 6. مفتاح تشفير الحقول (ARENA-012b)

- الإيميل والاسم والموبايل للحسابات، وإيميل الدعوة، وإيميل التسجيل المعلّق بيتخزنوا مشفّرين بـ AES-256-GCM (`apps/api/src/common/field-crypto.ts`). المفتاح في `field_encryption_key` في مجلد الأسرار: base64 لـ 32 بايت عشوائي (`head -c 32 /dev/urandom | base64`)، وفي الإنتاج الـ API مش بيشتغل من غيره.
- **المفتاح لازم يتحفظ نسخة منه بعيد عن النسخ الاحتياطية للقاعدة.** من غيره الإيميلات والأسماء مش هتتقري تاني والدخول بالإيميل هيقف؛ ولو اتسرّب مع نسخة من القاعدة البيانات دي تتقري. نفس المفتاح لازم يفضل مع أي نسخة احتياطية هتسترجعها.
- كمان نص تعليقات المراجعة (`clinical.review_comment.body`) وملاحظة الاعتماد (`clinical.content_approval.note`) بيتشفّروا، لأنهم نص حر ممكن يحمل بيانات تعرّف بحد.
- التشفير لمرة واحدة: أول تشغيل بعد الـ migration `0014` بيشفّر كل القيم الموجودة قبل ما الـ API يستقبل طلبات (أو يدوي بـ `node dist/cli/encrypt-fields.js`، بيطبع الأعداد بس)، ويسجّل الحالة في `identity.field_encryption` مع قيمة فحص مشفّرة بالمفتاح. أي تشغيل بعد كده بمفتاح غلط بيرفض يبدأ بدل ما يشفّر فوق التشفير.
- الـ migration `0014` اتجاه واحد (`scripts/ops/one-way-migrations`): `rollback.sh` بيرفض الرجوع لنسخة أقدم منها، لأن النسخة القديمة مش بتعرف تقرا القيم المشفّرة.
- الاسترجاع: `restore.sh` بيرفض، قبل البوابة وقبل التبديل والقاعدة الحية ما تتلمسش: (1) نسخة احتياطية مخططها أقدم من النسخة الشغالة (ناقصها migration)، أو أحدث منها (فيها migration النسخة دي ما تعرفهاش) — الحل: استرجعها بالنسخة اللي اتاخدت منها؛ (2) نسخة متشفّرة بمفتاح غير `FIELD_ENCRYPTION_KEY` اللي على السيرفر (`dist/cli/check-field-key.js` على النسخة المعزولة).
- إنشاء المالك (`owner-create`) قبل أول تشغيل للـ API بيسجّل حالة التشفير الأول، فالـ API لما يقوم ما يشفّرش بياناته تاني؛ وبمفتاح مختلف بيرفض قبل ما يكتب حاجة.
- تغيير المفتاح: الشكل فيه رقم نسخة (`v1:`) عشان مفتاح جديد يبقى `v2` وكل قيمة تتشفّر تاني؛ والبحث بالإيميل معمول بمفتاح مشتق من نفس المفتاح فلازم يتحسب تاني معاه. ده مش متعمل لسه، وأي تغيير للمفتاح محتاج PR وموافقة المالك.

