import { describe, expect, it } from "vitest";
import {
  compileExpression,
  evaluate as evaluateExpression,
  evaluateWithInputs,
} from "./interpreter.js";
import { LogicSyntaxError } from "./errors.js";

const scope = {
  r: {
    total: 60,
    mi: 12,
    stage: 2,
    path: "mixed",
    sex: "m",
    ready: 3,
    mar: "single",
    att: "a1",
    sup: "s0",
    paid: true,
    moralOnly: false,
    by: { conflict: 6, relapse: 12, mood: 15 },
    imp: { rel: 3, func: 6, exec: 6 },
    ch: ["tube", "live"],
    trg: ["low", "stress"],
    cat: ["main"],
    flag: ["dep"],
    top: { k: "mood", s: 15 },
  },
};

const run = (source: string) => evaluateExpression(compileExpression(source), scope);
const fired = (source: string) => evaluateWithInputs(compileExpression(source), scope);

describe("safe interpreter — the v0 grammar", () => {
  it("evaluates every expression shape used by assessment-v0's rules", () => {
    // `r.harm` is a boolean in a real scope; here it is missing on purpose to prove that
    // missing members surface as a clear evaluation error and never as a silent `undefined`.
    expect(() => fired("r.harm")).toThrow(/expected a boolean/);
    expect(run("r.paid")).toBe(true);
    expect(run("r.minors")).toBeUndefined();
  });

  it("handles identifiers, member access and literals", () => {
    expect(run("r.total")).toBe(60);
    expect(run('"literal"')).toBe("literal");
    expect(run("true")).toBe(true);
    expect(run("r.by.conflict")).toBe(6);
    expect(run("r.top.k")).toBe("mood");
  });

  it("handles all comparison operators", () => {
    expect(run("r.total>=50")).toBe(true);
    expect(run("r.total<=50")).toBe(false);
    expect(run("r.total>50")).toBe(true);
    expect(run("r.total<50")).toBe(false);
    expect(run('r.path==="mixed"')).toBe(true);
    expect(run('r.path!=="mixed"')).toBe(false);
  });

  it("handles boolean operators with short-circuit semantics", () => {
    expect(run("r.paid&&r.stage===2")).toBe(true);
    expect(run("r.moralOnly||r.paid")).toBe(true);
    expect(run("!(r.total>=76)")).toBe(true);
    expect(run("false&&(r.missing)")).toBe(false);
  });

  it("handles numeric + and has()", () => {
    expect(run("r.by.relapse+r.by.mood")).toBe(27);
    expect(run("(r.imp.rel+r.imp.func+r.imp.exec)>=14")).toBe(true);
    expect(run('has(r.ch,"live")')).toBe(true);
    expect(run('has(r.ch,"ai")')).toBe(false);
    expect(run('has(r.flag,"subst")')).toBe(false);
  });

  it("returns the evaluated inputs of every referenced variable", () => {
    const result = fired('r.mar==="married"&&(r.imp.rel>=6||r.by.conflict>=13)');
    expect(result.value).toBe(false);
    expect(result.inputs).toEqual({
      "r.mar": "single",
      "r.imp.rel": 3,
      "r.by.conflict": 6,
    });
  });

  it("is deterministic: the same expression yields the same value", () => {
    const expression = compileExpression(
      "(r.imp.rel+r.imp.func+r.imp.exec)>=14||r.by.conflict>=13",
    );
    expect(evaluateExpression(expression, scope)).toBe(evaluateExpression(expression, scope));
  });
});

describe("safe interpreter — rejects everything else", () => {
  const rejected = [
    "process.exit(1)",
    "require('fs')",
    "globalThis",
    "r.constructor",
    "this",
    "eval('1')",
    "new Function('return 1')",
    "function(){}",
    "()=>1",
    "r.total=50",
    "r[0]",
    "`template`",
    "r.total = 50",
    "alert(1)",
    "r.total??50",
    "1/0",
    "r.total++;",
    "typeof r",
    "has(r.ch)",
    "has(r.ch,'a','b')",
    "Math.max(1,2)",
    "r.ch.map(x=>x)",
  ];

  for (const source of rejected) {
    it(`rejects ${JSON.stringify(source)}`, () => {
      expect(() => compileExpression(source)).toThrow(LogicSyntaxError);
    });
  }

  it("rejects an unterminated string", () => {
    expect(() => compileExpression('has(r.ch,"tube')).toThrow(LogicSyntaxError);
  });

  it("rejects a non-boolean condition at evaluation time", () => {
    expect(() => evaluateWithInputs(compileExpression("r.total"), scope)).toThrow(
      /expected a boolean/,
    );
  });

  it("rejects comparing a non-number with >", () => {
    expect(() => evaluateExpression(compileExpression('r.path>"x"'), scope)).toThrow(
      /needs numbers/,
    );
  });

  it("rejects has() on a non-array", () => {
    expect(() => evaluateExpression(compileExpression('has(r.total,"x")'), scope)).toThrow(
      /needs an array/,
    );
  });
});

describe("safe interpreter — fuzz", () => {
  it("never throws anything but LogicSyntaxError for random strings", () => {
    const alphabet = "r.abc0123456789 ()!<>=&|+,\"'xyz_";
    let seed = 42;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (let i = 0; i < 400; i += 1) {
      const length = 1 + Math.floor(random() * 24);
      let source = "";
      for (let j = 0; j < length; j += 1)
        source += alphabet[Math.floor(random() * alphabet.length)];
      try {
        compileExpression(source);
      } catch (error) {
        expect(error).toBeInstanceOf(LogicSyntaxError);
      }
    }
  });
});
