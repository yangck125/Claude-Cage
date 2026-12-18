// xterm's DOM renderer normally replaces every span twice on a wheel scroll:
// once for the viewport and again for the selection, even when it is empty.
function reuseHistoryRows(terminal, renderer) {
  const core = terminal._core;
  const renderRows = renderer.renderRows;
  const select = renderer.handleSelectionChanged;
  let selection = false;
  let previous;
  function invalidate() {
    previous = undefined;
  }

  renderer.handleSelectionChanged = function (start, end, column) {
    const selected = Boolean(start && end && (start[0] !== end[0] || start[1] !== end[1]));
    if (!selected && !selection) return;
    selection = selected;
    invalidate();
    select.call(this, start, end, column);
  };

  renderer.renderRows = function (start, end) {
    const buffer = core.buffer;
    const rows = this._rowElements;
    const top = buffer.ydisp;
    if (selection || core.linkifier?.currentLink || !buffer.ybase || start !== 0 ||
        end !== terminal.rows - 1 || rows.length !== terminal.rows) {
      invalidate();
      return renderRows.call(this, start, end);
    }

    // A full ring buffer can drop lines during a gesture, so match line
    // objects instead of row numbers. Keep at most one screen of references.
    const last = previous;
    const lines = rows.map((_, i) => buffer.lines.get(top + i));
    previous = { top, lines, history: Math.min(buffer.ybase - top, rows.length) };
    if (!last?.lines.length || last.top === top) return renderRows.call(this, start, end);

    const oldStart = Math.max(0, last.lines.indexOf(lines[0]));
    const newStart = Math.max(0, lines.indexOf(last.lines[0]));
    const overlap = Math.min(last.lines.length - oldStart, lines.length - newStart);
    for (let i = 0; i < overlap; i++) {
      if (last.lines[oldStart + i] !== lines[newStart + i]) return renderRows.call(this, start, end);
    }

    // Keep xterm's row array and the actual DOM in the same order for links,
    // selections, resize and cursor updates. Only paint the uncovered ends.
    if (oldStart) {
      const moved = rows.splice(0, oldStart);
      rows.at(-1).after(...moved);
      rows.push(...moved);
    } else if (newStart) {
      const moved = rows.splice(-newStart);
      rows[0].before(...moved);
      rows.unshift(...moved);
    }
    if (newStart) renderRows.call(this, 0, newStart - 1);
    if (newStart + overlap <= end) renderRows.call(this, newStart + overlap, end);
  };

  const resize = terminal.onResize(invalidate);
  const bufferChange = terminal.buffer.onBufferChange(invalidate);
  const options = core.optionsService.onOptionChange(invalidate);
  // Live lines (including the cursor) can change in place between frames.
  // Once output arrives, only the immutable history remains reusable.
  const output = terminal.onWriteParsed(() => {
    // At the top of a full ring, new output evicts visible lines without
    // changing ydisp. The old DOM can no longer be reused on the next scroll.
    const buffer = core.buffer;
    if (buffer.ydisp === 0 && buffer.ybase && buffer.lines.isFull) {
      invalidate();
      terminal.refresh(0, terminal.rows - 1);
      return;
    }
    if (previous) previous.lines.length = previous.history;
  });
  return () => {
    renderer.renderRows = renderRows;
    renderer.handleSelectionChanged = select;
    resize.dispose();
    bufferChange.dispose();
    options.dispose();
    output.dispose();
  };
}

// Keep xterm's track and thumb geometry, but map the pointer directly to
// a buffer row. This avoids accumulating pixel rounding at the endpoints.
function enableHistoryBar(terminal, reset) {
  const track = terminal.element.querySelector(".xterm-scrollable-element > .scrollbar.vertical");
  const thumb = track?.querySelector(".slider");
  if (!thumb) return;
  let drag;
  function update() {
    const buffer = terminal.buffer.active;
    const visible = buffer.type === "normal" && buffer.baseY > 0;
    track.toggleAttribute("data-history", visible);
    if (!visible) return finish();
    // xterm rounds the slider to whole pixels, which can leave it pinned
    // for several rows on long histories. Keep fractional progress here.
    thumb.style.setProperty("--history-position", (100 * buffer.viewportY / buffer.baseY) + "%");
  }
  function move(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    // Rebase the grip at either end so reversing direction moves the thumb
    // as soon as the pointer comes back inside the track.
    const y = Math.max(0, Math.min(drag.height, event.clientY - drag.top));
    drag.grab = Math.max(y - drag.travel, Math.min(drag.grab, y));
    const offset = y - drag.grab;
    terminal.scrollToLine(Math.round(offset / drag.travel * terminal.buffer.active.baseY));
  }
  function start(event) {
    if (event.button !== 0 || drag || !track.hasAttribute("data-history")) return;
    const rail = track.getBoundingClientRect();
    const rect = thumb.getBoundingClientRect();
    const travel = rail.height - rect.height;
    if (travel <= 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    reset();
    const inside = event.clientY >= rect.top && event.clientY <= rect.bottom;
    const grab = inside ? event.clientY - rect.top : rect.height / 2;
    drag = { pointerId: event.pointerId, top: rail.top, height: rail.height, grab, travel };
    track.setPointerCapture(event.pointerId);
    if (!inside) move(event);
  }
  function finish(event) {
    if (!drag || (event && event.pointerId !== drag.pointerId)) return;
    if (track.hasPointerCapture(drag.pointerId)) track.releasePointerCapture(drag.pointerId);
    drag = null;
  }
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  track.addEventListener("pointerdown", start, options);
  track.addEventListener("pointermove", move, options);
  track.addEventListener("pointerup", finish, options);
  track.addEventListener("pointercancel", finish, options);
  track.addEventListener("lostpointercapture", finish, options);
  const rendered = terminal.onRender(update);
  const bufferChange = terminal.buffer.onBufferChange(update);
  return () => {
    finish();
    controller.abort();
    rendered.dispose();
    bufferChange.dispose();
    track.removeAttribute("data-history");
    thumb.style.removeProperty("--history-position");
  };
}

// Use the same whole-row thresholds for scrollback, alternate screens and
// mouse reports. xterm otherwise emits at most one key/report per event.
export function enableMacScroll(terminal) {
  const core = terminal._core;
  const renderer = core?._renderService?._renderer?.value;
  if (!renderer?._rowFactory?.createRow || !renderer._rowElements) return;
  const restoreRenderer = reuseHistoryRows(terminal, renderer);
  let gesture;
  let lastTime = 0;
  let distance = 0;
  function reset() {
    distance = 0;
  }

  function scrollRows(event, height) {
    const native = window.cageScrollGesture;
    // A new native gesture resets the origin. In a standalone browser the
    // DOM doesn't expose AppKit phases, so use a gap between wheel events.
    if (native !== gesture || (!native && event.timeStamp - lastTime > 150)) reset();
    gesture = native;
    lastTime = event.timeStamp;
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE || native?.precise === false) {
      const ticks = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY : event.deltaY / 40;
      return Math.sign(ticks) * Math.trunc(Math.max(1, Math.abs(ticks)) * 3);
    }

    // Count crossings in both directions, including an immediate reversal
    // across the last boundary. Keep the origin within one screen.
    const before = Math.trunc(distance / height);
    distance += event.deltaY;
    const rows = Math.trunc(distance / height) - before;
    distance %= terminal.rows * height;
    return rows;
  }

  function wheel(event) {
    if (event.defaultPrevented || !event.deltaY || event.deltaMode === WheelEvent.DOM_DELTA_PAGE ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const height = core._renderService.dimensions.css.cell.height;
    if (!height) return;
    event.preventDefault();
    event.stopPropagation();
    const buffer = terminal.buffer.active;
    // A mouse report is terminal input and can snap xterm to the live row.
    // While browsing history, keep scrolling locally until the live edge.
    const mouse = terminal.modes.mouseTrackingMode !== "none";
    const history = buffer.type === "normal" && buffer.baseY > 0 &&
      (!mouse || buffer.viewportY < buffer.baseY || event.target.closest("[data-history]"));
    if (history && ((buffer.viewportY === 0 && event.deltaY < 0) ||
        (buffer.viewportY === buffer.baseY && event.deltaY > 0))) {
      reset();
      return;
    }
    const rows = scrollRows(event, height);
    if (!rows) return;

    if (history) {
      terminal.scrollLines(rows);
      if (buffer.viewportY === 0 || buffer.viewportY === buffer.baseY) reset();
    } else if (mouse) {
      const coords = core._mouseService.getMouseReportCoords(event, core.screenElement);
      if (!coords) return;
      // xterm's mouse encoder handles SGR, pixel and legacy coordinates.
      // It converts each report to 1-based coordinates in place.
      for (let i = 0; i < Math.abs(rows); i++) {
        core.coreMouseService.triggerMouseEvent({ ...coords, button: 4, action: rows < 0 ? 0 : 1 });
      }
    } else if (buffer.type === "alternate") {
      const prefix = terminal.modes.applicationCursorKeysMode ? "\x1bO" : "\x1b[";
      terminal.input((prefix + (rows < 0 ? "A" : "B")).repeat(Math.abs(rows)));
    }
  }

  const disposeHistoryBar = enableHistoryBar(terminal, reset);
  const resize = terminal.onResize(reset);
  const bufferChange = terminal.buffer.onBufferChange(reset);
  terminal.element.addEventListener("wheel", wheel, { capture: true, passive: false });
  return () => {
    terminal.element.removeEventListener("wheel", wheel, true);
    disposeHistoryBar?.();
    resize.dispose();
    bufferChange.dispose();
    restoreRenderer();
  };
}
