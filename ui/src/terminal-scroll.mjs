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

// xterm 6 keeps a pixel scroll position but renders only the nearest whole
// line. Apply the remainder after xterm paints, using its existing frame queue
// so text, selection and cursor move together even during trackpad momentum.
export function enablePixelScroll(terminal) {
  const core = terminal._core;
  const viewport = core?._viewport?._scrollableElement;
  const render = core?._renderService;
  const renderer = render?._renderer?.value;
  const screen = core?.screenElement;
  // Only the pinned DOM renderer exposes the cell and row metrics we need.
  if (!screen || !viewport?.onScroll || !renderer?._rowFactory?.createRow || !renderer._rowContainer) return;

  const restoreRenderer = reuseHistoryRows(terminal, renderer);
  const edge = document.createElement("div");
  edge.style.position = "absolute";
  edge.style.overflow = "hidden";
  const container = screen.parentElement;
  const overflow = container.style.overflow;
  container.style.overflow = "clip";
  // Adjust the history viewport only. Mouse-reporting programs keep their
  // own wheel events and xterm's normal input sensitivity.
  viewport.updateOptions({ mouseWheelScrollSensitivity: 1.25 });

  // WebKit already sends acceleration and momentum in CSS pixels. xterm's
  // legacy wheelDelta path rounds each sample away from zero, so the same
  // gesture moves farther when split across more events. Keep the fraction
  // in the viewport and let xterm coalesce rendering at the next refresh.
  function scrollPixels(event) {
    if (event.defaultPrevented || event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL || !event.deltaY ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        !core.buffer.ybase || terminal.buffer.active.type !== "normal" || terminal.modes.mouseTrackingMode !== "none") return;
    const { scrollTop } = viewport.getScrollPosition();
    const limit = core.buffer.ybase * render.dimensions.css.cell.height;
    const next = Math.max(0, Math.min(limit, scrollTop + event.deltaY * 1.5));
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
    if (next !== scrollTop) viewport.setScrollPosition({ scrollTop: next });
  }
  terminal.element.addEventListener("wheel", scrollPixels, { capture: true, passive: false });

  let queued = false;
  let disposed = false;
  let edgeLine;
  function clear() {
    screen.style.transform = "";
    edge.remove();
    edgeLine = undefined;
  }

  function paint() {
    queued = false;
    if (disposed) return;
    const buffer = core.buffer;
    const { height, width } = render.dimensions.css.cell;
    const offset = buffer.ydisp * height - viewport.getScrollPosition().scrollTop;
    if (!height || Math.abs(offset) < 0.01 || Math.abs(offset) > height / 2 + 0.01 ||
        terminal.buffer.active.type !== "normal") {
      clear();
      return;
    }

    // Fill the exposed strip with one extra line, preserving ANSI colors,
    // wide characters and font metrics without touching the terminal buffer.
    const index = offset > 0 ? buffer.ydisp - 1 : buffer.ydisp + terminal.rows;
    const line = buffer.lines.get(index);
    if (!line) return clear();
    edge.style.top = (offset > 0 ? -height : terminal.rows * height) + "px";
    if (line !== edgeLine) {
      edge.style.height = edge.style.lineHeight = height + "px";
      edge.style.width = screen.style.width;
      edge.replaceChildren(...renderer._rowFactory.createRow(
        line, index, false, undefined, undefined, 0, false, width, renderer._widthCache, -1, -1,
      ));
      if (!edge.isConnected) renderer._rowContainer.appendChild(edge);
      edgeLine = line;
    }
    screen.style.transform = "translate3d(0," + offset + "px,0)";
  }

  function schedulePaint() {
    if (queued) return;
    queued = true;
    render.addRefreshCallback(paint);
  }
  const scroll = viewport.onScroll(schedulePaint);
  // A progress line can change in place while it is partially visible.
  const output = terminal.onWriteParsed(() => {
    if (!edgeLine) return;
    edgeLine = undefined;
    schedulePaint();
  });
  const resize = terminal.onResize(clear);
  const bufferChange = terminal.buffer.onBufferChange(clear);
  return () => {
    disposed = true;
    terminal.element.removeEventListener("wheel", scrollPixels, true);
    restoreRenderer();
    scroll.dispose();
    output.dispose();
    resize.dispose();
    bufferChange.dispose();
    clear();
    container.style.overflow = overflow;
  };
}
