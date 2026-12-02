import { describe, expect, it } from "vitest";
import { exportedWh, replayPeriod, slotsOf } from "../src/core/solar.js";

const replay = { firstDay: "2026-12-01", utcOffsetMinutes: 480, firstHour: 7, lastHour: 18 };
const house = { kWp: 6.1, baseLoadW: 900 };

describe("simulated meters", () => {
  it("replay starts at 07:00 Kuala Lumpur time on the first day, walks hour by hour, then goes back a day", () => {
    const p0 = replayPeriod(0, replay, 3600);
    expect(new Date(Number(p0) * 3600 * 1000).toISOString()).toBe("2026-11-30T23:00:00.000Z");
    expect(replayPeriod(1, replay, 3600)).toBe(p0 + 1n);
    // after 18:00 the next period is 07:00 the day before, so it is always in the past
    expect(replayPeriod(12, replay, 3600)).toBe(p0 - 24n);
  });

  it("four 15-minute slots per hour", () => {
    const s = slotsOf(10n, 3600);
    expect(s).toEqual([36000n, 36900n, 37800n, 38700n]);
  });

  it("exports nothing at night, something at noon, never more than the panels make", () => {
    const noon = BigInt(Date.parse("2026-12-01T05:00:00Z") / 1000); // 13:00 local
    const night = BigInt(Date.parse("2026-12-01T15:00:00Z") / 1000); // 23:00 local
    expect(exportedWh(house, 1, night, 480)).toBe(0);
    const wh = exportedWh(house, 1, noon, 480);
    expect(wh).toBeGreaterThan(0);
    expect(wh).toBeLessThanOrEqual((house.kWp * 1000) / 4);
    expect(exportedWh(house, 1, noon, 480)).toBe(wh); // same inputs, same reading
  });
});
