// Every transaction hash the README shows must come from a recorded run in evidence/ or config/chain.json, so no
// number in the README is typed by hand.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
}

describe("README evidence", () => {
  it("every full transaction hash in the README is in evidence/ or config/chain.json", () => {
    const readme = readFileSync("README.md", "utf8");
    const pool = [...files("evidence"), "config/chain.json"].map((f) => readFileSync(f, "utf8").toLowerCase()).join("\n");
    const hashes = [...new Set(readme.match(/0x[0-9a-f]{64}/gi) ?? [])];
    expect(hashes.length).toBeGreaterThan(5);
    const missing = hashes.filter((h) => !pool.includes(h.toLowerCase()));
    expect(missing).toEqual([]);
  });
});
