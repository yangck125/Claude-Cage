import assert from "node:assert/strict";
import test from "node:test";
import { nextHibernateDelay, selectWarmTerminals, TERMINAL_HIBERNATE_MS } from "./terminal-hibernation.mjs";

const tab = (id, extra = {}) => ({ id, kind: "terminal", terminalKind: "shell", closed: false, ...extra });

test("keeps visible, working, blocked, and host-controlled terminals warm while capping idle background tabs", () => {
  const now = 1_000_000;
  const tabs = [
    tab("t-vis"),
    tab("t-work"),
    tab("t-block"),
    tab("t-host", { host_input: true }),
    tab("t-closed", { closed: true }),
    tab("t-idle-1"),
    tab("t-idle-2"),
    tab("t-idle-3"),
    tab("t-idle-4"),
    tab("t-stale"),
  ];
  const warm = selectWarmTerminals(tabs, {
    visibleIds: new Set(["t-vis"]),
    activeStatuses: new Map([
      ["t-work", "working"],
      ["t-block", "blocked"],
      ["t-idle-1", "done"],
      ["t-idle-2", "idle"],
    ]),
    lastSeenAt: new Map([
      ["t-closed", now - 1000],
      ["t-idle-1", now - 1000],
      ["t-idle-2", now - 2000],
      ["t-idle-3", now - 3000],
      ["t-idle-4", now - 4000],
      ["t-stale", now - TERMINAL_HIBERNATE_MS - 1],
    ]),
    now,
    maxWarm: 3,
  });

  assert.equal(warm.has("t-vis"), true);
  assert.equal(warm.has("t-work"), true);
  assert.equal(warm.has("t-block"), true);
  assert.equal(warm.has("t-host"), true);
  assert.equal(warm.has("t-idle-1"), true);
  assert.equal(warm.has("t-idle-2"), true);
  assert.equal(warm.has("t-idle-3"), true);
  assert.equal(warm.has("t-idle-4"), false);
  assert.equal(warm.has("t-stale"), false);
  assert.equal(warm.has("t-closed"), false);
});

test("nextHibernateDelay computes the earliest expiration among warm idle background terminals", () => {
  const now = 500_000;
  const tabs = [tab("t-vis"), tab("t-work"), tab("t-bg-a"), tab("t-bg-b")];
  const visibleIds = new Set(["t-vis"]);
  const activeStatuses = new Map([["t-work", "working"]]);
  const lastSeenAt = new Map([
    ["t-vis", now],
    ["t-work", now - 200_000],
    ["t-bg-a", now - 100_000],
    ["t-bg-b", now - 250_000],
  ]);
  const warmIds = selectWarmTerminals(tabs, { visibleIds, activeStatuses, lastSeenAt, now, idleMs: 300_000 });
  assert.equal(
    nextHibernateDelay(tabs, warmIds, { visibleIds, activeStatuses, lastSeenAt, now, idleMs: 300_000 }),
    50_000,
  );
  assert.equal(
    nextHibernateDelay([tab("t-vis"), tab("t-work")], new Set(["t-vis", "t-work"]), { visibleIds, activeStatuses, lastSeenAt, now, idleMs: 300_000 }),
    null,
  );
});
