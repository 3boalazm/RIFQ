/** Errors raised while loading or evaluating version data. Never thrown for valid v0 data. */
export class LogicSyntaxError extends Error {
  constructor(
    message: string,
    readonly expression: string,
    readonly position: number,
  ) {
    super(`${message} at ${position} in \`${expression}\``);
    this.name = "LogicSyntaxError";
  }
}

export class LogicEvaluationError extends Error {
  constructor(
    message: string,
    readonly expression: string,
  ) {
    super(`${message} in \`${expression}\``);
    this.name = "LogicEvaluationError";
  }
}

export class VersionValidationError extends Error {
  constructor(
    message: string,
    readonly issues: string[],
  ) {
    super(`${message}: ${issues.join("; ")}`);
    this.name = "VersionValidationError";
  }
}
