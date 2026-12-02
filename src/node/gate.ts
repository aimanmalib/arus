// One sequencer key, three users that send with it: a demo run, the settlement loop (finalize, withdrawals, answers)
// and the classical-key drill. They take turns. The drill must never share a moment with the others: an EVM window the
// others opened would let the stolen key send, and their fees would show up in the drill's balance.

export type Holder = "run" | "settle" | "drill";

export class Gate {
  private holder: Holder | null = null;

  /** Take the gate for `who`; false when someone already holds it. */
  take(who: Holder): boolean {
    if (this.holder !== null) return false;
    this.holder = who;
    return true;
  }

  /** Give the gate back; only its holder can. */
  release(who: Holder): void {
    if (this.holder === who) this.holder = null;
  }

  get heldBy(): Holder | null {
    return this.holder;
  }
}
