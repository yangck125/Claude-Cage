// ESC or a UTF-8 C1 starts a new control or terminates the old one. Parse
// that byte under the old guard: it can dispatch a pending OSC/DCS. The
// following bytes belong to live output and may contain new device queries.
function nextLiveControl(bytes, liveC1Lead) {
  let previous = liveC1Lead ? 0xc2 : 0;
  for (let i = 0; i < bytes.length; i++) {
    const value = bytes[i];
    if (value === 0x1b || (previous === 0xc2 && value >= 0x80 && value < 0xa0))
      return i + 1;
    previous = value;
  }
  return 0;
}

// The server sends a fresh or gapped history tail in one binary frame. Look
// across the whole frame before splitting it into parser writes. If its first
// screen switch is an exit, the matching entry fell off the front of the tail.
function restoreAlternateScreen(frame, chunk) {
  const text = new TextDecoder().decode(frame);
  const mode = /(?:\x1b\[|\x9b)\?(?:\d+;)*(47|1047|1049)(?:;\d+)*([hl])/.exec(text);
  if (mode?.[2] !== "l") return chunk;
  const enter = new TextEncoder().encode("\x1b[?" + mode[1] + "h");
  const output = new Uint8Array(enter.length + chunk.length);
  output.set(enter);
  output.set(chunk, enter.length);
  return output;
}

// Detect a truncated history tail that ends inside an active full-screen TUI
// even when its startup mode flags (?1049h, ?1000h, ?25l) rolled off the front.
export function updateTruncatedInteractive(previous, text) {
  if (!text) return previous;
  let lastAlt = null;
  const altPattern = /(?:\x1b\[|\x9b)\?(?:\d+;)*(47|1047|1049)(?:;\d+)*([hl])/g;
  for (let match; (match = altPattern.exec(text)); ) {
    lastAlt = { index: match.index + match[0].length, action: match[2] };
  }
  if (lastAlt?.action === "h") return true;
  const tail = lastAlt ? text.slice(lastAlt.index) : text;
  if (/(?:\x1b\[|\x9b)\d+;\d+[Hf]/.test(tail)) return true;
  return lastAlt?.action === "l" ? false : previous;
}

// Each visible pane owns one output stream. Keep its xterm on hide, but only
// park the position already submitted to the parser; queued network frames
// can safely be fetched again. At most one small write finishes after hiding.
export function openTerminalStream({
  url,
  write,
  pendingControl,
  restore,
  control,
  connection,
  ready,
  ended,
}) {
  let link = null,
    visible = false,
    cursor = null,
    writing = false,
    seen = false;
  let backlog = [],
    outstanding = 0,
    drain = 0;
  let historyMayContinue = false,
    liveC1Lead = false;
  let truncated = false,
    truncatedInteractive = false;
  let restoreSize = null;
  let retry = null,
    retryDelay = 1000,
    closed = false;
  const open = () => link?.ws.readyState === WebSocket.OPEN;
  const clearRetry = () => {
    if (retry !== null) {
      clearTimeout(retry);
      retry = null;
    }
  };
  const scheduleReconnect = () => {
    if (!visible || retry !== null || link || closed) return;
    retry = setTimeout(() => {
      retry = null;
      connect();
    }, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 15000);
  };
  const notifyReady = () => {
    if (
      !link ||
      !visible ||
      !link.initialized ||
      writing ||
      link.remaining > 0 ||
      link.ready
    )
      return;
    link.ready = true;
    if (cursor?.lease && open())
      link.ws.send(JSON.stringify({ type: "caught-up" }));
    ready(truncated, truncatedInteractive);
    truncated = false;
    truncatedInteractive = false;
  };
  const pump = () => {
    if (!visible || writing || !link) return;
    while (drain < backlog.length && backlog[drain].done) drain++;
    if (drain > 64 && drain < backlog.length && drain * 2 >= backlog.length) {
      backlog = backlog.slice(drain);
      drain = 0;
    }
    if (drain === backlog.length) {
      backlog = [];
      drain = 0;
      notifyReady();
      return;
    }
    const item = backlog[drain],
      owner = link;
    if (item.restore) {
      historyMayContinue = liveC1Lead = false;
      item.done = true;
      writing = true;
      restore(item.restore, () => {
        writing = false;
        pump();
      });
      return;
    }
    // Publish readiness before the first live response, even when that frame
    // arrived on the wire before xterm finished parsing the history.
    if (!item.history) notifyReady();
    let chunk = item.data.subarray(item.at, item.at + (16 << 10));
    const continuation =
      !item.history && historyMayContinue && pendingControl();
    const boundary = continuation ? nextLiveControl(chunk, liveC1Lead) : 0;
    if (boundary) chunk = chunk.subarray(0, boundary);
    historyMayContinue = item.history || (continuation && !boundary);
    liveC1Lead = continuation && !boundary && chunk.at(-1) === 0xc2;
    // The local screen transition must never advance the server byte cursor.
    const output = item.truncatedStart && item.at === 0
      ? restoreAlternateScreen(item.data, chunk)
      : chunk;
    item.at += chunk.length;
    outstanding -= chunk.length;
    if (item.at === item.data.length) {
      item.done = true;
      item.data = null;
    }
    if (cursor) cursor.position += chunk.length;
    writing = true;
    write(output, item.history || continuation, () => {
      writing = false;
      if (link === owner && item.history) owner.remaining -= chunk.length;
      pump();
    });
  };
  function drop(park) {
    restoreSize?.();
    const old = link;
    link = null;
    backlog = [];
    outstanding = 0;
    drain = 0;
    if (old) {
      if (park && cursor?.lease && old.ws.readyState === WebSocket.OPEN) {
        old.ws.send(
          JSON.stringify({ type: "pause", position: cursor.position }),
        );
      }
      old.ws.close();
    }
    connection(false, park);
  }
  function connect() {
    clearRetry();
    if (!visible || link || closed) return;
    const address = new URL(url());
    address.searchParams.set("replay", "1");
    if (cursor) {
      address.searchParams.set("after", String(cursor.position));
      address.searchParams.set("generation", cursor.generation);
      address.searchParams.set("lease", cursor.lease);
    }
    const ws = new WebSocket(address);
    const current = {
      ws,
      initialized: false,
      ready: false,
      remaining: 0,
      historyNext: false,
      modern: false,
    };
    link = current;
    ws.binaryType = "arraybuffer";
    const initializeLegacy = () => {
      if (current.initialized) return;
      current.initialized = true;
      cursor = null;
      if (seen) backlog.push({ restore: "reset" });
      seen = true;
    };
    ws.onopen = () => {
      if (link !== current) return;
      retryDelay = 1000;
      connection(true, false);
      // Legacy services can have no history and wait for the first keystroke.
      if (!seen) ready();
      else if (!cursor) {
        initializeLegacy();
        pump();
      }
    };
    ws.onmessage = (event) => {
      if (!visible || link !== current) return;
      if (typeof event.data === "string") {
        let state;
        try {
          state = JSON.parse(event.data);
        } catch {
          return;
        }
        if (state.type === "replay") {
          if (
            current.modern ||
            !Number.isSafeInteger(state.start) ||
            !Number.isSafeInteger(state.end) ||
            state.start < 0 ||
            state.end < state.start ||
            typeof state.generation !== "string" ||
            !state.generation
          ) {
            drop(false);
            return;
          }
          current.initialized = current.modern = true;
          current.remaining = state.end - state.start;
          current.received = state.start;
          current.end = state.end;
          // A positive offset is normal on resume. Only a missing prefix
          // leaves a fresh screen without the application's initial paint.
          if (!cursor || state.reset || state.gap) {
            truncated = state.start > 0;
            truncatedInteractive = false;
            current.truncatedStart = truncated;
          }
          if (state.reset || (seen && !cursor))
            backlog.push({ restore: "reset" });
          else if (state.gap) backlog.push({ restore: "gap" });
          seen = true;
          cursor = {
            position: state.start,
            generation: state.generation,
            lease: state.lease || "",
          };
          pump();
        } else if (state.type === "history") {
          initializeLegacy();
          current.historyNext = true;
        } else {
          if (state.type === "terminal-end") current.completed = true;
          control(state);
        }
        return;
      }
      initializeLegacy();
      const bytes = new Uint8Array(event.data);
      const historical = current.modern
        ? current.received < current.end
        : current.historyNext;
      if (current.modern) current.received += bytes.length;
      else if (historical) current.remaining += bytes.length;
      current.historyNext = false;
      if (bytes.length) {
        outstanding += bytes.length;
        // A stalled renderer must not retain an unbounded JavaScript queue.
        if (outstanding > 10 << 20) {
          drop(true);
          if (!current.completed && !ended()) scheduleReconnect();
          return;
        }
        const truncatedStart = historical && current.truncatedStart;
        current.truncatedStart = false;
        if (historical && truncated) {
          truncatedInteractive = updateTruncatedInteractive(
            truncatedInteractive,
            new TextDecoder().decode(bytes),
          );
        }
        backlog.push({ data: bytes, at: 0, history: historical, truncatedStart });
      }
      pump();
    };
    ws.onclose = () => {
      if (link !== current) return;
      restoreSize?.();
      const unexpected = !current.completed && !ended();
      if (unexpected) {
        link = null;
        backlog = [];
        outstanding = 0;
        drain = 0;
      }
      connection(false, false);
      pump(); // A completed PTY may close before its final frame is painted.
      if (unexpected) scheduleReconnect();
    };
  }
  return {
    get readyState() {
      return open() && (link.ready || !seen)
        ? WebSocket.OPEN
        : WebSocket.CLOSED;
    },
    send(data) {
      if (open() && (link.ready || !seen)) link.ws.send(data);
    },
    resize(cols, rows, repaint = false) {
      restoreSize?.(true);
      const sendSize = (width) => {
        this.send(JSON.stringify({ type: "resize", cols: width, rows }));
      };
      if (!repaint || cols <= 2 || cols >= 600 || rows <= 1 || rows >= 400) {
        sendSize(cols);
        return;
      }
      // An unchanged size won't signal the PTY. Give the program time to
      // observe the narrower width before restoring the actual grid.
      sendSize(cols - 1);
      const timer = setTimeout(() => restoreSize(), 250);
      restoreSize = (superseded = false) => {
        clearTimeout(timer);
        restoreSize = null;
        if (!superseded) sendSize(cols);
      };
    },
    setVisible(value) {
      if (value === visible) return;
      visible = value;
      if (value) connect();
      else {
        clearRetry();
        if (link) drop(true);
      }
    },
    reconnect() {
      clearRetry();
      retryDelay = 1000;
      drop(false);
      connect();
    },
    close() {
      visible = false;
      closed = true;
      clearRetry();
      drop(false);
    },
  };
}
