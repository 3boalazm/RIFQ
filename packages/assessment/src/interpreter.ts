import { LogicEvaluationError, LogicSyntaxError } from "./errors.js";
import { tokenize, type Token } from "./lexer.js";

/**
 * Safe interpreter for the version's rule/derivation expressions (ARENA-002).
 *
 * Grammar (everything else is rejected at load time, before any data is evaluated):
 *   expr     := or
 *   or       := and ("||" and)*
 *   and      := equality ("&&" equality)*
 *   equality := comparison (("===" | "!==") comparison)*
 *   comparison := additive ((">=" | "<=" | ">" | "<") additive)*
 *   additive := unary ("+" unary)*
 *   unary    := "!" unary | primary
 *   primary  := number | string | boolean | "(" expr ")" | reference | call
 *   reference:= identifier ("." identifier)*        e.g. r.by.conflict
 *   call     := "has" "(" expr "," expr ")"
 *
 * No assignment, no function definitions, no property access on values, no `eval`/`new Function`.
 * Evaluation is total: an out-of-grammar node cannot exist after `parse`.
 */
export type Node =
  | { kind: "literal"; value: string | number | boolean }
  | { kind: "reference"; path: string[] }
  | { kind: "not"; operand: Node }
  | {
      kind: "binary";
      operator: "||" | "&&" | "===" | "!==" | ">=" | "<=" | ">" | "<" | "+";
      left: Node;
      right: Node;
    }
  | { kind: "call"; name: "has"; args: Node[] };

export interface CompiledExpression {
  readonly source: string;
  readonly ast: Node;
  /** Every variable path referenced, e.g. `["r","by","conflict"]` — used for `reason.inputs`. */
  readonly references: string[];
}

const ALLOWED_FUNCTIONS = new Set(["has"]);

class Parser {
  private index = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly source: string,
  ) {}

  parse(): Node {
    const node = this.parseOr();
    const token = this.peek();
    if (token.type !== "eof") {
      throw new LogicSyntaxError(`unexpected token "${token.value}"`, this.source, token.position);
    }
    return node;
  }

  private peek(): Token {
    return this.tokens[this.index] as Token;
  }

  private next(): Token {
    const token = this.peek();
    if (token.type !== "eof") this.index += 1;
    return token;
  }

  private expect(type: Token["type"], value?: string): Token {
    const token = this.peek();
    if (token.type !== type || (value !== undefined && token.value !== value)) {
      throw new LogicSyntaxError(
        `expected ${value ?? type} but found "${token.value || "end of expression"}"`,
        this.source,
        token.position,
      );
    }
    return this.next();
  }

  private matchOperator(...values: string[]): string | null {
    const token = this.peek();
    if (token.type === "operator" && values.includes(token.value)) {
      this.next();
      return token.value;
    }
    return null;
  }

  private parseOr(): Node {
    let left = this.parseAnd();
    let operator: string | null;
    while ((operator = this.matchOperator("||")) !== null) {
      const right = this.parseAnd();
      left = { kind: "binary", operator: operator as "||", left, right };
    }
    return left;
  }

  private parseAnd(): Node {
    let left = this.parseEquality();
    let operator: string | null;
    while ((operator = this.matchOperator("&&")) !== null) {
      const right = this.parseEquality();
      left = { kind: "binary", operator: operator as "&&", left, right };
    }
    return left;
  }

  private parseEquality(): Node {
    let left = this.parseComparison();
    let operator: string | null;
    while ((operator = this.matchOperator("===", "!==")) !== null) {
      const right = this.parseComparison();
      left = { kind: "binary", operator: operator as "===" | "!==", left, right };
    }
    return left;
  }

  private parseComparison(): Node {
    let left = this.parseAdditive();
    let operator: string | null;
    while ((operator = this.matchOperator(">=", "<=", ">", "<")) !== null) {
      const right = this.parseAdditive();
      left = { kind: "binary", operator: operator as ">=" | "<=" | ">" | "<", left, right };
    }
    return left;
  }

  private parseAdditive(): Node {
    let left = this.parseUnary();
    while (this.matchOperator("+") !== null) {
      const right = this.parseUnary();
      left = { kind: "binary", operator: "+", left, right };
    }
    return left;
  }

  private parseUnary(): Node {
    if (this.matchOperator("!")) {
      return { kind: "not", operand: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Node {
    const token = this.peek();

    if (token.type === "number") {
      this.next();
      return { kind: "literal", value: Number(token.value) };
    }
    if (token.type === "string") {
      this.next();
      return { kind: "literal", value: token.value };
    }
    if (token.type === "boolean") {
      this.next();
      return { kind: "literal", value: token.value === "true" };
    }
    if (token.type === "lparen") {
      this.next();
      const inner = this.parseOr();
      this.expect("rparen");
      return inner;
    }
    if (token.type === "identifier") {
      this.next();
      // A whitelisted function call: has(array, "value")
      if (this.peek().type === "lparen") {
        if (!ALLOWED_FUNCTIONS.has(token.value)) {
          throw new LogicSyntaxError(
            `function "${token.value}" is not allowed`,
            this.source,
            token.position,
          );
        }
        this.next();
        const args: Node[] = [];
        if (this.peek().type !== "rparen") {
          args.push(this.parseOr());
          while (this.peek().type === "comma") {
            this.next();
            args.push(this.parseOr());
          }
        }
        this.expect("rparen");
        if (args.length !== 2) {
          throw new LogicSyntaxError(
            `has() expects 2 arguments, got ${args.length}`,
            this.source,
            token.position,
          );
        }
        return { kind: "call", name: "has", args };
      }

      // Plain reference: identifier ("." identifier)*
      const path = [token.value];
      while (this.peek().type === "dot") {
        this.next();
        const part = this.expect("identifier");
        path.push(part.value);
      }
      return { kind: "reference", path };
    }

    throw new LogicSyntaxError(
      `unexpected token "${token.value || "end of expression"}"`,
      this.source,
      token.position,
    );
  }
}

function collectReferences(node: Node, into: Set<string>): void {
  switch (node.kind) {
    case "reference":
      into.add(node.path.join("."));
      return;
    case "not":
      collectReferences(node.operand, into);
      return;
    case "binary":
      collectReferences(node.left, into);
      collectReferences(node.right, into);
      return;
    case "call":
      for (const arg of node.args) collectReferences(arg, into);
      return;
    case "literal":
      return;
  }
}

/** Parses once. Throws `LogicSyntaxError` for anything outside the grammar. */
export function compileExpression(source: string): CompiledExpression {
  if (typeof source !== "string" || source.trim() === "") {
    throw new LogicSyntaxError("empty expression", String(source), 0);
  }
  const ast = new Parser(tokenize(source), source).parse();
  assertOnlyKnownRoots(ast, source);
  const references = new Set<string>();
  collectReferences(ast, references);
  return { source, ast, references: [...references].sort() };
}

/** The only root the version data may reference is the aggregated profile `r`. */
export const ALLOWED_ROOTS = new Set(["r"]);

/** Identifier names that would reach the JS object prototype chain if they were resolved. */
const RESERVED = new Set([
  "__proto__",
  "prototype",
  "constructor",
  "this",
  "globalThis",
  "window",
  "global",
]);

function assertOnlyKnownRoots(node: Node, source: string): void {
  switch (node.kind) {
    case "reference": {
      const [root, ...rest] = node.path;
      if (!root || RESERVED.has(root) || !ALLOWED_ROOTS.has(root)) {
        throw new LogicSyntaxError(`unknown root "${root ?? ""}"`, source, 0);
      }
      for (const part of rest) {
        if (RESERVED.has(part)) throw new LogicSyntaxError(`reserved member "${part}"`, source, 0);
      }
      return;
    }
    case "not":
      assertOnlyKnownRoots(node.operand, source);
      return;
    case "binary":
      assertOnlyKnownRoots(node.left, source);
      assertOnlyKnownRoots(node.right, source);
      return;
    case "call":
      for (const arg of node.args) assertOnlyKnownRoots(arg, source);
      return;
    case "literal":
      return;
  }
}

export type Scope = Record<string, unknown>;

function readReference(scope: Scope, path: string[], source: string): unknown {
  let current: unknown = scope;
  for (const part of path) {
    if (current === null || typeof current !== "object") {
      throw new LogicEvaluationError(`cannot read "${part}" of a non-object`, source);
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function truthy(value: unknown, source: string): boolean {
  if (typeof value === "boolean") return value;
  throw new LogicEvaluationError(`expected a boolean but got ${JSON.stringify(value)}`, source);
}

function numeric(value: unknown, source: string, operator: string): number {
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new LogicEvaluationError(
      `operator "${operator}" needs numbers, got ${JSON.stringify(value)}`,
      source,
    );
  }
  return value;
}

/** Evaluates a compiled expression against a scope (the `r.*` object). */
export function evaluate(expression: CompiledExpression, scope: Scope): unknown {
  return evalNode(expression.ast, scope, expression.source);
}

function evalNode(node: Node, scope: Scope, source: string): unknown {
  switch (node.kind) {
    case "literal":
      return node.value;
    case "reference":
      return readReference(scope, node.path, source);
    case "not":
      return !truthy(evalNode(node.operand, scope, source), source);
    case "call": {
      const [haystack, needle] = node.args.map((arg) => evalNode(arg, scope, source));
      if (!Array.isArray(haystack)) {
        throw new LogicEvaluationError("has() needs an array as its first argument", source);
      }
      // `has` is a pure membership test; no value is coerced or mutated.
      return haystack.includes(needle as never);
    }
    case "binary": {
      // Short-circuit, exactly like the prototype's `&&`/`||`.
      if (node.operator === "&&") {
        if (!truthy(evalNode(node.left, scope, source), source)) return false;
        return truthy(evalNode(node.right, scope, source), source);
      }
      if (node.operator === "||") {
        if (truthy(evalNode(node.left, scope, source), source)) return true;
        return truthy(evalNode(node.right, scope, source), source);
      }
      const left = evalNode(node.left, scope, source);
      const right = evalNode(node.right, scope, source);
      switch (node.operator) {
        case "===":
          return left === right;
        case "!==":
          return left !== right;
        case ">=":
          return numeric(left, source, ">=") >= numeric(right, source, ">=");
        case "<=":
          return numeric(left, source, "<=") <= numeric(right, source, "<=");
        case ">":
          return numeric(left, source, ">") > numeric(right, source, ">");
        case "<":
          return numeric(left, source, "<") < numeric(right, source, "<");
        case "+":
          return numeric(left, source, "+") + numeric(right, source, "+");
      }
    }
  }
}

/** Evaluates a boolean expression and returns its value plus the referenced inputs. */
export function evaluateWithInputs(
  expression: CompiledExpression,
  scope: Scope,
): { value: boolean; inputs: Record<string, unknown> } {
  const value = truthy(evaluate(expression, scope), expression.source);
  const inputs: Record<string, unknown> = {};
  for (const reference of expression.references) {
    // Keys mirror the expression (`r.by.conflict`) so a reviewer can map reason → rule text.
    inputs[reference] = readReference(scope, reference.split("."), expression.source);
  }
  return { value, inputs };
}
