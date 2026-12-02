import { describe, expect, it } from "vitest";
import { keccak256, toHex, type Hex } from "viem";
import { depthOf, pathOf, rootOf, verifyPath } from "../src/core/merkle.js";

const leaves = (n: number): Hex[] => Array.from({ length: n }, (_, i) => keccak256(toHex(`leaf ${i}`)));

describe("merkle", () => {
  it("proves every leaf for 1 to 9 leaves", () => {
    for (let n = 1; n <= 9; n++) {
      const l = leaves(n);
      const root = rootOf(l);
      for (let i = 0; i < n; i++) {
        const path = pathOf(l, i);
        expect(path.length).toBe(depthOf(n));
        expect(verifyPath(l[i], i, path, root)).toBe(true);
      }
    }
  });

  it("refuses a changed leaf, a moved leaf and a foreign path", () => {
    const l = leaves(5);
    const root = rootOf(l);
    expect(verifyPath(keccak256(toHex("other")), 2, pathOf(l, 2), root)).toBe(false);
    expect(verifyPath(l[2], 3, pathOf(l, 2), root)).toBe(false);
    expect(verifyPath(l[2], 2, pathOf(l, 1), root)).toBe(false);
  });

  it("a single leaf is its own root", () => {
    const l = leaves(1);
    expect(rootOf(l)).toBe(l[0]);
    expect(pathOf(l, 0)).toEqual([]);
  });
});
