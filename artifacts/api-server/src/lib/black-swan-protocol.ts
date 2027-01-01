export type BlackSwanStatus = {
  mode: "NORMAL" | "CAUTION" | "EMERGENCY";
  allowNewEntries: boolean;
  reason: string;
  btcMove1mPercent: number | null;
  btcMove5mPercent: number | null;
  btcChange24hPercent: number | null;
  cooldownUntil: string | null;
  updatedAt: string;
};

type Sample = { at: number; price: number };
const btcSamples: Sample[] = [];
let cooldownUntil = 0;
let latest24hChange: number | null = null;
let lastBtcUpdate = 0;
let reason = "Waiting for live BTCUSDT market data";

function moveSince(now: number, windowMs: number): number | null {
  const latest = btcSamples[btcSamples.length - 1];
  if (!latest) return null;
  const earlier = [...btcSamples].reverse().find(sample => sample.at <= now - windowMs);
  if (!earlier || earlier.price <= 0) return null;
  return ((latest.price - earlier.price) / earlier.price) * 100;
}

export function observeBlackSwanBtcPrice(price: number, change24hPercent: number | null, at = Date.now()): void {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(at)) return;
  btcSamples.push({ at, price });
  while (btcSamples.length && btcSamples[0].at < at - 6 * 60_000) btcSamples.shift();
  latest24hChange = change24hPercent != null && Number.isFinite(change24hPercent) ? change24hPercent : null;
  lastBtcUpdate = at;
  const oneMinute = moveSince(at, 60_000);
  const fiveMinutes = moveSince(at, 5 * 60_000);
  if ((oneMinute != null && oneMinute <= -2.5) ||
      (fiveMinutes != null && fiveMinutes <= -4.5) ||
      (latest24hChange != null && latest24hChange <= -8)) {
    cooldownUntil = Math.max(cooldownUntil, at + 15 * 60_000);
    reason = oneMinute != null && oneMinute <= -2.5
      ? "BTC fell at least 2.5% within 1 minute"
      : fiveMinutes != null && fiveMinutes <= -4.5
        ? "BTC fell at least 4.5% within 5 minutes"
        : "BTC 24-hour change is -8% or worse";
  } else if (at >= cooldownUntil) {
    reason = "No configured BTC shock threshold currently breached";
  }
}

export function getBlackSwanStatus(now = Date.now()): BlackSwanStatus {
  const oneMinute = moveSince(now, 60_000);
  const fiveMinutes = moveSince(now, 5 * 60_000);
  const fresh = lastBtcUpdate > 0 && now - lastBtcUpdate >= 0 && now - lastBtcUpdate <= 15_000;
  const emergency = cooldownUntil > now;
  const mode = emergency ? "EMERGENCY" : !fresh ? "CAUTION" : "NORMAL";
  return {
    mode,
    allowNewEntries: mode === "NORMAL",
    reason: emergency ? reason : !fresh ? "BTC market feed is stale or not yet available; new entries are blocked" : reason,
    btcMove1mPercent: oneMinute,
    btcMove5mPercent: fiveMinutes,
    btcChange24hPercent: latest24hChange,
    cooldownUntil: emergency ? new Date(cooldownUntil).toISOString() : null,
    updatedAt: new Date(now).toISOString(),
  };
}
