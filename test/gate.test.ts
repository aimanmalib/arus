// The gate the server puts in front of the sequencer key: a run, the settlement loop and the classical-key drill take
// turns, so the drill never runs while a window the others opened is live.
import { describe, expect, it } from "vitest";
import { Gate } from "../src/node/gate.js";

describe("gate", () => {
  it("refuses the drill while a run holds the key, and a run while the drill does", () => {
    const g = new Gate();
    expect(g.take("run")).toBe(true);
    expect(g.take("drill")).toBe(false);
    expect(g.take("settle")).toBe(false);
    g.release("run");
    expect(g.take("drill")).toBe(true);
    expect(g.take("run")).toBe(false);
    expect(g.take("settle")).toBe(false);
    expect(g.heldBy).toBe("drill");
  });

  it("only the holder can give it back", () => {
    const g = new Gate();
    g.take("settle");
    g.release("drill");
    expect(g.heldBy).toBe("settle");
    g.release("settle");
    expect(g.heldBy).toBe(null);
    expect(g.take("drill")).toBe(true);
  });
});
