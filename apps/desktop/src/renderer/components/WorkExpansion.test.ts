import { describe, expect, it } from "vitest";
import { expandedWork, nextWorkExpansion } from "./WorkExpansion.js";

describe("conversation activity expansion", () => {
  it("starts by collapsing and cycles through latest, all, and collapsed", () => {
    const first = nextWorkExpansion();
    const second = nextWorkExpansion(first);
    const third = nextWorkExpansion(second);
    expect([first, second, third, nextWorkExpansion(third)]).toEqual([
      "collapsed", "latest", "all", "collapsed",
    ]);
  });

  it("applies the same policy to outer work sections and newly mounted nested details", () => {
    expect([expandedWork("collapsed", false), expandedWork("collapsed", true)]).toEqual([false, false]);
    expect([expandedWork("latest", false), expandedWork("latest", true)]).toEqual([false, true]);
    expect([expandedWork("all", false), expandedWork("all", true)]).toEqual([true, true]);
  });
});
