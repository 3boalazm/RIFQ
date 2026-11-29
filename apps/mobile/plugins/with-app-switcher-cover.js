const { withAppDelegate } = require("expo/config-plugins");

// Native notification arrives before iOS snapshots the window. Only a laid-out safe
// screen may remove the cover, and only for the current background generation.
module.exports = (config) =>
  withAppDelegate(config, (result) => {
    const { modResults } = result;
    const marker = "// MASAHA_APP_SWITCHER_COVER";
    const anchor =
      "  return [super application:application didFinishLaunchingWithOptions:launchOptions];";
    if (modResults.contents.includes(marker)) return result;
    if (
      modResults.language !== "objcpp" ||
      !modResults.contents.includes(anchor) ||
      !modResults.contents.includes("@implementation AppDelegate")
    ) {
      throw new Error("Review the app-switcher cover for this Expo AppDelegate template");
    }
    modResults.contents = modResults.contents
      .replace(
        "@implementation AppDelegate",
        `
#import <React/RCTBridgeModule.h>

static UIView *masahaPrivacyCover = nil;
static NSUInteger masahaPrivacyGeneration = 0;

@interface MasahaPrivacyCover : NSObject <RCTBridgeModule>
@end

@implementation MasahaPrivacyCover
RCT_EXPORT_MODULE();
+ (BOOL)requiresMainQueueSetup { return NO; }

RCT_EXPORT_METHOD(pendingGeneration:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_main_queue(), ^{
    resolve(masahaPrivacyCover ? @(masahaPrivacyGeneration) : [NSNull null]);
  });
}

RCT_EXPORT_METHOD(acknowledgeLockRendered:(nonnull NSNumber *)generation)
{
  dispatch_async(dispatch_get_main_queue(), ^{
    if (UIApplication.sharedApplication.applicationState != UIApplicationStateActive ||
        ![generation isEqualToNumber:@(masahaPrivacyGeneration)]) return;
    [masahaPrivacyCover removeFromSuperview];
    masahaPrivacyCover = nil;
  });
}
@end

@implementation AppDelegate`,
      )
      .replace(
        anchor,
        `${marker}
  __weak AppDelegate *delegate = self;
  [NSNotificationCenter.defaultCenter addObserverForName:UIApplicationWillResignActiveNotification
    object:nil queue:nil usingBlock:^(NSNotification *notification) {
      masahaPrivacyGeneration++;
      UIWindow *window = delegate.window;
      if (!window || masahaPrivacyCover) return;
      masahaPrivacyCover = [[UIView alloc] initWithFrame:window.bounds];
      masahaPrivacyCover.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
      masahaPrivacyCover.backgroundColor = UIColor.blackColor;
      [window addSubview:masahaPrivacyCover];
    }];
${anchor}`,
      );
    return result;
  });
