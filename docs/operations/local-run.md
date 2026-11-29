# مسودة التشغيل المحلي

أُنشئ: 2026-11-19 · الحالة: مسودة. الجزء الخاص بالتطبيق يُفعَّل بعد اعتماد المرحلة 4 وإنشاء الـ monorepo.

## 1. المتاح الآن (بلا كود منتج)

```bash
# فحوص التشغيل المعزولة — لا سيرفر، لا شبكة، لا بيانات حقيقية
python3 -I tests/ops/test_compose_isolation.py   # يحتاج docker compose فقط (بلا daemon)
tests/ops/test_backup_restore.sh                 # يحتاج ثنائيات PostgreSQL 16 محلياً
tests/ops/test_deploy_rollback.sh                # docker وهمي
shellcheck -x scripts/ops/*.sh tests/ops/*.sh
```

نتائج هذه الجلسة (2026-11-19، بيئة Linux معزولة): الأربعة ناجحة. لم تُشغَّل حاويات فعلية لأن سجل Docker Hub محجوب في بيئة الجلسة؛ الحاويات تُختبر في CI.

## 2. بعد إنشاء الـ monorepo (مقترح، يثبَّت في المواصفات)

```
apps/web        Next.js (الويب المغلق، RTL، عربي)
apps/api        NestJS + Prisma (identity / clinical schemas)
apps/mobile     React Native (بالتوازي، D22)
packages/contracts   أنواع مولّدة من contracts/openapi
packages/assessment  محرك التقييم المشترك (يقرأ AssessmentVersion)
packages/mocks       الحالات الافتراضية الأربع من data/assessment-v0.json
```

```bash
docker compose -f deploy/compose.dev.yaml up -d      # PostgreSQL على 127.0.0.1:55432 فقط
cp apps/api/.env.example apps/api/.env               # قيم تطوير فقط
pnpm install
pnpm --filter api exec prisma migrate dev
pnpm --filter api seed:mock                          # الحالات الافتراضية والدعوات التجريبية فقط
pnpm dev                                             # web :3000، api :3001
```

قواعد:
- بيانات افتراضية فقط محلياً وفي CI وفي نسخة المراجعة.
- `compose.dev.yaml` منفصل تماماً عن `compose.yaml` (اسم مشروع مختلف `masaha-dev`، وقاعدة باسم مختلف).
- الواجهة تبدأ على mocks من العقد (MSW) ثم الـ API المحلي، ولا تتصل بأي سيرفر.
