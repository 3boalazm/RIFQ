import { LogicSyntaxError } from "./errors.js";

export type TokenType =
  | "number"
  | "string"
  | "identifier"
  | "boolean"
  | "operator"
  | "lparen"
  | "rparen"
  | "comma"
  | "dot"
  | "eof";

export interface Token {
  type: TokenType;
  value: string;
  position: number;
}

const OPERATORS = ["===", "!==", ">=", "<=", "&&", "||", ">", "<", "+", "!"] as const;

/**
 * Tokenizer for the rule/derivation grammar. Anything outside this grammar is rejected at
 * version-load time: there is no `eval`, no `new Function`, and no member call other than the
 * two whitelisted functions handled by the parser.
 */
export function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < expression.length) {
    const ch = expression[i] as string;

    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
      continue;
    }

    if (ch >= "0" && ch <= "9") {
      const start = i;
      while (i < expression.length && /[0-9]/.test(expression[i] as string)) i += 1;
      if (expression[i] === ".") {
        i += 1;
        while (i < expression.length && /[0-9]/.test(expression[i] as string)) i += 1;
      }
      tokens.push({ type: "number", value: expression.slice(start, i), position: start });
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i += 1;
      let value = "";
      while (i < expression.length && expression[i] !== quote) {
        if (expression[i] === "\\" && i + 1 < expression.length) {
          i += 1;
          value += expression[i];
          i += 1;
          continue;
        }
        value += expression[i];
        i += 1;
      }
      if (i >= expression.length)
        throw new LogicSyntaxError("unterminated string", expression, start);
      i += 1;
      tokens.push({ type: "string", value, position: start });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < expression.length && /[A-Za-z0-9_]/.test(expression[i] as string)) i += 1;
      const word = expression.slice(start, i);
      if (word === "true" || word === "false") {
        tokens.push({ type: "boolean", value: word, position: start });
      } else {
        tokens.push({ type: "identifier", value: word, position: start });
      }
      continue;
    }

    if (ch === "(") {
      tokens.push({ type: "lparen", value: ch, position: i });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen", value: ch, position: i });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma", value: ch, position: i });
      i += 1;
      continue;
    }
    if (ch === ".") {
      tokens.push({ type: "dot", value: ch, position: i });
      i += 1;
      continue;
    }

    const operator = OPERATORS.find((candidate) => expression.startsWith(candidate, i));
    if (operator) {
      tokens.push({ type: "operator", value: operator, position: i });
      i += operator.length;
      continue;
    }

    throw new LogicSyntaxError(`unexpected character "${ch}"`, expression, i);
  }

  tokens.push({ type: "eof", value: "", position: expression.length });
  return tokens;
}
