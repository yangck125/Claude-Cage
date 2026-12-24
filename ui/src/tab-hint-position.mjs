const EDGE_MARGIN = 8;
const CURSOR_OFFSET_X = 12;
const CURSOR_OFFSET_Y = 18;
const CURSOR_FLIP_GAP = 10;

// Position a tooltip at the resting cursor position (Herdr/GPUI style),
// clamping within the viewport and flipping above the pointer near the bottom.
export function tabHintPosition(point, tip, viewport, fallbackBox) {
  const maxLeft = Math.max(EDGE_MARGIN, viewport.width - tip.width - EDGE_MARGIN);
  if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
    const left = Math.max(EDGE_MARGIN, Math.min(maxLeft, point.x + CURSOR_OFFSET_X));
    const below = point.y + CURSOR_OFFSET_Y;
    const top = below + tip.height <= viewport.height - EDGE_MARGIN
      ? below
      : Math.max(EDGE_MARGIN, point.y - tip.height - CURSOR_FLIP_GAP);
    return { left, top };
  }
  const left = Math.max(EDGE_MARGIN, Math.min(maxLeft, fallbackBox.left + (fallbackBox.width - tip.width) / 2));
  const top = fallbackBox.bottom + EDGE_MARGIN + tip.height <= viewport.height
    ? fallbackBox.bottom + EDGE_MARGIN
    : Math.max(EDGE_MARGIN, fallbackBox.top - tip.height - EDGE_MARGIN);
  return { left, top };
}
