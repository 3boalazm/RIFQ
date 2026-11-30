import tokens from "@masaha/ui-tokens/tokens.json";
import { SOURCE_PALETTE, colors, paletteFor, radius, type, TOUCH_TARGET, NUMERAL_FONT } from "../theme";

/**
 * The mobile palette is mirrored from the generated tokens because React Native cannot read CSS
 * variables. This test is the guard that the mirror never drifts from `docs/design/tokens.json`.
 */
describe("mobile theme", () => {
  it("mirrors the light palette of the tokens file", () => {
    const light = (tokens as { color: { light: Record<string, string> } }).color.light;
    expect(SOURCE_PALETTE).toEqual(light);
  });

  it("resolves every colour the components use", () => {
    for (const [name, value] of Object.entries(colors)) {
      expect({ name, value }).toMatchObject({
        value: expect.stringMatching(/^#[0-9A-Fa-f]{3,8}$/),
      });
    }
  });

  it("uses the token brand colour, not a hand-picked one", () => {
    expect(colors.primary).toBe(
      (tokens as { color: { light: Record<string, string> } }).color.light.primary,
    );
  });
});

it("uses token palettes for dark and OLED, inheriting the missing OLED roles", () => {
  expect(paletteFor("dark").primary).toBe(tokens.color.dark.primary);
  expect(paletteFor("oled").bg).toBe(tokens.color.oled.bg);
  expect(paletteFor("oled").ink).toBe(tokens.color.dark.ink);
});

it("converts the shared radius, type and touch metrics to native units", () => {
  expect(radius.lg).toBe(parseFloat(tokens.radius.lg));
  expect(type.h1.fontSize).toBe(16 * parseFloat(tokens.type.h1.size));
  expect(TOUCH_TARGET).toBe(parseFloat(tokens.layout.buttonHeight));
});

it("uses the bundled Arabic families for headings and body", () => {
  expect(type.h1.fontFamily).toBe("NotoNaskhArabic_700Bold");
  expect(NUMERAL_FONT).toBe("Doto_900Black");
  expect(type.body.fontFamily).toBe("IBMPlexSansArabic_400Regular");
});
