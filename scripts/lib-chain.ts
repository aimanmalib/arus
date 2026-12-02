// Native-lane helpers for SDK unified accounts. Pattern from workshop-3/02-cross-vm/evm/scripts/window.ts
// (qorechain/build-before-qday, Apache-2.0) via aimanmalib/tirai scripts/lib-chain.ts (Apache-2.0).
import { StargateClient } from "@cosmjs/stargate";
import { EthNativeSigner, type UnifiedAccount } from "@qorechain/sdk";

export const NET = {
  chainId: "qorechain-diana",
  evmChainId: 9800,
  rest: process.env.QORE_REST_URL ?? "https://api-testnet.qore.host",
  rpc: process.env.QORE_RPC_URL ?? "https://rpc-testnet.qore.host",
  evmRpc: process.env.QORE_EVM_RPC ?? "https://evm-testnet.qore.host",
};
export const FEE = { amount: [{ denom: "uqor", amount: "100000" }], gas: "800000" };

export async function getJson(path: string): Promise<any> {
  const r = await fetch(`${NET.rest}${path}`);
  return r.ok ? r.json() : null;
}

export async function balanceUqor(address: string): Promise<bigint> {
  const b = await getJson(`/cosmos/bank/v1beta1/balances/${address}/by_denom?denom=uqor`);
  return BigInt(b?.balance?.amount ?? 0);
}

export async function accountSequence(address: string) {
  const body = await getJson(`/cosmos/auth/v1beta1/accounts/${address}`);
  if (!body) throw new Error(`${address} does not exist on chain yet: fund it first`);
  const acc = body.account?.base_account ?? body.account ?? {};
  return { accountNumber: BigInt(acc.account_number ?? "0"), sequence: BigInt(acc.sequence ?? "0") };
}

export async function broadcastUnified(
  acc: UnifiedAccount,
  mode: "hybrid" | "classical",
  messages: Parameters<EthNativeSigner["sign"]>[0]["messages"],
  fee = FEE,
  registry?: ConstructorParameters<typeof EthNativeSigner>[1] extends infer O ? (O extends { registry?: infer R } ? R : never) : never,
): Promise<string> {
  const { accountNumber, sequence } = await accountSequence(acc.cosmos);
  const signer = new EthNativeSigner(acc, { signMode: mode, rest: NET.rest, ...(registry ? { registry } : {}) });
  const transport = await StargateClient.connect(NET.rpc);
  try {
    const res = await signer.signAndBroadcast(transport, { chainId: NET.chainId, accountNumber, sequence, fee, messages });
    if (res.code !== 0) throw new Error(`refused (code ${res.code}): ${res.rawLog ?? ""}`);
    return res.transactionHash;
  } finally {
    transport.disconnect();
  }
}
