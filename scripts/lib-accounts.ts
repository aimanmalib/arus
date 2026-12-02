// Testnet accounts for Arus. The secret words live in state/accounts.json (mode 600, ignored by git) and are never
// printed. Pattern from aimanmalib/tirai scripts/lib-accounts.ts (Apache-2.0, built during the fest).
// Every role is an SDK unified account (one secp256k1 key for both lanes, ML-DSA-87 key from the same words); the
// ML-KEM-1024 seal keys of the households and the watchtower come from the same words through QoreSeal.
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, statSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { deriveSealKeys } from "@qorechain/qoreseal";
import { deriveUnifiedAccount } from "@qorechain/sdk";
import { bech32 } from "@scure/base";

export const HOUSE_ROLES = ["house1", "house2", "house3"] as const;
export const METER_ROLES = ["meter1", "meter2", "meter3"] as const;
export const ROLES = ["sequencer", "watchtower", ...METER_ROLES, ...HOUSE_ROLES] as const;
export type Role = (typeof ROLES)[number];
type AccountsFile = { version: 1; createdAt: string; mnemonics: Record<Role, string> };

export const ACCOUNTS_PATH = process.env.ARUS_ACCOUNTS ?? new URL("../state/accounts.json", import.meta.url).pathname;

export function ensureAccountsFile(path = ACCOUNTS_PATH): boolean {
  if (existsSync(path)) return false;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const mnemonics = Object.fromEntries(ROLES.map((r) => [r, generateMnemonic(wordlist, 256)])) as Record<Role, string>;
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    writeSync(fd, JSON.stringify({ version: 1, createdAt: new Date().toISOString(), mnemonics }, null, 2) + "\n");
  } finally {
    closeSync(fd);
  }
  return true;
}

export function readAccounts(path = ACCOUNTS_PATH): AccountsFile {
  const mode = statSync(path).mode & 0o777;
  if (mode & 0o077) throw new Error(`${path} has mode ${mode.toString(8)}; run chmod 600 on it`);
  const f = JSON.parse(readFileSync(path, "utf8")) as AccountsFile;
  if (f.version !== 1) throw new Error("unknown accounts file");
  return f;
}

export function evmOf(qor: string): `0x${string}` {
  const bytes = bech32.fromWords(bech32.decode(qor as `${string}1${string}`).words);
  return `0x${Buffer.from(bytes).toString("hex")}`;
}

export async function unifiedAccount(mnemonic: string) {
  return deriveUnifiedAccount(mnemonic, 0);
}

/** ML-KEM-1024 + X25519 seal keys from the same words (households and the watchtower open envelopes with them). */
export function sealKeysOf(mnemonic: string, index = 0) {
  return deriveSealKeys({ mnemonic, index });
}
