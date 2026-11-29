/**
 * Labels for the score keys the API's result carries.
 *
 * These are the labels the reviewer result screen has used since ARENA-003, moved here so the
 * participant profile does not restate them; no wording changed. They name the API's own keys —
 * the numbers, the stage, the ladder level and the distress source all come from the result
 * payload. Contract 0.7.0-draft sends a participant no label for those keys (the version payload is
 * reviewer-only), which is reported as a gap on the PR; when the contract carries the labels these
 * two maps are deleted and the API's own text is rendered.
 */
export const DIMENSION_LABELS: Record<string, string> = {
  salience: "البروز",
  mood: "المزاج",
  conflict: "التعارض",
  tolerance: "التحمل",
  relapse: "الانتكاس",
  withdrawal: "الانسحاب",
  psych: "النفسي",
  rel: "العلاقات",
  func: "الوظيفي",
  exec: "التنفيذي",
};

export const DISTRESS_LABELS: Record<string, string> = {
  moral: "التعارض الأخلاقي",
  mixed: "مختلط",
  dys: "اختلال التنظيم",
  none: "غير محدد",
};

/** The six severity dimensions and the four impact domains, in the engine's order. */
export const SEVERITY_AXES = ["salience", "mood", "conflict", "tolerance", "relapse", "withdrawal"];
export const IMPACT_AXES = ["psych", "rel", "func", "exec"];
