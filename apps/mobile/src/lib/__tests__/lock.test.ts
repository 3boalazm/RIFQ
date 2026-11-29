import { createLock } from "../lock";

it("requires a configured PIN, obscures in background, and demands the PIN on return", () => {
  const lock = createLock();
  expect(lock.unlock("123456")).toBe(false);
  expect(lock.configure("123", "123")).toBe(false);
  expect(lock.configure("123456", "654321")).toBe(false);
  expect(lock.configure("123456", "123456")).toBe(true);
  lock.setAppActive(false);
  expect(lock.getSnapshot()).toMatchObject({ locked: true, obscured: true });
  expect(lock.unlock("123456")).toBe(false);
  lock.setAppActive(true);
  expect(lock.unlock("654321")).toBe(false);
  expect(lock.unlock("123456")).toBe(true);
  lock.reset();
  expect(lock.getSnapshot()).toMatchObject({ configured: false, locked: true });
});
