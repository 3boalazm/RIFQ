import { createPrivacyHandoff } from "../privacy-handshake";

it("keeps the native cover after layout while the safe screen's opening transition is held", () => {
  const acknowledge = jest.fn();
  const handoff = createPrivacyHandoff(acknowledge, 12, "pin", () => true);
  handoff.onLayout();
  handoff.onVisibleRoute("outgoing-result");
  expect(acknowledge).not.toHaveBeenCalled();
  handoff.onVisibleRoute("pin");
  handoff.onLayout();
  expect(acknowledge).toHaveBeenCalledTimes(1);
  expect(acknowledge).toHaveBeenCalledWith(12);
});

it("also waits for layout when the transition finishes first, and ignores a superseded handoff", () => {
  const acknowledge = jest.fn();
  const current = createPrivacyHandoff(acknowledge, 12, "pin", () => true);
  const stale = createPrivacyHandoff(acknowledge, 11, "pin", () => false);
  current.onVisibleRoute("pin");
  stale.onVisibleRoute("pin");
  stale.onLayout();
  expect(acknowledge).not.toHaveBeenCalled();
  current.onLayout();
  expect(acknowledge).toHaveBeenCalledTimes(1);
  expect(acknowledge).toHaveBeenCalledWith(12);
});
