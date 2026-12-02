// The bytes Arus signs and hashes. Each function mirrors one in contracts/src/ArusSettlement.sol; test/messages.test.ts
// checks them against the deployed contract's own view functions.
import { concat, encodeAbiParameters, encodePacked, keccak256, type Address, type Hex } from "viem";

export const BATCH_DOMAIN = "Arus:batch:v1";
export const READING_DOMAIN = "Arus:reading:v1";
export const ATTEST_DOMAIN = "Arus:attest:v1";
export const RECEIPT_DOMAIN = "Arus:receipt:v1";
export const SLOT_SECONDS = 900;

export type Ctx = { chainId: number; settlement: Address };

export interface Header {
  index: bigint;
  prevHeaderHash: Hex;
  stateRoot: Hex;
  dataHash: Hex;
  period: bigint;
  totalWh: bigint;
  leafCount: number;
  readingCount: number;
}

export interface Leaf {
  leafIndex: number;
  household: Address;
  meter: Address;
  wh: bigint;
  readingCount: number;
  readingsHash: Hex;
  envelopeHash: Hex;
}

export function readingMessage(ctx: Ctx, meter: Address, slot: bigint, wh: number): Hex {
  return encodePacked(
    ["string", "uint256", "address", "address", "uint64", "uint32"],
    [READING_DOMAIN, BigInt(ctx.chainId), ctx.settlement, meter, slot, wh],
  );
}

export function readingHash(ctx: Ctx, meter: Address, slot: bigint, wh: number, sigHash: Hex): Hex {
  return keccak256(encodePacked(["bytes32", "bytes32"], [keccak256(readingMessage(ctx, meter, slot, wh)), sigHash]));
}

export function readingsHash(hashes: Hex[]): Hex {
  return keccak256(hashes.length ? concat(hashes) : "0x");
}

export function headerMessage(ctx: Ctx, h: Header): Hex {
  return encodePacked(
    ["string", "uint256", "address", "uint64", "bytes32", "bytes32", "bytes32", "uint64", "uint64", "uint32", "uint32"],
    [
      BATCH_DOMAIN,
      BigInt(ctx.chainId),
      ctx.settlement,
      h.index,
      h.prevHeaderHash,
      h.stateRoot,
      h.dataHash,
      h.period,
      h.totalWh,
      h.leafCount,
      h.readingCount,
    ],
  );
}

export function attestMessage(ctx: Ctx, index: bigint, headerHash: Hex): Hex {
  return encodePacked(
    ["string", "uint256", "address", "uint64", "bytes32"],
    [ATTEST_DOMAIN, BigInt(ctx.chainId), ctx.settlement, index, headerHash],
  );
}

export function leafHash(index: bigint, l: Leaf): Hex {
  const inner = keccak256(
    encodeAbiParameters(
      [
        { type: "uint64" },
        { type: "uint32" },
        { type: "address" },
        { type: "address" },
        { type: "uint64" },
        { type: "uint32" },
        { type: "bytes32" },
        { type: "bytes32" },
      ],
      [index, l.leafIndex, l.household, l.meter, l.wh, l.readingCount, l.readingsHash, l.envelopeHash],
    ),
  );
  return keccak256(inner);
}

export interface ReceiptFields {
  index: bigint;
  headerHash: Hex;
  stateRoot: Hex;
  dataHash: Hex;
  period: bigint;
  submittedAt: bigint;
  finalizedAt: bigint;
  attested: boolean;
}

export function receiptId(ctx: Ctx, r: ReceiptFields): Hex {
  return keccak256(
    encodePacked(
      ["string", "uint256", "address", "uint64", "bytes32", "bytes32", "bytes32", "uint64", "uint64", "uint64", "bool"],
      [
        RECEIPT_DOMAIN,
        BigInt(ctx.chainId),
        ctx.settlement,
        r.index,
        r.headerHash,
        r.stateRoot,
        r.dataHash,
        r.period,
        r.submittedAt,
        r.finalizedAt,
        r.attested,
      ],
    ),
  );
}
