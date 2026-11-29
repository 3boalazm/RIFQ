import { describe, expect, it } from "vitest";
import { PRODUCT_NAME, participantMail } from "../../src/registration/mail";

describe("participant letters (D1 name, D39 sender)", () => {
  const letters = [
    participantMail({ kind: "code", code: "123456", to: "a@example.test" }),
    participantMail({ kind: "notice", to: "a@example.test" }),
  ];

  it("name the product رِفق in the subject and sign off with Code & Canvas", () => {
    expect(PRODUCT_NAME).toBe("رِفق");
    for (const { subject, text } of letters) {
      expect(subject).toContain("رِفق");
      expect(text.trim().split("\n").at(-1)).toBe("رِفق · Code & Canvas");
    }
  });

  it("never reveal the topic or use a clinical verdict word", () => {
    for (const { subject, text } of letters) {
      expect(`${subject}\n${text}`).not.toMatch(/إباح|جنس|إدمان|porn/i);
      expect(`${subject}\n${text}`).not.toMatch(/تشخيص|علاج/); // AGENTS §11
    }
  });

  it("puts the code only in the body", () => {
    expect(letters[0]!.text).toContain("123456");
    expect(letters[0]!.subject).not.toContain("123456");
  });
});
