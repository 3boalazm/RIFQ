# ملكية الملفات الحساسة للتعارض

قاعدة: مالك واحد في كل لحظة لكل مجموعة أدناه. غير المالك يفتح طلب تغيير (issue أو تعليق في الـ PR) ولا يعدّل الملف. نقل الملكية يُسجَّل هنا بسطر جديد في السجل قبل بدء العمل.

| المجموعة | المسارات | المالك الحالي | منذ |
| --- | --- | --- | --- |
| عقد الـ API | `contracts/openapi/**` | Claude Code Desktop | 2026-11-19 |
| مخطط البيانات | `apps/api/prisma/schema.prisma` | **Arena** (من ARENA-000 حتى إشعار آخر) | 2026-11-19 |
| الـ migrations | `apps/api/prisma/migrations/**` | **Arena** | 2026-11-19 |
| بذرة التقييم | `data/assessment-*.json` | Claude Code Desktop. المضمون السريري للاستشاري | 2026-11-19 |
| التشغيل | `deploy/**`، `scripts/ops/**`، `.github/workflows/**` | Claude Code Desktop | 2026-11-19 |

خطة النقل المقترحة عند إطلاق ARENA-001: المخطط والـ migrations تنتقل إلى Arena على الفرع `feat/001-identity-invites-review` حتى دمجه، ثم تعود. العقد يبقى مع Claude Code؛ أي تعديل يطلبه Arena أو Lovable يمر بـ PR منفصل على العقد يُدمج أولاً.

## السجل

| التاريخ | المجموعة | من | إلى | السبب |
| --- | --- | --- | --- | --- |
| 2026-11-19 | الكل | — | Claude Code Desktop | بداية المستودع |
| 2026-11-19 | المخطط والـ migrations | Claude Code Desktop | Arena | إرسال ARENA-MASTER (D28) |
