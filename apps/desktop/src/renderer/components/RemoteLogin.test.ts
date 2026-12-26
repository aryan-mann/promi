import { expect, it } from "vitest";
import { loginMethods } from "./RemoteLogin.js";

it("defaults to passkey and honors a password selection when both methods work", () => {
  expect(loginMethods(true, true, true, false)).toEqual({ switchable: true, selected: "passkey" });
  expect(loginMethods(true, true, true, true)).toEqual({ switchable: true, selected: "password" });
});

it("hides the switcher and ignores stale preferences when a method is unavailable", () => {
  expect(loginMethods(true, false, true, true)).toEqual({ switchable: false, selected: "passkey" });
  expect(loginMethods(false, true, true, false)).toEqual({ switchable: false, selected: "password" });
  expect(loginMethods(true, true, false, false)).toEqual({ switchable: false, selected: "password" });
  expect(loginMethods(true, false, false, false)).toEqual({ switchable: false, selected: null });
});
