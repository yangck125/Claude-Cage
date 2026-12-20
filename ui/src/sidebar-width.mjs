export const DEFAULT_SIDEBAR_WIDTH = 272;
export const MIN_SIDEBAR_WIDTH = 144;
export const MAX_SIDEBAR_WIDTH = 520;
export const SIDEBAR_WIDTH_STEP = 16;

export function maxSidebarWidth(viewportWidth) {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return MAX_SIDEBAR_WIDTH;
  const half = Math.floor(viewportWidth * 0.48);
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, half));
}

export function clampSidebarWidth(value, viewportWidth) {
  const num = Number(value);
  const max = maxSidebarWidth(viewportWidth);
  if (!Number.isFinite(num) || num <= 0) return Math.round(Math.max(MIN_SIDEBAR_WIDTH, Math.min(max, DEFAULT_SIDEBAR_WIDTH)));
  return Math.round(Math.max(MIN_SIDEBAR_WIDTH, Math.min(max, num)));
}

export function nextSidebarWidth(startWidth, deltaX, rtl, viewportWidth) {
  const signedDelta = rtl ? -deltaX : deltaX;
  return clampSidebarWidth(Math.max(MIN_SIDEBAR_WIDTH, startWidth + signedDelta), viewportWidth);
}
