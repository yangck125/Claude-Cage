import assert from "node:assert/strict";
import test from "node:test";
import { AudioOutput } from "./audio-output-controller.mjs";
import { PCMQueue } from "./audio-worklet.js";

const flush = () => new Promise(resolve => setImmediate(resolve));
const format = { format: "s16le", sample_rate: 48000, channels: 2 };

function harness(t) {
  const h = { now: 0, requests: 0, wakeups: 0, timers: new Map(), sockets: [] };
  h.player = new AudioOutput(state => { h.state = state; }, () => {}, {
    now: () => h.now,
    setTimeout(fn, delay) { h.timers.set(fn, delay); return fn; },
    clearTimeout(fn) { h.timers.delete(fn); },
    async api() {
      h.requests++;
      if (h.offline) throw new Error("unavailable");
      return format;
    },
    socketURL: path => path,
    WebSocket: class {
      constructor() { h.sockets.push(this); }
      close() { this.onclose?.(); }
      header() { this.onmessage({ data: JSON.stringify(format) }); }
      send(data = new ArrayBuffer(3840)) { this.onmessage({ data }); }
    },
    AudioContext: class {
      audioWorklet = { addModule: async () => {} };
      createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
      async resume() { h.wakeups++; this.state = h.device = "running"; this.onstatechange(); }
      async suspend() { this.state = h.device = "suspended"; this.onstatechange(); }
      async close() { h.device = "closed"; }
    },
    AudioWorkletNode: class {
      port = { postMessage(data) {
        if (data === "reset") h.queue = new PCMQueue();
        else h.queue.push(data);
      } };
      connect(node) { h.queue = new PCMQueue(); return node; }
      disconnect() {}
    },
  });
  h.retry = async delay => {
    assert.deepEqual([...h.timers.values()], [delay]);
    const [fn] = h.timers.keys();
    h.timers.delete(fn);
    h.now += delay;
    fn();
    await flush();
  };
  t.after(() => h.player.close());
  return h;
}

test("gestures cannot bypass output backoff, hidden windows defer recovery and mute cancels it", async t => {
  const h = harness(t);
  h.offline = true;
  h.player.setActive(true);
  await flush();
  for (const delay of [2500, 5000, 10000, 20000, 40000, 60000]) {
    const before = h.requests;
    for (let i = 0; i < 30; i++) { h.player.activate(); await flush(); }
    assert.equal(h.requests, before);
    assert.equal(h.device, "suspended");
    await h.retry(delay);
    assert.equal(h.requests, before + 1);
  }
  const before = h.requests;
  h.player.setVisible(false);
  await h.retry(60000);
  assert.equal(h.requests, before);
  assert.equal(h.timers.size, 0);
  h.player.setVisible(true);
  await flush();
  assert.equal(h.requests, before + 1);
  assert.equal(h.wakeups, 1);
  h.player.setActive(false);
  assert.equal(h.timers.size, 0);
});

test("an audio header alone cannot defeat backoff, a stable stream can recover", async t => {
  const h = harness(t);
  h.player.setActive(true);
  await flush();
  for (const delay of [2500, 5000]) {
    const socket = h.sockets.at(-1);
    socket.header();
    socket.close();
    await h.retry(delay);
  }
  const socket = h.sockets.at(-1);
  socket.header();
  const tone = new ArrayBuffer(3840);
  new Int16Array(tone)[0] = 1;
  socket.send(tone);
  assert.equal(h.device, "running");
  h.now += 10000;
  socket.close();
  assert.equal(h.device, "suspended");
  await h.retry(2500);
  assert.equal(h.sockets.length, 4);
});

test("background silence sleeps the device but preserves a one-sample notification and short gaps", async t => {
  const h = harness(t);
  h.player.setActive(true);
  await flush();
  const [socket] = h.sockets;
  socket.header();
  h.player.setVisible(false);
  socket.send();
  h.now += 1000;
  socket.send();
  assert.equal(h.device, "suspended");
  h.player.setVisible(true);
  h.player.activate();
  await flush();
  assert.equal(h.wakeups, 1);
  h.player.setVisible(false);
  const tone = new ArrayBuffer(3840);
  new Int16Array(tone)[0] = 1;
  socket.send(tone);
  socket.send();
  socket.send(tone);
  assert.equal(h.device, "running");
  assert.equal(h.requests, 1);
  const left = new Float32Array(2880);
  // The existing worklet queue must play both impulses exactly 40 ms apart.
  h.queue.render(left, new Float32Array(2880), 48000);
  assert.deepEqual([...left.keys()].filter(i => left[i] !== 0).map(i => [i, left[i]]), [[0, 1 / 32768], [1920, 1 / 32768]]);
});

function asyncHarness(t) {
  const h = {
    now: 0,
    states: [],
    sockets: [],
    pendingSuspends: [],
    pendingResumes: [],
    context: null,
  };
  h.player = new AudioOutput(state => { h.state = state; h.states.push(state); }, () => {}, {
    now: () => h.now,
    setTimeout: () => 1,
    clearTimeout: () => {},
    async api() { return format; },
    socketURL: path => path,
    WebSocket: class {
      constructor() { this.closed = false; h.sockets.push(this); }
      close() {
        if (this.closed) return;
        this.closed = true;
        this.onclose?.();
      }
      header() { this.onmessage({ data: JSON.stringify(format) }); }
      send(data = new ArrayBuffer(3840)) { this.onmessage({ data }); }
    },
    AudioContext: class {
      constructor() {
        this.state = "suspended";
        h.context = this;
      }
      audioWorklet = { addModule: async () => {} };
      createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
      resume() {
        return new Promise((resolve, reject) => {
          h.pendingResumes.push({
            resolve: () => {
              this.state = "running";
              this.onstatechange?.();
              resolve();
            },
            reject: err => reject(err ?? new Error("blocked")),
          });
        });
      }
      suspend() {
        return new Promise(resolve => {
          h.pendingSuspends.push({
            resolve: () => {
              this.state = "suspended";
              this.onstatechange?.();
              resolve();
            },
          });
        });
      }
      async close() { this.state = "closed"; }
    },
    AudioWorkletNode: class {
      port = { postMessage() {} };
      connect(node) { return node; }
      disconnect() {}
    },
  });
  t.after(() => h.player.close());
  return h;
}

test("waking from sleep while async suspend is in flight keeps the healthy stream alive", async t => {
  const h = asyncHarness(t);
  h.player.setActive(true);
  assert.equal(h.pendingResumes.length, 1);
  h.pendingResumes.shift().resolve();
  await flush();
  assert.equal(h.sockets.length, 1);
  const [socket] = h.sockets;
  socket.header();

  // Trigger sleep after 1s of silence: suspend() is now in flight.
  socket.send();
  h.now += 1000;
  socket.send();
  assert.equal(h.pendingSuspends.length, 1);
  assert.equal(h.state, "idle");

  // Non-silent PCM wakes playback before suspend() settles.
  const tone = new ArrayBuffer(3840);
  new Int16Array(tone)[0] = 42;
  socket.send(tone);
  assert.equal(h.pendingResumes.length, 1);
  assert.equal(h.state, "playing");

  // Stale "suspended" statechange from the earlier suspend() must not kill the socket or mark blocked.
  h.pendingSuspends.shift().resolve();
  await flush();
  assert.equal(socket.closed, false, "stale suspend must not disconnect a woken stream");
  assert.notEqual(h.state, "blocked");

  h.pendingResumes.shift().resolve();
  await flush();
  assert.equal(h.context.state, "running");
  assert.equal(socket.closed, false);
  assert.equal(h.state, "playing");
});

test("quick mute then unmute while async suspend is in flight resumes cleanly without stranding in blocked", async t => {
  const h = asyncHarness(t);
  h.player.setActive(true);
  h.pendingResumes.shift().resolve();
  await flush();
  assert.equal(h.sockets.length, 1);
  assert.equal(h.context.state, "running");

  // Mute starts async suspend(); context.state is still "running" until it settles.
  h.player.setActive(false);
  assert.equal(h.pendingSuspends.length, 1);
  assert.equal(h.context.state, "running");

  // Unmute before suspend() settles must call resume() rather than trusting stale "running".
  h.player.setActive(true);
  assert.equal(h.pendingResumes.length, 1, "unmute during pending suspend must queue resume");

  // Earlier suspend() settles first; must not strand in blocked.
  h.pendingSuspends.shift().resolve();
  await flush();
  assert.notEqual(h.state, "blocked");

  // Queued resume() settles and connects a fresh socket.
  h.pendingResumes.shift().resolve();
  await flush();
  assert.equal(h.context.state, "running");
  assert.equal(h.sockets.length, 2);
  assert.equal(h.state, "connecting");
});

test("muting or closing during a pending resume never emits blocked when resume rejects", async t => {
  const h = asyncHarness(t);
  h.player.setActive(true);
  assert.equal(h.pendingResumes.length, 1);
  h.player.setActive(false);
  assert.equal(h.state, "idle");
  h.pendingResumes.shift().reject(new Error("aborted"));
  await flush();
  assert.equal(h.state, "idle", "rejected resume after mute must not overwrite idle with blocked");

  h.player.setActive(true);
  h.pendingSuspends.shift().resolve();
  await flush();
  const pendingResume = h.pendingResumes.shift();
  const countBeforeClose = h.states.length;
  h.player.close();
  pendingResume.reject(new Error("closed"));
  await flush();
  assert.equal(h.states.length, countBeforeClose, "rejected resume after close must not emit state");
});
