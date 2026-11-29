# ARENA-001 — الهوية والدعوات والموافقات والصلاحيات ووضع المراجع (الخادم)

الحالة: **جاهز للإرسال بعد اعتماد أحمد للمخطط (بوابة المرحلة 4)**. لا يبدأ قبلها.
الفرع: `feat/001-identity-invites-review` · الـ PR إلى `main` · لا دفع مباشر إلى `main`.
يعتمد على: ARENA-000 (هيكل الـ monorepo، ينفّذه Arena، D28). **قبل البدء:** PR العقد `contract/001-roles-invites` (يجهّزه Claude Code) مدموج. التالي: ARENA-002 (محرك التقييم والنتيجة وأسباب التوصيات و`pathwayState`).

## اقرأ أولاً

`docs/product-blueprint.md` (الأدوار، الخصائص 1 و3) · `docs/data-model.md` (الكيانات، القسمان 4 و5) · `contracts/openapi/masaha-v0.yaml` · `docs/delivery/acceptance/AT-01.md` · `docs/delivery/ownership.md` · `docs/operations/release-and-recovery.md` القسمان 3 و4.

## النطاق

1. **مخطط Prisma** بمخططين: `identity` و`clinical`. في identity: Account، Invite (بصمة الرمز فقط)، Consent، RoleGrant، Session. في clinical: AssessmentVersion (تحميل `data/assessment-v0.json` كما هو، معرّف `assessment-v0`، حالة published، بصمة المحتوى)، AssessmentAttempt، ReviewComment. لا يحمل أي جدول في clinical بريداً أو اسماً؛ الربط بمعرّف عشوائي.
2. **migration** أولى إضافية، ومقطع seed للحالات الافتراضية الأربع ودعوة مدير تجريبية. لا بيانات حقيقية.
3. **endpoints** حسب العقد: `/health/*`، `/invites/*`، `/auth/*`، `/me`، `/consents*`، `/admin/invites*`، `/review/mock-cases` و`POST .../attempts`، `/review/comments`. و`POST /admin/approvals` كحارس صلاحية فقط (يرفض من لا يملك `content.approve`، ولا منطق اعتماد بعد).
4. **الصلاحيات**: guard في NestJS على مستوى الصلاحية لا الدور. reviewer → `review.comment` فقط. clinical_approver → `content.approve`. admin → `content.publish` و`invite.manage` (يدعو reviewer فقط). owner → `role.grant.clinical` (الوحيد الذي يدعو clinical_approver أو admin)، ويُنشأ بأمر CLI `pnpm --filter api owner:create` لا عبر الواجهة. لا صلاحية تُشتق من أخرى. التفاصيل: `docs/data-model.md` §7.
4-ب. **الدعوة**: مربوطة بالبريد المدعو، تُستهلك ذرياً مرة واحدة، و410 للمنتهية أو المستعملة. **نطاق القراءة**: المراجع يرى محاولاته وتعليقاته فقط (404 لغيرها).
5. **تثبيت الإصدار**: المحاولة تأخذ الإصدار المنشور لحظة إنشائها، والحقل غير قابل للتعديل (قيد في القاعدة وفي الخدمة). التعليق يشتق `assessmentVersionId` من المحاولة ويتحقق أن `itemKey` موجود في ذلك الإصدار.
6. **الأمان**: كلمات المرور argon2id، rate limit على الدخول وقبول الدعوة، كوكي جلسة HttpOnly Secure SameSite=Lax، CSRF للطلبات المعدِّلة، أخطاء RFC 9457، AuditLog لإصدار الدعوة وقبولها والدخول والتعليق.
7. **الأسرار**: قراءة `*_FILE` في entrypoint (مثل `DATABASE_URL_FILE`) قبل تشغيل Prisma وNest. لا قيم في الكود.
8. **Dockerfile** للـ api (multi-stage، مستخدم غير root، `HEALTHCHECK` غير مطلوب لأن Compose يعرّفه) يعمل مع `deploy/compose.yaml` كما هو.

## خارج النطاق

حساب الدرجات والقواعد ونتيجة المحاولة (ARENA-002) · أي واجهة (ARENA-003) · الجوال · أي اتصال بالسيرفر · تعديل العقد (اطلبه من Claude Code بـ PR منفصل).

## الملكية أثناء التذكرة

المخطط والـ migrations مع Arena على هذا الفرع حتى الدمج. العقد للقراءة فقط.

## الاختبارات المطلوبة (تمر في CI)

- وحدة: guard الصلاحيات (مصفوفة دور × صلاحية)، تثبيت الإصدار، اشتقاق الإصدار في التعليق، بصمة رمز الدعوة.
- تكامل على PostgreSQL حقيقي في CI: كل الفحوص السلبية في AT-01 الخاصة بالخادم (410، 401، 403، 422، تجاهل الإصدار من العميل، ثبات الإصدار بعد نشر إصدار جديد).
- `prisma migrate deploy` على قاعدة فارغة، وفحص عدم انحراف المخطط بقاعدة shadow **منفصلة** (job `migrations` في CI يتفعّل تلقائياً مع أول migration).
- اختبار تزامن: طلبان لقبول نفس الدعوة، واحد فقط ينجح.
- فحص أن جداول clinical بلا أعمدة email أو name أو phone.

## تعريف الإنجاز

CI أخضر · وصف الـ PR يذكر: التذكرة، head SHA، الـ migrations المضافة، نتائج الاختبارات · لا أسرار (gitleaks) · مراجعة GPT على الـ head نفسه · دمج يقوم به Claude Code.
