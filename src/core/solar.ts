// Simulated smart meters. Each household exports what its rooftop panels make beyond its own load, read every 15
// minutes. The meters replay a sample day (config/arus.json "replay"): the same inputs always give the same Wh.
// The weather is deterministic noise from a hash of the slot, shared by the street, with a small per-house spread.
import { keccak256, toHex } from "viem";
import { SLOT_SECONDS } from "./messages.js";

export interface HouseProfile {
  kWp: number;
  baseLoadW: number;
}

function unit(...parts: (string | number | bigint)[]): number {
  const h = keccak256(toHex(parts.join("|")));
  return Number(BigInt(h.slice(0, 14)) % 1_000_000n) / 1_000_000;
}

/** Wh exported in the 15-minute slot that starts at unix second `slot`, local time = UTC + `utcOffsetMinutes`. */
export function exportedWh(house: HouseProfile, houseIndex: number, slot: bigint, utcOffsetMinutes: number): number {
  const localSeconds = Number(slot) + utcOffsetMinutes * 60;
  const hour = ((localSeconds % 86_400) + 86_400) % 86_400 / 3600 + 0.125; // middle of the slot
  const day = Math.floor(localSeconds / 86_400);
  const sun = hour > 7.1 && hour < 19.2 ? Math.sin((Math.PI * (hour - 7.1)) / 12.1) : 0;
  const cloud = 0.55 + 0.45 * unit("cloud", day, Math.floor(hour * 2)); // the street's sky, per half hour
  const storm = hour > 15 && unit("storm", day) < 0.5 ? 0.45 : 1; // afternoon thunderstorm on some days
  const spread = 0.93 + 0.07 * unit("house", houseIndex, slot);
  const madeW = house.kWp * 1000 * 0.82 * sun * cloud * storm * spread;
  const loadW = house.baseLoadW * (0.8 + 0.4 * unit("load", houseIndex, slot));
  return Math.max(0, Math.round(((madeW - loadW) * SLOT_SECONDS) / 3600));
}

/** The four (or periodSeconds / 900) slots of a period. */
export function slotsOf(period: bigint, periodSeconds: number): bigint[] {
  const n = periodSeconds / SLOT_SECONDS;
  return Array.from({ length: n }, (_, j) => period * BigInt(periodSeconds) + BigInt(j * SLOT_SECONDS));
}

/**
 * Replay calendar: the n-th period settled is hour firstHour + (n mod hours) of the day floor(n / hours) days BEFORE
 * firstDay. It walks back in time, so every period it names is already over (the contract refuses one that is not).
 */
export function replayPeriod(
  n: number,
  r: { firstDay: string; utcOffsetMinutes: number; firstHour: number; lastHour: number },
  periodSeconds: number,
): bigint {
  const hours = r.lastHour - r.firstHour + 1;
  const dayStartUtc = Date.parse(`${r.firstDay}T00:00:00Z`) / 1000 - r.utcOffsetMinutes * 60;
  const local = dayStartUtc - Math.floor(n / hours) * 86_400 + (r.firstHour + (n % hours)) * 3600;
  return BigInt(Math.floor(local / periodSeconds));
}
