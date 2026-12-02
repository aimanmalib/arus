// Server-side view of Arus on chain: config, contract reads, scoped EVM windows and checked sends.
import { existsSync, readFileSync } from "node:fs";
import { fetchPqcStatus, evmToQor, type UnifiedAccount } from "@qorechain/sdk";
import { getAddress, type Abi, type Address, type Hex } from "viem";
import type { Ctx } from "../core/messages.js";
import { NET } from "../../scripts/lib-chain.js";
import { openWindow, publicClient, send, windowStatus } from "../../scripts/lib-evm.js";

const root = new URL("../../", import.meta.url);
export const ARUS = JSON.parse(readFileSync(new URL("config/arus.json", root), "utf8"));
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

/** Make sure `acc` has a live window scoped to the settlement contract with room for `txs` more transactions. */
export async function ensureWindow(acc: UnifiedAccount, txs: number, gasPerTx: bigint): Promise<string | null> {
  const w = await windowStatus(acc);
  const scoped = w.allowedTargets.length === 1 && w.allowedTargets[0].toLowerCase() === SETTLEMENT.toLowerCase();
  const room = w.remainingTxs >= BigInt(txs) && w.remainingBlocks > 60n && w.remainingValue > 2_000_000n;
  if (w.live && scoped && room) return null;
  return openWindow(acc, { blocks: 17_000, maxTxs: 400, targets: [SETTLEMENT], gasPerTx });
}

export async function call(acc: UnifiedAccount, functionName: string, args: unknown[], gas: bigint, value?: bigint) {
  return send(acc, { address: SETTLEMENT, abi: ABI, functionName, args, gas, value });
}
