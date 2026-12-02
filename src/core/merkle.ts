// Binary Merkle tree over leaf hashes, padded with zero hashes to a power of two. Node = keccak256(left || right).
// Mirrors ArusSettlement._inBatch: the path runs from the leaf up; bit d of the index says which side the node is on.
import { concat, keccak256, type Hex } from "viem";

const ZERO: Hex = `0x${"00".repeat(32)}`;

export function depthOf(count: number): number {
  let d = 0;
  while (1 << d < count) d++;
  return d;
}

function levelsOf(leaves: Hex[]): Hex[][] {
  if (leaves.length === 0) throw new Error("no leaves");
  const size = 1 << depthOf(leaves.length);
  let level = [...leaves, ...Array<Hex>(size - leaves.length).fill(ZERO)];
  const levels = [level];
  while (level.length > 1) {
    const up: Hex[] = [];
    for (let i = 0; i < level.length; i += 2) up.push(keccak256(concat([level[i], level[i + 1]])));
    levels.push(up);
    level = up;
  }
  return levels;
}

export function rootOf(leaves: Hex[]): Hex {
  const levels = levelsOf(leaves);
  return levels[levels.length - 1][0];
}

export function pathOf(leaves: Hex[], index: number): Hex[] {
  const levels = levelsOf(leaves);
  const path: Hex[] = [];
  let i = index;
  for (let d = 0; d < levels.length - 1; d++) {
    path.push(levels[d][i ^ 1]);
    i >>= 1;
  }
  return path;
}

export function verifyPath(leaf: Hex, index: number, path: Hex[], root: Hex): boolean {
  let node = leaf;
  let i = index;
  for (const sib of path) {
    node = keccak256(i & 1 ? concat([sib, node]) : concat([node, sib]));
    i >>= 1;
  }
  return node === root;
}
