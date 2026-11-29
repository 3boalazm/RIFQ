/**
 * Pure, deterministic assessment engine (ARENA-002). No I/O, no clock, no randomness.
 */
export {
  compileExpression,
  evaluate as evaluateExpression,
  evaluateWithInputs,
  ALLOWED_ROOTS,
} from "./interpreter.js";
export type { CompiledExpression, Node, Scope } from "./interpreter.js";
export { LogicSyntaxError, LogicEvaluationError, VersionValidationError } from "./errors.js";
export { aggregate } from "./aggregate.js";
export { expandDemoCase } from "./expand.js";
export { compileVersion, evaluate } from "./engine.js";
export {
  assertValidVersion,
  checkLimits,
  checkVersionShape,
  choiceSets,
  choiceType,
  isNumericCode,
  mixedChoiceKeys,
  MAX_EXPRESSION_LENGTH,
  MAX_EXPRESSION_NODES,
  MAX_DERIVATIONS,
} from "./schema.js";
export type { ValueType } from "./schema.js";
export type { EvaluateOptions } from "./engine.js";
export type * from "./types.js";
export { reviewTargetsFromPayload, type ReviewTargetPayload } from "./review-targets.js";
export {
  buildQuestionnaire,
  emptyAnswers,
  isAnswerValue,
  missingItemKeys,
  QuestionnaireError,
  rejectedAnswerKeys,
  resolveWording,
  scaleBoundsFromProse,
  toAssessmentAnswers,
  type AnswerValue,
  type ItemSection,
} from "./questionnaire.js";

/** Package marker kept for the workspace boundary test. */
export const ASSESSMENT_PACKAGE = "@masaha/assessment";
export { approvalItems, approvalType, diffHashes } from "./approval-items.js";
export {
  emittableStages,
  participantServingIssues,
  validateDocument,
} from "./version-validation.js";

export * from "./consent-policy.js";
export { CONSENT_TEXTS } from "./consent-seed.js";
