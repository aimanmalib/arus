// The classical-key drill: what an attacker can do with the sequencer's secp256k1 key alone, the key a quantum computer
// would recover first. Five attempts, each answered by the chain or the contract in its own words. The sequencer opens
// an EVM window only for the transactions it is about to send (src/node/chain.ts ensureWindow), so between its actions
// the EVM lane is closed to that key too. Used by scripts/classical-drill.ts and the page's drill button.
import { closeEvmWindowMsg, msg, openEvmWindowMsg, type UnifiedAccount } from "@qorechain/sdk";
import { formatEther, getAddress, parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { balanceUqor, broadcastUnified } from "../../scripts/lib-chain.js";
import { publicClient, revertName, walletOf, windowStatus } from "../../scripts/lib-evm.js";
import { ABI, read, SETTLEMENT } from "./chain.js";
import type { Header } from "../core/messages.js";

export interface DrillResult {
  at: string;
  sequencer: string;
  attacker: string;
  balanceBefore: string;
  balanceAfter: string;
  tries: { attempt: string; refused: boolean; chainSaid: string }[];
  allRefused: boolean;
  /** A window the sequencer's own last action left open, closed (hybrid-signed) before the drill measured or tried anything. */
  closedWindow?: string;
}

export async function classicalDrill(seq: UnifiedAccount): Promise<DrillResult> {
  const attacker = privateKeyToAccount(`0x${"7".repeat(64)}` as Hex).address; // somewhere the thief controls
  // The drill holds the server's gate, so no run or settlement is sending. A window an earlier action left open (unused
  // slots of a withdrawal loop, say) would still admit the secp256k1 key until it expires: close it first, with the
  // post-quantum signature, and only then measure and try.
  let closedWindow: string | undefined;
  if ((await windowStatus(seq)).live) {
    closedWindow = await broadcastUnified(seq, "hybrid", [closeEvmWindowMsg(seq.cosmos)], { amount: [{ denom: "uqor", amount: "37500" }], gas: "300000" });
    for (let k = 0; k < 20 && (await windowStatus(seq)).live; k++) await new Promise((r) => setTimeout(r, 1500));
  }
  const before = await balanceUqor(seq.cosmos);
  const tries: { attempt: string; refused: boolean; chainSaid: string }[] = [];
  const said = (e: unknown) => {
    const x = e as { details?: string; cause?: { details?: string }; shortMessage?: string; message?: string };
    const text = String(x?.details ?? x?.cause?.details ?? x?.message ?? e).replace(/\s+/g, " ");
    // Cut at a word, not inside one.
    return text.length <= 300 ? text : `${text.slice(0, 300).replace(/\s+\S*$/, "")} …`;
  };

  // 1. Native lane, classical signature only.
  try {
    const tx = await broadcastUnified(seq, "classical", [msg.bank.send({ fromAddress: seq.cosmos, toAddress: "qor1hrmsx5zs7tjq92ag5zfjesqxflcch78usw3ss6", amount: [{ denom: "uqor", amount: "1000" }] })]);
    tries.push({ attempt: "native-lane transfer signed with secp256k1 only", refused: false, chainSaid: `accepted: ${tx}` });
  } catch (e) {
    tries.push({ attempt: "native-lane transfer signed with secp256k1 only", refused: true, chainSaid: said(e) });
  }

  // 2. Open an unscoped EVM window, classical signature only.
  try {
    const tx = await broadcastUnified(seq, "classical", [openEvmWindowMsg({ sender: seq.cosmos, blocks: 100n, maxTxs: 5n, maxValue: 10_000_000n })]);
    tries.push({ attempt: "open an unscoped EVM window signed with secp256k1 only", refused: false, chainSaid: `accepted: ${tx}` });
  } catch (e) {
    tries.push({ attempt: "open an unscoped EVM window signed with secp256k1 only", refused: true, chainSaid: said(e) });
  }

  // 3. EVM transfer to another address inside the live, contract-scoped window (secp256k1 is all an EVM tx needs).
  try {
    const hash = await walletOf(seq).sendTransaction({ to: attacker, value: parseEther("0.001"), gas: 21_000n } as never);
    const rc = await publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 }).catch(() => null);
    tries.push({ attempt: "EVM transfer to another address", refused: rc?.status !== "success", chainSaid: rc ? `included with status ${rc.status}: ${hash}` : `sent ${hash}, never included` });
  } catch (e) {
    tries.push({ attempt: "EVM transfer to another address", refused: true, chainSaid: said(e) });
  }

  // 4. A forged batch: a header the sequencer never signed with ML-DSA-87; the secp256k1 key cannot make that signature.
  // Simulated as the sequencer, so the answer is the contract's own check (a sent transaction would stop at the window).
  try {
    const h: Header = {
      index: await read<bigint>("batchCount"),
      prevHeaderHash: await read<Hex>("lastHeaderHash"),
      stateRoot: `0x${"ab".repeat(32)}`,
      dataHash: `0x${"cd".repeat(32)}`,
      period: 400_000n,
      totalWh: 999_999n,
      leafCount: 1,
      readingCount: 1,
    };
    await publicClient.simulateContract({ account: getAddress(seq.evm), address: SETTLEMENT, abi: ABI, functionName: "submitBatch", args: [h, `0x${"00".repeat(4627)}`] } as never);
    tries.push({ attempt: "settle a forged batch in ArusSettlement", refused: false, chainSaid: "simulation passed" });
  } catch (e) {
    tries.push({ attempt: "settle a forged batch in ArusSettlement", refused: true, chainSaid: revertName(e) });
  }

  // 5. Pay into ArusSettlement, the one contract the sequencer's windows ever allow, signed with secp256k1 only.
  try {
    const hash = await walletOf(seq).writeContract({ address: SETTLEMENT, abi: ABI, functionName: "fundPool", args: [], value: 1_000_000_000_000n, gas: 100_000n } as never);
    const rc = await publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 }).catch(() => null);
    tries.push({ attempt: "pay into ArusSettlement (fundPool)", refused: rc?.status !== "success", chainSaid: rc ? `included with status ${rc.status} (a window of the sequencer's was open): ${hash}` : `sent ${hash}, never included` });
  } catch (e) {
    tries.push({ attempt: "pay into ArusSettlement (fundPool)", refused: true, chainSaid: said(e) });
  }

  await new Promise((r) => setTimeout(r, 6000));
  const after = await balanceUqor(seq.cosmos);
  const out = {
    at: new Date().toISOString(),
    sequencer: seq.cosmos,
    attacker,
    balanceBefore: `${formatEther(before * 1_000_000_000_000n)} QOR`,
    balanceAfter: `${formatEther(after * 1_000_000_000_000n)} QOR`,
    tries,
    allRefused: tries.every((t) => t.refused),
    ...(closedWindow ? { closedWindow } : {}),
  };
  return out;
}
