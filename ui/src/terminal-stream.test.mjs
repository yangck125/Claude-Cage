import test from "node:test";
import assert from "node:assert/strict";
import xterm from "@xterm/xterm";
import { openTerminalStream, updateTruncatedInteractive } from "./terminal-stream.mjs";

function fixture(t, pendingControl = () => false) {
  const sockets = [],
    written = [],
    pending = [],
    restored = [],
    connections = [];
  const readiness = [];
  class Socket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
    }
    open() {
      this.readyState = 1;
      this.onopen?.();
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
    send(value) {
      this.sent.push(JSON.parse(value));
    }
    message(value) {
      this.onmessage?.({
        data: value instanceof Uint8Array ? value : JSON.stringify(value),
      });
    }
  }
  const original = globalThis.WebSocket;
  globalThis.WebSocket = Socket;
  t.after(() => {
    globalThis.WebSocket = original;
  });
  const view = openTerminalStream({
    url: () => "ws://localhost/api/terminals/id/stream?connection=local",
    pendingControl,
    write(data, history, done) {
      written.push({ bytes: Buffer.from(data), history });
      pending.push(done);
    },
    restore(mode, done) {
      restored.push(mode);
      done();
    },
    control() {},
    connection(active, parked) {
      connections.push([active, parked]);
    },
    ended: () => false,
    ready(truncated) {
      readiness.push(truncated);
    },
  });
  return {
    view,
    sockets,
    written,
    restored,
    connections,
    pending,
    readiness,
    readyCount: () => readiness.length,
    flush() {
      while (pending.length) pending.shift()();
    },
  };
}

test("an unexpected close reconnects automatically with backoff, a completed session does not", async (t) => {
  const f = fixture(t);
  f.view.setVisible(true);
  f.sockets[0].open();
  f.sockets[0].close();
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.ok(f.sockets.length >= 2, "unexpected close must schedule a reconnect");
  f.view.close();
  const afterClose = f.sockets.length;
  f.sockets[afterClose - 1].close();
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(f.sockets.length, afterClose, "an explicit close must not reconnect");
});

test("a visible terminal recovers from a stalled renderer without a tab switch", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  f.view.setVisible(true);
  const first = f.sockets[0];
  first.open();
  first.message({ type: "replay", start: 0, end: 0, generation: "g", lease: "one" });
  first.message(Buffer.from("ok"));
  const burst = Buffer.alloc(1 << 20, 65);
  for (let i = 0; i < 11; i++) first.message(burst);
  assert.deepEqual(first.sent.at(-1), { type: "pause", position: 2 });
  f.flush();
  t.mock.timers.tick(1100);
  assert.equal(f.sockets.length, 2);
  const next = f.sockets[1];
  assert.equal(next.url.searchParams.get("after"), "2");
  assert.equal(next.url.searchParams.get("lease"), "one");
  next.open();
  next.message({ type: "replay", start: 2, end: 6, generation: "g", lease: "two" });
  next.message(Buffer.from("more"));
  f.flush();
  assert.equal(Buffer.concat(f.written.map(x => x.bytes)).toString(), "okmore");
  assert.equal(f.view.readyState, WebSocket.OPEN);
  f.view.close();
});

test("a hidden pane opens no socket and resumes only bytes its xterm hasn't consumed", (t) => {
  const f = fixture(t);
  f.view.setVisible(false);
  assert.equal(f.sockets.length, 0);
  f.view.setVisible(true);
  const one = f.sockets[0];
  one.open();
  const data = Buffer.alloc(49000, 65);
  one.message({
    type: "replay",
    start: 0,
    end: data.length,
    generation: "current",
    lease: "one",
  });
  one.message(data);
  const accepted = f.written[0].bytes.length;
  assert.equal(
    f.view.readyState,
    WebSocket.CLOSED,
    "input must wait for history parsing",
  );
  assert.ok(accepted > 0 && accepted < data.length);
  f.view.setVisible(false);
  assert.deepEqual(one.sent.at(-1), { type: "pause", position: accepted });
  one.message(Buffer.from("stale"));
  assert.equal(f.written.length, 1);
  f.view.setVisible(true);
  const two = f.sockets[1];
  assert.equal(two.url.searchParams.get("connection"), "local");
  assert.equal(two.url.searchParams.get("after"), String(accepted));
  assert.equal(two.url.searchParams.get("lease"), "one");
  two.open();
  two.message({
    type: "replay",
    start: accepted,
    end: data.length,
    generation: "current",
    lease: "two",
  });
  two.message(data.subarray(accepted));
  two.message(Buffer.from("live"));
  f.flush();
  assert.deepEqual(
    Buffer.concat(f.written.filter((x) => x.history).map((x) => x.bytes)),
    data,
  );
  assert.equal(
    Buffer.concat(
      f.written.filter((x) => !x.history).map((x) => x.bytes),
    ).toString(),
    "live",
  );
  assert.deepEqual(two.sent, [{ type: "caught-up" }]);
  assert.equal(f.view.readyState, WebSocket.OPEN);
  assert.deepEqual(f.restored, []);
  f.view.close();
});

test("failed authorization cannot reveal a cached screen, and a new unlock resets it", (t) => {
  const f = fixture(t);
  f.view.setVisible(true);
  const one = f.sockets[0];
  one.open();
  one.message({
    type: "replay",
    start: 0,
    end: 0,
    generation: "before-lock",
    lease: "first",
  });
  one.message(Buffer.from("private"));
  f.flush();
  f.view.setVisible(false);
  const shown = f.readyCount();
  f.view.setVisible(true);
  f.sockets[1].close(); // server rejected the HTTP upgrade
  assert.equal(f.readyCount(), shown);
  f.view.reconnect();
  const latest = f.sockets[2];
  latest.open();
  assert.equal(f.readyCount(), shown);
  latest.message({
    type: "replay",
    start: 99,
    end: 103,
    generation: "after-unlock",
    lease: "next",
    reset: true,
  });
  assert.deepEqual(f.restored, ["reset"]);
  assert.equal(f.view.readyState, WebSocket.CLOSED);
  latest.message(Buffer.from("tail"));
  f.flush();
  assert.ok(f.readyCount() > shown);
  assert.equal(f.view.readyState, WebSocket.OPEN);
  f.view.close();
});

test("a partial historical control keeps its guard until new live controls, including a split UTF-8 C1", (t) => {
  const f = fixture(t, () => true);
  f.view.setVisible(true);
  const socket = f.sockets[0];
  socket.open();
  socket.message({ type: "history" });
  socket.message(Buffer.from("\x1b]52;c;c3RhbGU="));
  socket.message(Buffer.from([7, 0xc2]));
  socket.message(Buffer.from([0x9b, 0x63])); // fresh C1 CSI followed by DA
  f.flush();
  assert.deepEqual(
    f.written
      .map(({ bytes, history }) => [Array.from(bytes), history])
      .slice(1),
    [
      [[7, 0xc2], true],
      [[0x9b], true],
      [[0x63], false],
    ],
  );
  f.view.close();
});

test("a truncated first screen needs repainting but a normal resume does not", (t) => {
  const f = fixture(t);
  f.view.setVisible(true);
  const first = f.sockets[0];
  first.open();
  const replay = { type: "replay", start: 80, end: 84, generation: "g", lease: "l" };
  first.message(replay);
  first.message(Buffer.from("tail"));
  assert.equal(f.readiness.length, 1);
  f.flush();
  assert.equal(f.readiness.at(-1), true);
  f.view.resize(160, 40, true);
  f.view.setVisible(false);
  assert.deepEqual(first.sent.filter(message => message.type === "resize"), [
    { type: "resize", cols: 159, rows: 40 },
    { type: "resize", cols: 160, rows: 40 },
  ]);
  f.view.setVisible(true);
  f.sockets[1].open();
  f.sockets[1].message({ ...replay, start: 84 });
  assert.equal(f.readiness.at(-1), false);
  f.view.close();
});

test("a truncated alternate screen stays out of normal scrollback and replay offsets", async (t) => {
  const terminal = new xterm.Terminal({ cols: 40, rows: 5 });
  t.after(() => terminal.dispose());
  const f = fixture(t);
  f.view.setVisible(true);
  const socket = f.sockets[0];
  socket.open();
  // The entry has fallen out of the server's tail. The exit is well past
  // the first 16 KiB write, followed by ordinary shell output.
  const frame = "\x1b[2J\x1b[Hredraw\r\n2\r\n3\r\n4\r\n5\r\n6".repeat(700);
  const data = Buffer.from(frame + "\x1b[?1049lResume\r\n$");
  const end = 100 + data.length;
  socket.message({ type: "replay", start: 100, end, generation: "g", lease: "l" });
  socket.message(data);
  f.flush();
  for (const { bytes, history } of f.written) {
    assert.equal(history, true);
    await new Promise(resolve => terminal.write(bytes, resolve));
  }
  const buffer = terminal.buffer.active;
  assert.equal(buffer.type, "normal");
  assert.equal(buffer.baseY, 0);
  assert.equal(buffer.getLine(0).translateToString(true), "Resume");
  assert.equal(buffer.getLine(1).translateToString(true), "$");
  assert.equal(f.view.readyState, WebSocket.OPEN);
  f.view.setVisible(false);
  assert.deepEqual(socket.sent.at(-1), { type: "pause", position: end });
  f.view.close();
});

test("ordinary resumes and complete alternate screens keep their original bytes", (t) => {
  const f = fixture(t);
  let start = 200;
  for (const text of ["before\x1b[?1049hfirst\x1b[?1049l\x1b[?1049h", "last\x1b[?1049lshell"]) {
    f.view.setVisible(true);
    const socket = f.sockets.at(-1);
    socket.open();
    const data = Buffer.from(text);
    socket.message({ type: "replay", start, end: start + data.length, generation: "g", lease: "l" });
    socket.message(data);
    f.flush();
    assert.deepEqual(f.written.at(-1).bytes, data);
    f.view.setVisible(false);
    start += data.length;
  }
  f.view.close();
});

test("an overflow marks the gap, while an older server's replay is treated as fresh history", (t) => {
  const f = fixture(t);
  f.view.setVisible(true);
  const one = f.sockets[0];
  one.open();
  one.message({
    type: "replay",
    start: 0,
    end: 0,
    generation: "current",
    lease: "one",
  });
  f.view.setVisible(false);
  f.view.setVisible(true);
  const two = f.sockets[1];
  two.open();
  two.message({
    type: "replay",
    start: 45,
    end: 49,
    generation: "current",
    lease: "two",
    gap: true,
  });
  two.message(Buffer.from("tail"));
  two.message(Buffer.from("now"));
  f.flush();
  assert.deepEqual(f.restored, ["gap"]);
  f.view.setVisible(false);
  f.view.setVisible(true);
  const legacy = f.sockets[2];
  legacy.open();
  legacy.message({ type: "history" });
  legacy.message(Buffer.from("old"));
  legacy.message(Buffer.from("new"));
  f.flush();
  assert.deepEqual(f.restored, ["gap", "reset"]);
  assert.deepEqual(
    f.written.map((x) => [x.bytes.toString(), x.history]),
    [
      ["tail", true],
      ["now", false],
      ["old", true],
      ["new", false],
    ],
  );
  f.view.close();
});

test("exceeding the 10 MB backlog cap parks the stalled socket and reconnects automatically", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  f.view.setVisible(true);
  const first = f.sockets[0];
  first.open();
  first.message({
    type: "replay",
    start: 0,
    end: 0,
    generation: "gen-1",
    lease: "lease-1",
  });
  // First write stays pending so subsequent frames accumulate in the backlog.
  first.message(new Uint8Array(1024));
  assert.equal(f.pending.length, 1);
  first.message(new Uint8Array((10 << 20) + 1));
  assert.equal(first.readyState, WebSocket.CLOSED);
  assert.deepEqual(f.connections.at(-1), [false, true]);
  assert.deepEqual(first.sent.at(-1), { type: "pause", position: 1024 });
  t.mock.timers.tick(1000);
  assert.equal(f.sockets.length, 2, "backlog overflow must schedule automatic reconnect");
  const second = f.sockets[1];
  assert.equal(second.url.searchParams.get("after"), "1024");
  assert.equal(second.url.searchParams.get("generation"), "gen-1");
  assert.equal(second.url.searchParams.get("lease"), "lease-1");
  // Finishing the stalled write from the dropped socket lets the new socket pump normally.
  f.flush();
  second.open();
  second.message({
    type: "replay",
    start: 1024,
    end: 1024,
    generation: "gen-1",
    lease: "lease-2",
  });
  second.message(Buffer.from("recovered"));
  f.flush();
  assert.equal(f.written.at(-1).bytes.toString(), "recovered");
  assert.equal(f.view.readyState, WebSocket.OPEN);
  f.view.close();
});

test("updateTruncatedInteractive detects active TUI tails even when startup modes rolled off", () => {
  assert.equal(updateTruncatedInteractive(false, "npm test\r\nPASS\r\n$ "), false);
  assert.equal(updateTruncatedInteractive(false, "\x1b[18;3Hthinking..."), true);
  assert.equal(updateTruncatedInteractive(true, "more streamed text"), true);
  assert.equal(updateTruncatedInteractive(true, "\x1b[?1049lResume this session\r\n$ "), false);
  assert.equal(updateTruncatedInteractive(false, "$ claude\r\n\x1b[?1049h"), true);
  assert.equal(updateTruncatedInteractive(false, "\x1b[?1049l$ vim\r\n\x1b[2;1H~"), true);
});

test("openTerminalStream reports truncated interactive TUI tails to ready", (t) => {
  const readyCalls = [];
  const sockets = [];
  const pending = [];
  class Socket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
    open() { this.readyState = 1; this.onopen?.(); }
    close() { this.readyState = 3; this.onclose?.(); }
    send(value) { this.sent.push(JSON.parse(value)); }
    message(data) { this.onmessage?.({ data: Buffer.isBuffer(data) ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : JSON.stringify(data) }); }
  }
  const previous = globalThis.WebSocket;
  globalThis.WebSocket = Socket;
  t.after(() => { globalThis.WebSocket = previous; });
  const view = openTerminalStream({
    url: () => "ws://127.0.0.1/api/terminals/t/stream",
    write: (_bytes, _history, done) => pending.push(done),
    pendingControl: () => false,
    restore: (_mode, done) => pending.push(done),
    control: () => {},
    connection: () => {},
    ready: (truncated, interactive) => readyCalls.push([truncated, interactive]),
    ended: () => false,
  });
  view.setVisible(true);
  sockets[0].open();
  const payload = Buffer.from("\x1b[24;1Hpartial update");
  sockets[0].message({ type: "replay", start: 512000, end: 512000 + payload.length, generation: "g", lease: "l" });
  sockets[0].message(payload);
  while (pending.length) pending.shift()();
  assert.deepEqual(readyCalls.at(-1), [true, true]);
  view.close();
});
