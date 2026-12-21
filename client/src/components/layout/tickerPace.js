// The top bar's ticker moves at a steady reading pace, however many channels
// are in it: its duration comes from how wide one copy of the list is.
export const TICKER_PX_PER_SECOND = 30;

export function tickerSeconds(loopWidthPx, pxPerSecond = TICKER_PX_PER_SECOND) {
  if (!Number.isFinite(loopWidthPx) || loopWidthPx <= 0) return 120;
  return Math.max(20, Math.round(loopWidthPx / pxPerSecond));
}
