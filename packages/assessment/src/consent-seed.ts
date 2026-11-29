/** Consent texts required by the review build. Clinical wording stays provisional and unapproved. */
export const CONSENT_TEXTS = [
  {
    consentKey: "mock_data_notice",
    textVersion: "2026-11-19.1",
    title: "بيانات افتراضية فقط",
    body: "هذه نسخة مراجعة مغلقة. كل الحالات المعروضة مختلقة للعرض، ولا تُدخل بيانات حقيقية عنك أو عن أي شخص آخر.",
    required: true,
  },
  {
    consentKey: "reviewer_terms",
    textVersion: "2026-11-19.1",
    title: "شروط المراجعة",
    body: "المحتوى السريري المعروض تجريبي وغير معتمد. تعليقاتك تُحفظ مع مفتاح العنصر وإصدار التقييم ولا تغيّر حالة أي اعتماد.",
    required: true,
  },
  {
    consentKey: "clinical_review_terms",
    textVersion: "2026-11-19.1",
    title: "شروط المراجعة السريرية",
    body: "وصولك يشمل تعليقات المراجعين كاملة. الاعتماد السريري لعنصر واحد ينفصل عن النشر، وأي تعديل على العنصر يُسقط اعتماده.",
    required: true,
  },
  {
    consentKey: "admin_terms",
    textVersion: "2026-11-19.1",
    title: "شروط الإدارة",
    body: "دورك يشمل إدارة الدعوات. لا ترى محتوى محاولات المراجعين، والدعوة الصادرة ترتبط بالبريد المدعو فقط.",
    required: true,
  },
  {
    consentKey: "participant_privacy_notice",
    // D39 + D41 (owner, 2026-11-24 and 2026-11-26): registration line, 30-day deletion line and
    // the data contact. A new textVersion, so every participant accepts the new wording once.
    textVersion: "2026-11-28.1",
    title: "إشعار الخصوصية",
    body: "قبل أن تبدأ:\n- هذه أداة تقييم ذاتي تجريبية للبالغين، ونتيجتها ليست تشخيصاً طبياً. البنود والنصوص ما زالت قيد مراجعة مختصين.\n- نحفظ إجاباتك ونتيجتك مرتبطة بمعرّف عشوائي، ومفصولة عن بيانات حسابك (الاسم والبريد).\n- لا نسألك عن أسماء مواقع ولا عن وصف للمحتوى، ولا نستخدم إعلانات أو أدوات تتبع لأطراف أخرى.\n- لا تظهر إجاباتك لأي مستخدم آخر داخل الأداة.\n- إذا أشار التقييم إلى الحاجة لدعم مختص، تتضمن النتيجة توجيهاً للتواصل مع مختص ولا تتضمن خطة ذاتية.\n- تجيب دون إنشاء حساب. لعرض النتيجة تسجّل بريدك الإلكتروني وكلمة سر، ونرسل لك رمز تأكيد من بريد Code & Canvas.\n- إذا لم تسجّل خلال 30 يوماً تُحذف إجاباتك.\n- للاستفسار عن بياناتك أو طلب حذفها: admin@codeandcanvas.net",
    required: true,
  },
] as const;
