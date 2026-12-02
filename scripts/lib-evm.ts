// EVM-lane helpers: clients, EVM authorisation windows, the contract artifact and checked sends.
// Window pattern from aimanmalib/tirai scripts/lib-evm.ts (Apache-2.0) and the @qorechain/evm docs: an EVM transaction is
// admitted only from an account with a registered ML-DSA-87 key and a live window opened by a hybrid-signed message.
import { readFileSync } from "node:fs";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type Abi,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { evmWindowStatus } from "@qorechain/evm";
import { openEvmWindowMsg, type UnifiedAccount } from "@qorechain/sdk";
import { broadcastUnified, NET } from "./lib-chain.js";

export const chain = defineChain({
  id: NET.evmChainId,
  name: NET.chainId,
  nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 },
  rpcUrls: { default: { http: [NET.evmRpc] } },
});

export const publicClient = createPublicClient({ chain, transport: http(NET.evmRpc) });

export function walletOf(acc: UnifiedAccount) {
  return createWalletClient({ chain, transport: http(NET.evmRpc), account: privateKeyToAccount(acc.privateKey as Hex) });
}

export function artifact(name: string): { abi: Abi; bytecode: Hex } {
  const j = JSON.parse(readFileSync(new URL(`../contracts/out/${name}.sol/${name}.json`, import.meta.url), "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
}

/** Fee cap per transaction, in wei: twice the current gas price. */
export async function feeCap(): Promise<bigint> {
  return (await publicClient.getGasPrice()) * 2n;
}

/**
 * Open a window. Unscoped (allows a deploy) when `targets` is empty, otherwise only calls to those contracts.
 * `maxValue` must cover the value sent plus gas limit x fee cap of every transaction, in uqor (1 uqor = 1e12 wei).
 */
export async function openWindow(
  acc: UnifiedAccount,
  o: { blocks: number; maxTxs: number; targets: string[]; gasPerTx: bigint; valueWei?: bigint },
  fee?: { amount: { denom: string; amount: string }[]; gas: string },
) {
  const cap = await feeCap();
  const weiBudget = o.gasPerTx * cap * BigInt(o.maxTxs) + (o.valueWei ?? 0n);
  const maxValue = (weiBudget + 999_999_999_999n) / 1_000_000_000_000n;
  const msg = openEvmWindowMsg({
    sender: acc.cosmos,
    blocks: BigInt(o.blocks),
    maxTxs: BigInt(o.maxTxs),
    maxValue,
    ...(o.targets.length ? { allowedTargets: o.targets } : {}),
  });
  const tx = await broadcastUnified(acc, "hybrid", [msg], fee);
  await new Promise((r) => setTimeout(r, 7000));
  return tx;
}

export async function windowStatus(acc: UnifiedAccount) {
  return evmWindowStatus({ rest: NET.rest, address: acc.cosmos });
}

/** The custom error name in a revert, or the message. */
export function revertName(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError) return r.data?.errorName ?? r.reason ?? r.shortMessage;
    return e.shortMessage;
  }
  return String(e);
}

/**
 * Simulate, then send with an explicit gas limit, then wait for the receipt and require success.
 * A call the contract would refuse stops at the simulation and costs nothing.
 */
export async function send(
  acc: UnifiedAccount,
  o: { address: Hex; abi: Abi; functionName: string; args: unknown[]; value?: bigint; gas: bigint },
) {
  const wallet = walletOf(acc);
  const { request } = await publicClient.simulateContract({
    account: wallet.account,
    address: o.address,
    abi: o.abi,
    functionName: o.functionName,
    args: o.args,
    value: o.value,
    gas: o.gas,
  } as never);
  // The limit is what the transaction can use at most; the estimate plus a margin keeps the fee close to the work done.
  let gas = o.gas;
  try {
    const est = await publicClient.estimateContractGas({ account: wallet.account, address: o.address, abi: o.abi, functionName: o.functionName, args: o.args, value: o.value } as never);
    const padded = (est * 13n) / 10n + 20_000n;
    if (padded < gas) gas = padded;
  } catch {
    // keep the given limit
  }
  const hash = await wallet.writeContract({ ...(request as object), gas, maxFeePerGas: await feeCap() } as never);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`${o.functionName} failed in block ${receipt.blockNumber}: ${hash}`);
  return { hash, receipt };
}
