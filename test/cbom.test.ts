// docs/cbom/cbom.json is the committed QoreScan output of `pnpm cbom` (scripts/cbom.sh). Pattern from aimanmalib/mentari.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type Component = {
  name: string;
  evidence?: { occurrences?: { location?: string; symbol?: string }[] };
  properties?: { name: string; value: string }[];
};
const cbom = JSON.parse(readFileSync("docs/cbom/cbom.json", "utf8")) as { bomFormat: string; specVersion: string; components: Component[] };
const pub = JSON.parse(readFileSync("config/accounts.public.json", "utf8"));
const byName = (n: string) => cbom.components.find((c) => c.name === n);
const prop = (c: Component | undefined, n: string) => c?.properties?.find((p) => p.name === n)?.value;

describe("QoreScan CBOM", () => {
  it("is a CycloneDX 1.6 document", () => {
    expect(cbom.bomFormat).toBe("CycloneDX");
    expect(cbom.specVersion).toBe("1.6");
  });

  it("finds ML-DSA-87 in the contract at the pqcVerify and pqcKeyStatus precompiles", () => {
    const where = (byName("ML-DSA-87")?.evidence?.occurrences ?? []).filter((o) => o.location === "ArusSettlement.sol");
    expect(where.map((o) => o.symbol).sort()).toEqual(["pqcKeyStatus", "pqcVerify"]);
    expect(prop(byName("ML-DSA-87"), "qorescan:classification")).toBe("post-quantum");
  });

  it("covers every Arus account's ML-DSA-87 key, and ML-KEM-1024 for the households and the watchtower", () => {
    const accounts = [pub.sequencer, pub.watchtower, ...pub.households, ...pub.households.map((h: { meter: unknown }) => h.meter)].map((a: { qor: string }) => a.qor);
    for (const a of accounts) expect(byName(`Account PQC public key ${a}`)).toBeTruthy();
    for (const a of [pub.watchtower, ...pub.households].map((x: { qor: string }) => x.qor)) expect(byName(`Account KEM public key ${a}`)).toBeTruthy();
  });

  it("finds the site's hybrid post-quantum TLS key exchange", () => {
    expect(prop(byName("X25519MLKEM768"), "qorescan:classification")).toBe("hybrid");
  });
});
