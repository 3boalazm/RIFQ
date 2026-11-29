const { withMainActivity } = require("expo/config-plugins");

module.exports = (config) =>
  withMainActivity(config, (result) => {
    const { modResults } = result;
    const marker = "// MASAHA_SECURE_WINDOW";
    const anchor = "override fun onCreate(savedInstanceState: Bundle?) {";
    if (modResults.contents.includes(marker)) return result;
    if (modResults.language !== "kt" || !modResults.contents.includes(anchor)) {
      throw new Error("Cannot install FLAG_SECURE in this Expo MainActivity template");
    }
    // Fail closed before React creates the UI, including on a build with a changed template.
    modResults.contents = modResults.contents.replace(
      anchor,
      `${anchor}
    ${marker}
    val secureFlag = android.view.WindowManager.LayoutParams.FLAG_SECURE
    window.addFlags(secureFlag)
    check((window.attributes.flags and secureFlag) != 0) { "FLAG_SECURE unavailable" }
`,
    );
    return result;
  });
