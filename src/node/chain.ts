// Server-side view of Arus on chain: config, contract reads, scoped EVM windows and checked sends.
import { existsSync, readFileSync } from "node:fs";
import { fetchPqcStatus, evmToQor, type UnifiedAccount } from "@qorechain/sdk";
import { getAddress, type Abi, type Address, type Hex } from "viem";
import type { Ctx } from "../core/messages.js";
import { NET } from "../../scripts/lib-chain.js";
import { feeCap, openWindow, publicClient, send, windowStatus } from "../../scripts/lib-evm.js";

const root = new URL("../../", import.meta.url);
export const ARUS = JSON.parse(readFileSync(new URL("config/arus.json", root), "utf8"));
// A window lives this many blocks (about a second each) and costs one hybrid-signed transaction (~190k gas) to open.
const WINDOW_BLOCKS = Number(ARUS.window?.blocks ?? 300);
const WINDOW_FEE = { amount: [{ denom: "uqor", amount: String(ARUS.window?.feeUqor ?? 37_500) }], gas: String(ARUS.window?.gas ?? 300_000) };
export const CHAIN = JSON.parse(readFileSync(new URL("config/chain.json", root), "utf8"));
const abiPath = new URL("config/ArusSettlement.abi.json", root);
const outPath = new URL("contracts/out/ArusSettlement.sol/ArusSettlement.json", root);
export const ABI: Abi = existsSync(abiPath)
  ? JSON.parse(readFileSync(abiPath, "utf8"))
  : JSON.parse(readFileSync(outPath, "utf8")).abi;

export const SETTLEMENT = getAddress(CHAIN.settlement.address) as Address;
export const ctx: Ctx = { chainId: NET.evmChainId, settlement: SETTLEMENT };
export const PERIOD_SECONDS = Number(ARUS.contract.periodSeconds);
export const WINDOW_SECONDS = Number(ARUS.contract.challengeWindowSeconds);
export { NET };

export const STATUS = ["None", "Pending", "Finalized", "Rejected"] as const;
export const FRAUD = ["None", "BadTotal", "BadSignature", "Unanswered"] as const;

export interface BatchView {
  headerHash: Hex;
  stateRoot: Hex;
  dataHash: Hex;
  period: bigint;
  totalWh: bigint;
  leafCount: number;
  readingCount: number;
  submittedAt: bigint;
  finalizedAt: bigint;
  windowEnd: bigint;
  status: number;
  attested: boolean;
  fraud: number;
  prover: Address;
  receiptId: Hex;
}

export async function read<T>(functionName: string, args: unknown[] = []): Promise<T> {
  return (await publicClient.readContract({ address: SETTLEMENT, abi: ABI, functionName, args } as never)) as T;
}

export async function batchOf(index: bigint): Promise<BatchView> {
  return read<BatchView>("batchOf", [index]);
}

export async function meterKey(meter: Address): Promise<Uint8Array | null> {
  const st = await fetchPqcStatus({ rest: NET.rest, address: evmToQor(meter) });
  if (!st.registered || !st.pubkey || st.algorithmId !== 1) return null;
  if (typeof st.pubkey !== "string") return st.pubkey;
  const s = st.pubkey.replace(/^0x/, "");
  const bytes = s.length === 5184 && /^[0-9a-f]+$/i.test(s) ? Buffer.from(s, "hex") : Buffer.from(st.pubkey, "base64");
  return bytes.length === 2592 ? new Uint8Array(bytes) : null;
}

/**
 * Open an EVM window for the transactions about to be sent and nothing more: `txs` of them, to the settlement contract
 * only, with a budget for their gas and `valueWei`, for `window.blocks` blocks (config). Between actions no window is
 * open, so the account's secp256k1 key alone can send nothing; a window that is still open admits only what is left of
 * that budget. `open` > `txs` sizes one window for a loop of calls (each call then asks for 1).
 */
export async function ensureWindow(acc: UnifiedAccount, txs: number, gasPerTx: bigint, valueWei = 0n, open = txs): Promise<string | null> {
  const w = await windowStatus(acc);
  const scoped = w.allowedTargets.length === 1 && w.allowedTargets[0].toLowerCase() === SETTLEMENT.toLowerCase();
  const needUqor = (gasPerTx * (await feeCap()) * BigInt(txs) + valueWei + 999_999_999_999n) / 1_000_000_000_000n;
  const room = w.remainingTxs >= BigInt(txs) && w.remainingBlocks > 30n && w.remainingValue >= needUqor;
  if (w.live && scoped && room) return null;
  return openWindow(acc, { blocks: WINDOW_BLOCKS, maxTxs: Math.max(open, txs), targets: [SETTLEMENT], gasPerTx, valueWei }, WINDOW_FEE);
}

/**
 * Contract v3 credits fraud rewards, returned challenge bonds and answered bonds, and pays them on `claim`. Take what
 * `acc` is owed, if anything. A failure here is retried on the next pass; nothing else waits on it.
 */
export async function claimOwed(acc: UnifiedAccount): Promise<string | null> {
  try {
    const owed = await read<bigint>("owed", [getAddress(acc.evm)]);
    if (owed === 0n) return null;
    await ensureWindow(acc, 1, 200_000n);
    return (await call(acc, "claim", [], 200_000n)).hash;
  } catch {
    return null;
  }
}

export async function call(acc: UnifiedAccount, functionName: string, args: unknown[], gas: bigint, value?: bigint) {
  return send(acc, { address: SETTLEMENT, abi: ABI, functionName, args, gas, value });
}
