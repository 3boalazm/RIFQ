/** Types for the versioned assessment data (data/assessment-v0.json) and its outputs. */

/**
 * Clinical wording is a single string, or a `{m, f}` pair the server resolves with the attempt's
 * `sex` so the client always receives one string (contract `AttemptItemBase.text`).
 */
export type Wording = string | { m?: string; f?: string };

export interface SeverityDimension {
  key: string;
  title: string;
  items: string[];
}

export interface ImpactDomain {
  key: string;
  title: string;
  items: string[];
}

export interface RuleDefinition {
  id: string;
  phase: number;
  title: string;
  condition: string;
  logic: string;
  advice: string;
}

export interface DerivationDefinition {
  name: string;
  logic: string;
}

/** One question declared by a version (see `questionnaire.ts`). */
export interface QuestionnaireItemData {
  itemKey: string;
  kind: "scale" | "single" | "multi";
  section?: string;
  text?: Wording;
  required?: boolean;
  scale?: { min: number; max: number; minLabel?: Wording; maxLabel?: Wording };
  options?: { value: string; label?: Wording }[];
}

/**
 * A version's own questionnaire. When present it is the whole item list — the server never tops it
 * up from the derived sections, so what a clinical owner declares is exactly what participants see.
 */
export interface QuestionnaireData {
  items: QuestionnaireItemData[];
  sections?: { key: string; title?: Wording; itemKeys?: string[] }[];
}

/** One question as the API serves it (contract `AttemptItem`), wording already resolved. */
export interface QuestionnaireItem {
  itemKey: string;
  section: string;
  kind: "scale" | "single" | "multi";
  text: string;
  required: boolean;
  scale?: { min: number; max: number; minLabel?: string; maxLabel?: string };
  options?: { value: string; label: string }[];
}

export interface CaseBranch {
  when?: string;
  value?: string | number;
  else?: string | number;
}

export interface AssessmentVersionData {
  meta: { name: string; status?: string; language?: string; source?: string; note?: string };
  audience?: {
    sex?: string[];
    ageBands?: string[];
    under18?: string;
    /**
     * The gate questions and option labels, as the reference prototype writes them (lines 192-193):
     * the gate is a participant question too, so its wording lives in the same version.
     */
    sexQuestion?: Wording;
    sexLabels?: Record<string, Wording>;
    ageQuestion?: Wording;
    ageBandLabels?: Record<string, Wording>;
    under18Label?: Wording;
  };
  severity: {
    scale?: string;
    minLabel?: Wording;
    maxLabel?: Wording;
    dimensions: SeverityDimension[];
  };
  impact: { scale?: string; domains: ImpactDomain[] };
  icdPattern: {
    scale?: string;
    minLabel?: Wording;
    maxLabel?: Wording;
    items: { key: string; text: string }[];
  };
  moralIncongruence: { scale?: string; items: string[] };
  channels?: { key: string; title: string; mechanism: string; counterAction: string }[];
  exercises?: unknown[];
  emergency?: unknown;
  spending?: Record<string, string>;
  weeklyHours?: Record<string, string>;
  sessionPattern?: {
    longest?: Record<string, string>;
    frequencyItems?: string[];
    scale?: string;
    index?: string;
  };
  /**
   * The time-of-day multi-select (`tod`, D33). Declared like its sibling multi-selects — options of
   * `{key, title}` — plus the question the reference prototype asks, which is the only stem this
   * version writes for a choice item. Rule R13 reads the `night` code.
   */
  timeOfDay?: { question?: string; options?: { key: string; title: string }[] };
  /**
   * The stems and option labels for the single and multi choice questions, in one shape (the
   * `timeOfDay` precedent: `question` + `options[{key, title}]`). Keys are reused wherever the data
   * already has its labels (`spending`, `weeklyHours`, `longest`, `channels`, `contentCategories`,
   * `symptomLadder.signs`, `triggers`, `flags`) — only what the data does not write appears here.
   */
  questions?: Record<
    string,
    {
      question?: Wording;
      options?: { key: string; title: string }[];
    }
  >;
  contentCategories?: { key: string; title: string }[];
  escalation?: {
    items: string[];
    scale?: string;
    options?: { key: string; title: string }[];
  };
  symptomLadder?: {
    levels: { level: number; title: string }[];
    signs: { key: string; level: number; text: string }[];
    rule?: string;
  };
  triggers?: { key: string; title: string }[];
  flags?: { key: string; title: string }[];
  thresholds?: Record<string, string>;
  stages?: Record<string, [string, string]>;
  distressSource?: Record<string, string>;
  planPhases?: string[];
  basePlan?: Record<string, string[]>;
  rules: RuleDefinition[];
  programDurations?: Record<string, string>;
  /**
   * Minimum days between a submitted attempt and its reassessment, when the version states one.
   * Absent or 0 means no limit; `programDurations` (free text) is never parsed for this.
   */
  reassessmentMinDays?: number;
  demoCases?: CompressedDemoCase[];
  engine?: {
    note?: string;
    derivations?: DerivationDefinition[];
    cases?: { path?: CaseBranch[]; stage?: CaseBranch[] };
    aggregation?: string;
  };
  pathway?: {
    referralRules: string[];
    /** Subset of `referralRules` that must be surfaced as urgent (never hard-coded in the engine). */
    urgentRules: string[];
    provisional?: boolean;
    owner?: string;
    scope?: string;
    exit?: unknown;
  };
  /** The participant questionnaire, when the version declares one (see `questionnaire.ts`). */
  questionnaire?: QuestionnaireData;
  planAssembly?: {
    note?: string;
    phases?: number[];
    rules?: string[];
    stage1Note?: string;
    openForConsultant?: string[];
  };
  consents?: unknown;
}

/** Compressed demo case from the seed: one value per dimension/domain, plus single/multi answers. */
export interface CompressedDemoCase {
  n: string;
  a: Record<string, number>;
  b: Record<string, number>;
  c: number;
  m: number;
  sel: Record<string, string>;
  multi: Record<string, string[]>;
}

/** Full per-item answers, produced by `expandDemoCase` or by the questionnaire. */
export interface AssessmentAnswers {
  /** `severity.<dimension>.q<n>` → 1..7 */
  severity: Record<string, number>;
  /** `impact.<domain>.q<n>` → 0..4 */
  impact: Record<string, number>;
  /** `icd.<key>` → 0..2 */
  icd: Record<string, number>;
  /** `moral.q<n>` → 0..4 */
  moral: Record<string, number>;
  /** Single choices: sex, age, mar, pk, spend, longest, binge, tabs, edge, esc0..2, dur, hrs, att, ready, sup, goal */
  single: Record<string, string>;
  /** Multi-select answers: ch, tod, cat, sx, trg, flag */
  multi: Record<string, string[]>;
}

export interface DimensionScore {
  key: string;
  title: string;
  score: number;
}

export interface TopDimension {
  k: string;
  t: string;
  s: number;
}

/** The aggregated `r.*` scope every rule and derivation is evaluated against. */
export interface ProfileScope {
  by: Record<string, number>;
  imp: Record<string, number>;
  total: number;
  impTotal: number;
  dims: DimensionScore[];
  impact: DimensionScore[];
  icdN: number;
  mi: number;
  esc: number;
  ladder: number;
  harm: boolean;
  minors: boolean;
  harmOther: boolean;
  session: number;
  hIdx: number;
  top: TopDimension;
  long: boolean;
  paid: boolean;
  impaired: boolean;
  moralOnly: boolean;
  icd: boolean;
  dys: number;
  path: string;
  stage: number;
  [key: string]: unknown;
}

export interface RuleReason {
  condition: string;
  logic: string;
  inputs: Record<string, unknown>;
}

export interface MatchedRule {
  ruleId: string;
  title: string;
  advice: string;
  reason: RuleReason;
  activatesReferral: boolean;
  approvalStatus: "experimental" | "approved";
}

export interface PlanItem {
  text: string;
  source: string;
}

export interface PlanPhaseResult {
  phase: number;
  title: string;
  items: PlanItem[];
}

export interface ReferralResult {
  ruleIds: string[];
  texts: string[];
  urgent: boolean;
}

export type PathwayState = "SELF_GUIDED" | "REFERRAL_ACTIVE";

export interface EvaluationResult {
  profile: ProfileScope;
  /** Every rule that fired, in rules[] order. */
  rawMatchedRules: MatchedRule[];
  /** The participant-facing plan (null when the pathway is REFERRAL_ACTIVE). */
  plan: PlanPhaseResult[] | null;
  /** Present only when the pathway is REFERRAL_ACTIVE. */
  referral: ReferralResult | null;
  /** One-way, subject-level: set by the caller's transaction, echoed here for convenience. */
  referralActivated: boolean;
  referralRuleIds: string[];
  pathwayState: PathwayState;
}
