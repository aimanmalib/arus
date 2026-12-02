// Every transaction hash the README shows must come from a recorded run in evidence/ or config/chain.json, so no
// number in the README is typed by hand.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
}

describe("README evidence", () => {
  it("every full transaction hash in the README, EVM or Cosmos, is in evidence/ or config/chain.json", () => {
    const readme = readFileSync("README.md", "utf8");
    const pool = [...files("evidence"), "config/chain.json"].map((f) => readFileSync(f, "utf8").toLowerCase()).join("\n");
    // EVM transaction hashes (0x…) and Cosmos ones (64 upper-case hex, the native lane and x/rdk).
    const hashes = [...new Set([...(readme.match(/0x[0-9a-f]{64}/gi) ?? []), ...(readme.match(/\b[0-9A-F]{64}\b/g) ?? [])])];
    expect(hashes.length).toBeGreaterThan(5);
    expect(hashes.some((h) => !h.startsWith("0x"))).toBe(true);
    const missing = hashes.filter((h) => !pool.includes(h.toLowerCase()));
    expect(missing).toEqual([]);
  });
});
