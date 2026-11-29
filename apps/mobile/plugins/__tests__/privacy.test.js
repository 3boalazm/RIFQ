jest.mock("expo/config-plugins", () => ({
  withAppDelegate: (_config, callback) => callback,
  withMainActivity: (_config, callback) => callback,
}));
const ios = require("../with-app-switcher-cover")({});
const android = require("../with-android-secure-window")({});
const iosTemplate = `#import "AppDelegate.h"
@implementation AppDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions
{
  return [super application:application didFinishLaunchingWithOptions:launchOptions];
}
@end`;
const androidTemplate = `class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }
}`;

it("keeps the native iOS cover on foreground until the current generation is acknowledged", () => {
  const config = { modResults: { language: "objcpp", contents: iosTemplate } };
  const output = ios(config).modResults.contents;
  expect(output).toContain("UIApplicationWillResignActiveNotification");
  expect(output).not.toContain("UIApplicationDidBecomeActiveNotification");
  expect(output).toMatch(
    /acknowledgeLockRendered[\s\S]+UIApplicationStateActive[\s\S]+isEqualToNumber[\s\S]+removeFromSuperview/,
  );
  expect(ios(config).modResults.contents).toBe(output);
});

it("sets and verifies FLAG_SECURE before creating the React activity UI", () => {
  const config = { modResults: { language: "kt", contents: androidTemplate } };
  const output = android(config).modResults.contents;
  expect(output).toMatch(
    /onCreate\(savedInstanceState: Bundle\?\) \{\s*\/\/ MASAHA_SECURE_WINDOW[\s\S]+addFlags\(secureFlag\)[\s\S]+check\(\(window.attributes.flags and secureFlag\) != 0\)[\s\S]+super.onCreate\(null\)/,
  );
  expect(android(config).modResults.contents).toBe(output);
});

it("fails Android prebuild if the template changes instead of silently losing protection", () => {
  expect(() => android({ modResults: { language: "kt", contents: "class MainActivity" } })).toThrow(
    /FLAG_SECURE/,
  );
});
