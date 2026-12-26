import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeActivity, claudeActivityAge, claudeTitle, matchShells, parseTimestampMs, promptMatches, reconcileActivityTimes, reconcileExitingShells, retainedLinks, shellCatalog, shellDisplay, showClaudeIcon, trackClaude, visibleSession, watchShellMatches } from "./shell-sessions.mjs";
import { SESSION_PREVIEW_LIMIT, TERMINAL_LIMIT, endedTerminalTargets, isLastProjectTerminal, liveTerminalCount, nextProjectTerminalAfterRemoval, previewSessionRows, projectSessionRows, runningTerminalTargets, sessionKey, terminalCounts, terminalResultMatches, unassignedTerminalTabs } from "./session-order.mjs";

test("only the last live terminal in the same project needs confirmation", () => {
  const shell = { kind: "terminal", id: "a", workspace: "/Claude" };
  const managed = { ...shell, id: "b", workspace: "/other", cli_session_id: "session" };
  const groups = [{ folders: ["/Claude", "/other"] }, { folders: ["/Claude/test"] }];
  const closed = { ...shell, id: "ended", closed: true };
  const tabs = [shell, closed, { ...shell, id: "child", workspace: "/Claude/test" },
    { ...shell, id: "editor", kind: "editor" }, { ...shell, id: "history", historySession: {} }];
  const closing = new Set();
  assert.equal(isLastProjectTerminal(closed, tabs, groups, closing), false);
  assert.equal(isLastProjectTerminal(shell, tabs, groups, closing), true);
  tabs.push(managed);
  assert.equal(isLastProjectTerminal(shell, tabs, groups, closing), false);
  assert.equal(isLastProjectTerminal(managed, tabs, groups, closing), false);
  assert.equal(isLastProjectTerminal(shell, tabs, [], closing), true);
  closing.add(managed.id);
  assert.equal(isLastProjectTerminal(shell, tabs, groups, closing), true);
});

const sessions = [
  { id: "one", title: "第一段", pinned: true },
  { id: "two", title: "第二段", active: true },
  { id: "three", title: "第三段" },
];
const keys = rows => rows.map(sessionKey);
test("Claude activity follows a stable title and ignores spinner frames and replayed turns", () => {
  let title, report;
  const states = [];
  const tracker = trackClaude({
    onTitleChange(fn) { title = fn; return { dispose() {} }; },
    parser: { registerOscHandler(id, fn) {
      assert.equal(id, 7501);
      report = fn;
      return { dispose() {} };
    } },
  }, state => states.push(state));
  title("◑ 编译");
  title("✳ 编译");
  tracker.flush();
  for (const mark of ["◐", "◒", "◑", "◓", "✳"]) {
    title(mark + " 编译");
    tracker.flush();
  }
  assert.deepEqual(states.map(state => state.activity), ["idle", "working", "idle"]);
  assert.equal(claudeActivity({ claudeActive: true }, "idle", { active: true }), "idle");
  assert.equal(report("state=working:app=other"), false);
  assert.equal(report("state=working:id=child:app=claude-code"), false);
  report("state=blocked:app=claude-code");
  tracker.flush();
  assert.equal(states.at(-1).activity, "blocked");
  title("zsh");
  tracker.flush();
  assert.equal(states.at(-1).title, "");
  tracker.dispose();
  assert.equal(states.at(-1).title, "");
});

test("a cold replay keeps the saved shell name until the terminal supplies a replacement or exits", () => {
  let title;
  const changes = [];
  const tracker = trackClaude({
    onTitleChange(fn) { title = fn; return { dispose() {} }; },
    parser: { registerOscHandler() { return { dispose() {} }; } },
  }, state => changes.push(state.title), "commands 插件使用");
  tracker.flush();
  assert.deepEqual(changes, [], "a truncated replay with no title must preserve the cached name");
  title("zsh");
  tracker.flush();
  assert.deepEqual(changes, [""], "an exit while the client was closed clears the cache");
  title("✳ New session");
  tracker.flush();
  assert.deepEqual(changes, ["", "New session"]);
  tracker.dispose();
});

test("switching between two shells keeps their Claude names through view replacement", () => {
  const states = new Map();
  function shell(id) {
    let emit;
    const tracker = trackClaude({
      onTitleChange(fn) { emit = fn; return { dispose() {} }; },
      parser: { registerOscHandler() { return { dispose() {} }; } },
    }, state => states.set(id, state));
    return { title(value) { emit(value); tracker.flush(); }, dispose: tracker.dispose };
  }
  const first = shell("a"), second = shell("b");
  first.title("◐ commands 插件使用");
  first.title("commands 插件使用");
  first.dispose();
  second.title("◒ Rust重写项目性能优化");
  assert.equal(states.get("a").title, "commands 插件使用");
  assert.equal(states.get("b").activity, "working");
  const restored = shell("a");
  restored.title("✳\ufe0e commands 插件使用");
  assert.equal(states.get("a").title, "commands 插件使用");
  restored.title("zsh");
  assert.equal(states.get("a").title, "");
  assert.equal(states.get("b").title, "Rust重写项目性能优化");
});

test("unmatched running transcripts don't create a shell chooser beside existing Claude terminals", () => {
  const shells = ["a", "b"].map(id => ({ id, terminalKind: "shell", workspace: "/Claude", claudeActive: true }));
  const session = { id: "second", title: "能不能rust重写这个模块", workspace: "/Claude", running: true };
  const links = new Map([["first", "a"]]);
  const history = [{ ...session, id: "first" }, session];
  const rows = projectSessionRows(shells, history, {}, [], new Map(), links);
  assert.deepEqual(keys(rows), ["a", "b"]);
  assert.equal(rows[1].linkedSession, undefined);
  assert.equal(rows[1].cli_session_id, undefined);
  const other = [{ ...session, workspace: "/other" }, { ...session, id: "paused", paused: true },
    { ...session, id: "desktop", claude_desktop: true }];
  assert.deepEqual(keys(projectSessionRows(shells, other, {}, [], new Map())), ["session:paused", "a", "b"]);
  const external = { ...session, id: "outside" };
  const mixed = projectSessionRows(shells, [...history, external], {}, [], new Map(), links);
  assert.deepEqual(keys(mixed), ["a", "b"]);
  const resolved = projectSessionRows(shells, [...history, external], {}, [], new Map(), new Map([...links, ["second", "b"]]));
  assert.deepEqual(keys(resolved), ["a", "b"]);
  assert.deepEqual(keys(projectSessionRows([{ ...shells[0], claudeActive: false }], [session], {}, [], new Map())), ["a"]);
});

test("only unseen finishes have a dot and watching, restarting or exiting clears it", () => {
  const shell = { claudeActive: true };
  assert.equal(claudeActivity(shell), "idle");
  assert.equal(claudeActivity(shell, "working", { active: false }), "working");
  assert.equal(claudeActivity(shell, "idle", null, "working", true), "idle");
  assert.equal(claudeActivity(shell, "idle", null, "working", false), "done");
  assert.equal(claudeActivity(shell, "idle", null, "done", false), "done");
  assert.equal(claudeActivity(shell, "idle", null, "done", true), "idle");
  assert.equal(claudeActivity(shell, "working", null, "done", false), "working");
  assert.equal(claudeActivity({ claudeActive: false }, undefined, null, "working"), undefined);
  const managed = { cli_session_id: "one" };
  assert.equal(claudeActivity(managed, undefined, { active: true }), "working");
  assert.equal(claudeActivity(managed, undefined, { paused: true }, "working"), undefined);
  assert.equal(claudeActivity({ ...managed, closed: true }, "working"), undefined);
});

test("Claude starts before a prompt and exits to a plain terminal even with a stale session snapshot", () => {
  const tab = { id: "terminal:a", terminalKind: "shell", workspace: "/demo" };
  assert.equal(showClaudeIcon(tab), false);
  for (const title of ["✳ Claude Code", "◐ File Systems", "◑ File Systems"]) {
    const live = shellDisplay(tab, claudeTitle(title));
    assert.equal(showClaudeIcon({ ...tab, ...live }), true);
    assert.equal(live.claudeName, title.slice(2));
  }
  assert.equal(claudeTitle("/home/me/Claude"), "");
  const linked = { title: "项目分析" };
  assert.equal(shellDisplay(tab, "Claude Code", linked).claudeName, linked.title);
  assert.equal(shellDisplay(tab, undefined, linked).claudeName, linked.title);
  const shell = { ...tab, ...shellDisplay(tab, claudeTitle(""), linked) };
  assert.equal(shell.claudeName, undefined);
  const links = new Map([["one", tab.id]]);
  const session = { id: "one", workspace: "/demo", running: true };
  const rows = projectSessionRows([shell], [session], {}, undefined, new Map(), links);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].linkedSession, undefined);
  assert.equal(showClaudeIcon(rows[0]), false);
  assert.deepEqual([session, { running: false }, { paused: true }].filter(visibleSession), [session, { paused: true }]);
});
test("creating a shell never splits existing sidebar rows, even before the first replay", () => {
  const shell = { id: "terminal:a", terminalKind: "shell", workspace: "/demo", sessionId: "a" };
  const tabs = [shell, { ...shell, id: "terminal:b", sessionId: "b" }];
  const running = [{ id: "one", running: true, workspace: shell.workspace, title: "first session" }];
  const previous = { connection: "h1", links: new Map([["one", shell.id]]) };
  const catalog = { connection: "h1", ...shellCatalog(tabs, running) };
  const links = retainedLinks(catalog, previous);
  const rows = projectSessionRows(tabs, running, {}, [], new Map(), links);
  assert.deepEqual(keys(rows), ["terminal:a", "terminal:b"]);
  assert.equal(rows[0].linkedSession, running[0]);
  assert.equal(retainedLinks({ ...catalog, connection: "h2" }, previous).size, 0);
  assert.equal(retainedLinks({ ...catalog, shells: catalog.shells.slice(1) }, previous).size, 0);
  assert.equal(retainedLinks({ ...catalog, sessions: [] }, previous).size, 0);
});
test("a shell prompt can link a running session for navigation without transferring ownership", async () => {
  const shell = { id: "terminal:a", terminalKind: "shell", workspace: "/project", sessionId: "a" };
  const session = { id: "external", running: true, workspace: shell.workspace, title: "查看项目目录" };
  const catalog = shellCatalog([shell], [session]);
  const read = async (_, pending) => promptMatches("❯ \x1b[32m查看项目\r\n目录", pending);
  const links = await matchShells(catalog, undefined, read);
  const rows = projectSessionRows([shell], [session], {}, undefined, new Map(), links);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].linkedSession.id, session.id);
  assert.equal(sessionKey(rows[0]), shell.id);
  assert.equal(rows[0].cli_session_id, undefined);
  const second = { ...shell, id: "terminal:b", sessionId: "b" };
  const ambiguous = await matchShells(shellCatalog([shell, second], [session]), undefined, read);
  assert.equal(ambiguous.size, 0);
  assert.equal(shellCatalog([shell], [{ ...session, claude_desktop: true }]).shells.length, 0);
  assert.equal(shellCatalog([shell], [{ ...session, workspace: "/other" }]).shells.length, 0);
});
test("a late prompt merges the sidebar session into its shell despite a different OSC title", async t => {
  const shell = { id: "terminal:a", sessionId: "a", terminalKind: "shell", workspace: "/project" };
  const session = { id: "one", title: "Gavril 定理（1974）", running: true, workspace: shell.workspace };
  const catalog = shellCatalog([shell], [session], { a: "Gavril 定理与弦图" });
  assert.notDeepEqual(catalog, shellCatalog([shell], [session]));
  let attempts = 0;
  const links = await new Promise(resolve => {
    t.after(watchShellMatches(catalog, resolve, async (_, pending) => {
      const history = ++attempts === 1 ? "" : "❯ Gavril 定理（1974）";
      return promptMatches(history, pending);
    }));
  });
  assert.equal(attempts, 2);
  const rows = projectSessionRows([shell], [session], {}, [], new Map(), links);
  assert.deepEqual(keys(rows), [shell.id]);
  assert.equal(rows[0].linkedSession, session);
  assert.equal(rows[0].cli_session_id, undefined);
});
test("a discarded lookup cannot link a session in the next connection", async () => {
  const catalog = { shells: [{ id: "a", workspace: "/demo" }], sessions: [{ id: "one", workspace: "/demo" }] };
  const published = [];
  const cancel = watchShellMatches(catalog, links => published.push(links), async () => ["one"]);
  cancel();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(published, []);
});
test("unlinked external running sessions never materialize as standalone sidebar rows", () => {
  const running = [
    { id: "external", running: true },
    { id: "owned", running: true, claude_desktop: true },
    { id: "stopped", running: false, claude_desktop: true },
    { id: "desktop", running: true, claude_desktop: true },
    { id: "paused", running: true, paused: true },
  ];
  const tabs = [
    { id: "terminal:owned", cli_session_id: "owned" },
    { id: "terminal:old", cli_session_id: "external", closed: true },
  ];
  const rows = projectSessionRows(tabs, running, {}, undefined, new Map());
  assert.deepEqual(rows.map(row => row.id), ["terminal:owned", "session:stopped", "session:paused", "terminal:old"]);
  assert.equal(rows.find(row => row.id === "terminal:owned").sessionRunningElsewhere, false);
  assert.equal(rows.find(row => row.id === "session:paused").sessionPaused, true);
  assert.equal(rows.some(row => row.id === "session:external" || row.id === "session:desktop"), false);
  const exited = projectSessionRows(tabs, running.map(session => ({ ...session, running: false })), {}, undefined, new Map());
  assert.equal(exited.some(row => row.sessionRunningElsewhere), false);
  assert.equal(exited.some(row => row.sessionClaudeDesktop), false);
});
test("default activity, stable clicks and terminal attachment", () => {
  const baseline = new Map();
  const initial = projectSessionRows([], sessions, {}, undefined, baseline);
  assert.deepEqual(keys(initial), ["session:two", "session:one", "session:three"]);
  const open = [{ id: "terminal:new", cli_session_id: "three", kind: "terminal" }];
  assert.deepEqual(keys(projectSessionRows(open, [...sessions].reverse(), {}, undefined, baseline)), keys(initial));
  const ended = [{ ...open[0], closed: true }];
  assert.equal(projectSessionRows(ended, sessions, {}, undefined, baseline).length, 3);
});
test("manual order overrides activity and pinning, survives terminal ID changes", () => {
  const manual = ["session:three", "session:one", "session:two"];
  for (const id of ["terminal:first", "terminal:second"]) {
    const rows = projectSessionRows([{ id, cli_session_id: "three" }], sessions, {}, manual, new Map());
    assert.deepEqual(keys(rows), manual);
  }
  const rows = projectSessionRows([], [...sessions, { id: "new", active: true }], {}, manual, new Map());
  assert.deepEqual(keys(rows), [...manual, "session:new"]);
});
test("invalid saved manual order falls back to normal ordering", () => {
  const rows = projectSessionRows([], sessions, {}, "invalid", new Map());
  assert.deepEqual(keys(rows), ["session:two", "session:one", "session:three"]);
});
test("the first live match and manual rank win without losing orphaned terminals", () => {
  const history = [{ id: "known", active: true }, { id: "known", pinned: true }, { id: "other" }];
  const tabs = [
    { id: "closed", cli_session_id: "known", closed: true },
    { id: "first", cli_session_id: "known" },
    { id: "second", cli_session_id: "known" },
    { id: "orphan", cli_session_id: "missing", closed: true },
    { id: "unattached" },
  ];
  const rows = projectSessionRows(tabs, history, { orphan: { pinned: true } },
    ["session:known", "session:other", "session:known"], new Map());
  assert.deepEqual(rows.map(row => row.id), ["first", "session:other", "orphan", "unattached"]);
  assert.ok(rows[0].sessionActive && !rows[0].sessionPinned);
  assert.equal(rows[2].sessionPinned, true);
});
test("manual ranking and session lookups use bounded indexed reads", () => {
  const count = 512;
  let idReads = 0, orderReads = 0;
  const history = Array.from({ length: count }, (_, i) => ({
    get id() { idReads++; return `s${i}`; },
  }));
  const manual = new Proxy(Array.from({ length: count }, (_, i) => `session:s${count - i - 1}`), {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) orderReads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const rows = projectSessionRows([], history, {}, manual, new Map());
  assert.equal(rows.length, count);
  assert.equal(rows[0].cli_session_id, `s${count - 1}`);
  assert.ok(idReads < count * 8, `session IDs were read ${idReads} times`);
  assert.ok(orderReads < count * 8, `manual order was read ${orderReads} times`);
});
test("sorts 8,000 historical sessions in reverse manual order", t => {
  const count = 8000;
  const history = Array.from({ length: count }, (_, i) => ({ id: `s${i}`, title: `Session ${i}` }));
  const manual = history.map(session => `session:${session.id}`).reverse();
  const start = performance.now();
  const rows = projectSessionRows([], history, {}, manual, new Map());
  t.diagnostic(`8,000 sessions: ${(performance.now() - start).toFixed(2)} ms`);
  assert.deepEqual(keys(rows), manual);
});
test("a session opened from a completion notification stays in its collapsed project list", () => {
  // #1088: the new session is first seen after the project's existing history,
  // rises to the top only while its turn runs, and falls back when it completes.
  const baseline = new Map();
  const history = Array.from({ length: SESSION_PREVIEW_LIMIT }, (_, i) => ({ id: `old-${i}`, title: `历史 ${i}` }));
  const tab = { id: "terminal:0123456789abcdef", kind: "terminal", cli_session_id: "fresh" };
  const preview = (active, activeTab) => previewSessionRows(
    projectSessionRows([tab], [{ id: "fresh", active }, ...history], {}, undefined, baseline), activeTab, false).map(sessionKey);
  projectSessionRows([], history, {}, undefined, baseline);
  assert.ok(preview(true, tab.id).includes("session:fresh"), "running turn");
  assert.ok(!preview(false, "").includes("session:fresh"), "another tab open: the preview limit still applies");
  const clicked = preview(false, tab.id);
  assert.ok(clicked.includes("session:fresh"), "completed turn opened from the notification");
  assert.deepEqual(clicked.slice(0, SESSION_PREVIEW_LIMIT), history.map(session => `session:${session.id}`), "earlier rows keep their places");
  const rows = projectSessionRows([tab], [{ id: "fresh" }, ...history], {}, undefined, baseline);
  assert.equal(previewSessionRows(rows, tab.id, true).length, rows.length, "expanded list is unchanged");
});
test("only running terminals count toward the host limit", () => {
  const tabs = [
    { id: "terminal:a", kind: "terminal" },
    { id: "terminal:b", kind: "terminal", closed: true, cli_session_id: "ended" },
    { id: "editor", kind: "editor" },
  ];
  assert.equal(liveTerminalCount(tabs), 1);
  assert.equal(liveTerminalCount(Array.from({ length: TERMINAL_LIMIT }, (_, i) => ({ id: `t${i}`, kind: "terminal" }))), TERMINAL_LIMIT);
});
test("terminal counts and bulk targets keep ended and running terminals apart", () => {
  const terminal = (id, fields) => ({ id: `terminal:${id}`, sessionId: id, kind: "terminal", generation: 1, ...fields });
  const tabs = [
    terminal("shell", { terminalKind: "shell" }),
    terminal("host", { terminalKind: "claude", host_input: true, host_started: true, generation: 2 }),
    terminal("ended", { terminalKind: "claude", closed: true, cli_session_id: "kept", generation: 3 }),
    terminal("login", { terminalKind: "claude-login", closed: true, login_pending: true, generation: 4 }),
    // A tab from a host that predates host_input and generation.
    { id: "terminal:old", sessionId: "old", kind: "terminal", terminalKind: "claude" },
    { id: "session:history", kind: "terminal", cli_session_id: "history", historySession: {} },
    { id: "page", kind: "web" },
  ];
  assert.deepEqual(terminalCounts(tabs), { running: 3, claude: 2, hostControlled: 1, ended: 2 });
  assert.deepEqual(terminalCounts([]), { running: 0, claude: 0, hostControlled: 0, ended: 0 });
  // An ended login may still be replaced in place, so it is closed on its own.
  assert.deepEqual(endedTerminalTargets(tabs), [{ id: "ended", generation: 3 }]);
  // Stopping names the exact generation; a tab without one is not stopped.
  assert.deepEqual(runningTerminalTargets(tabs), [{ id: "shell", generation: 1 }, { id: "host", generation: 2 }]);
});

test("a finished login can be removed and a shell left after /exit is not a running Claude session", () => {
  const ended = { kind: "terminal", sessionId: "login", generation: 9, terminalKind: "claude-login", closed: true, login_pending: false };
  const shell = { kind: "terminal", sessionId: "cli", generation: 10, terminalKind: "claude", claude_running: false };
  const tabs = [ended, shell];
  assert.deepEqual(endedTerminalTargets(tabs), [{ id: "login", generation: 9 }]);
  assert.deepEqual(runningTerminalTargets(tabs), [{ id: "cli", generation: 10 }]);
  assert.deepEqual(terminalCounts(tabs), { running: 1, claude: 0, hostControlled: 0, ended: 1 });
});

test("a bulk response only updates the original terminal generation", () => {
  const matches = terminalResultMatches([{ id: "session", generation: 2 }, { id: "failed", generation: 1 }], ["session"]);
  assert.equal(matches({ kind: "terminal", sessionId: "session", generation: 2 }), true);
  assert.equal(matches({ kind: "terminal", sessionId: "session", generation: 3 }), false);
  assert.equal(matches({ kind: "terminal", sessionId: "failed", generation: 1 }), false);
});
test("terminals outside every project folder stay reachable", () => {
  const tabs = [
    { id: "terminal:in", kind: "terminal", workspace: "/p/one" },
    { id: "terminal:grouped", kind: "terminal", workspace: "/p/extra" },
    { id: "terminal:removed", kind: "terminal", workspace: "/p/gone", closed: true, cli_session_id: "old" },
    { id: "page", kind: "web", workspace: "/p/gone" },
  ];
  const groups = [{ workspace: "/p/one", folders: ["/p/one", "/p/extra"] }];
  assert.deepEqual(unassignedTerminalTabs(tabs, ["/p/one"], groups).map(tab => tab.id), ["terminal:removed"]);
  assert.deepEqual(unassignedTerminalTabs(tabs, []).map(tab => tab.id), ["terminal:in", "terminal:grouped", "terminal:removed"]);
  const rows = projectSessionRows(unassignedTerminalTabs(tabs, ["/p/one"], groups), [], {}, undefined, new Map());
  assert.deepEqual(rows.map(row => row.id), ["terminal:removed"], "an ended conversation terminal is listed as itself, not as history");
});
test("history and live terminal rows both show the session worktree", () => {
  const session = { id: "isolated", worktree: "feature-a" };
  for (const tabs of [[], [{ id: "terminal:live", cli_session_id: "isolated", claudeLabel: "Work" }]]) {
    const [row] = projectSessionRows(tabs, [session], {}, undefined, new Map());
    assert.equal(row.sessionWorktree, "feature-a");
  }
  const [live] = projectSessionRows([{ id: "terminal:new", cli_session_id: "fresh", worktree: "cage-0123abcd", claudeLabel: "Work" }], [], {}, undefined, new Map());
  assert.equal(live.sessionWorktree, "cage-0123abcd");
  assert.equal(live.claudeLabel, "Work", "the account label is unchanged");
  const [plain] = projectSessionRows([], [{ id: "plain" }], {}, undefined, new Map());
  assert.equal(plain.sessionWorktree, "");
});
test("a paused terminal and its history row stay selectable from the sidebar", () => {
  const session = {id:"original", running:true, paused:true};
  for (const tabs of [[], [{id:"terminal:owned", cli_session_id:"original"}]]) {
    const [row] = projectSessionRows(tabs, [session], {}, undefined, new Map());
    assert.equal(row.sessionPaused, true);
    assert.equal(row.sessionRunningElsewhere, false);
  }
});

test("exiting Claude in a shell does not flash unmatched sessions into the sidebar before polling catches up", () => {
  const makeShell = (id, claudeActive = true) => ({
    id, kind: "terminal", terminalKind: "shell", workspace: "/Claude", claudeActive,
  });
  const running = ["s1", "s2", "s3"].map(id => ({ id, title: id, workspace: "/Claude", running: true }));
  const beforeTabs = [makeShell("a"), makeShell("b"), makeShell("c")];
  const links = new Map();
  const s0 = reconcileExitingShells(null, beforeTabs, running, links, "conn-1", 1000, 6000);
  assert.equal(s0.exiting.length, 0);
  assert.equal(s0.exited, false);

  // Shell "a" exits Claude back to zsh while /cli/sessions still reports all 3 running.
  const afterExitOne = [makeShell("a", false), makeShell("b"), makeShell("c")];
  const s1 = reconcileExitingShells(s0, afterExitOne, running, links, "conn-1", 1200, 6000);
  assert.equal(s1.exited, true);
  assert.equal(s1.exiting.length, 1);
  const rows1 = projectSessionRows(afterExitOne, running, {}, [], new Map(), links, s1.exiting);
  assert.deepEqual(keys(rows1), ["a", "b", "c"], "stale snapshot must not burst extra Claude rows");
  assert.equal(showClaudeIcon(rows1[0]), false, "exited shell immediately returns to plain terminal");

  // Shell "b" also exits before the first poll completes.
  const afterExitTwo = [makeShell("a", false), makeShell("b", false), makeShell("c")];
  const s2 = reconcileExitingShells(s1, afterExitTwo, running, links, "conn-1", 1500, 6000);
  assert.equal(s2.exiting.length, 2);
  const rows2 = projectSessionRows(afterExitTwo, running, {}, [], new Map(), links, s2.exiting);
  assert.deepEqual(keys(rows2), ["a", "b", "c"]);

  // First refresh drops s1: only one exiting credit settles, keeping s2 covered until s2 stops too.
  const s3 = reconcileExitingShells(s2, afterExitTwo, running.slice(1), links, "conn-1", 1800, 6000);
  assert.equal(s3.exiting.length, 1);
  assert.deepEqual(keys(projectSessionRows(afterExitTwo, running.slice(1), {}, [], new Map(), links, s3.exiting)), ["a", "b", "c"]);

  // Second refresh drops s2: all exiting credits settle cleanly.
  const s4 = reconcileExitingShells(s3, afterExitTwo, running.slice(2), links, "conn-1", 2100, 6000);
  assert.equal(s4.exiting.length, 0);
  assert.deepEqual(keys(projectSessionRows(afterExitTwo, running.slice(2), {}, [], new Map(), links, s4.exiting)), ["a", "b", "c"]);

  // Even after the grace window or after wake from sleep with stale /cli/sessions,
  // unlinked running sessions never burst extra rows into the sidebar.
  const sExpired = reconcileExitingShells(s1, afterExitOne, running, links, "conn-1", 7201, 6000);
  assert.equal(sExpired.exiting.length, 0);
  assert.deepEqual(keys(projectSessionRows(afterExitOne, running, {}, [], new Map(), links)), ["a", "b", "c"]);

  // Changing connection discards any prior exiting state.
  const sSwitched = reconcileExitingShells(s1, afterExitOne, running, links, "conn-2", 1300, 6000);
  assert.equal(sSwitched.exiting.length, 0);
});

test("closing a linked Claude shell suppresses its stale session until polling settles", () => {
  const shell = { id: "terminal:a", kind: "terminal", terminalKind: "shell", workspace: "/demo", claudeActive: true };
  const session = { id: "s1", title: "linked", workspace: "/demo", running: true };
  const s0 = reconcileExitingShells(null, [shell], [session], new Map([["s1", shell.id]]), "conn-1", 1000, 6000);
  // Shell closes so shellLinks drops "s1", while /cli/sessions still reports s1 running.
  const s1 = reconcileExitingShells(s0, [], [session], new Map(), "conn-1", 1200, 6000);
  assert.equal(s1.exiting.length, 1);
  assert.equal(s1.exiting[0].linkedSessionId, "s1");
  assert.deepEqual(projectSessionRows([], [session], {}, [], new Map(), new Map(), s1.exiting), []);
  // Once /cli/sessions drops s1, the exiting credit settles.
  const s2 = reconcileExitingShells(s1, [], [], new Map(), "conn-1", 1500, 6000);
  assert.equal(s2.exiting.length, 0);
});

test("agent activity age matches Herdr formatting and tracks state changes cleanly", () => {
  assert.equal(claudeActivityAge(0), "<1m");
  assert.equal(claudeActivityAge(59999), "<1m");
  assert.equal(claudeActivityAge(60000), "1m");
  assert.equal(claudeActivityAge(59 * 60000), "59m");
  assert.equal(claudeActivityAge(60 * 60000), "1h");
  assert.equal(claudeActivityAge(23 * 3600000), "23h");
  assert.equal(claudeActivityAge(24 * 3600000), "1d");
  assert.equal(claudeActivityAge(3 * 86400000), "3d");
  assert.equal(claudeActivityAge(NaN), "");

  assert.equal(parseTimestampMs(1700000000), 1700000000000);
  assert.equal(parseTimestampMs(1700000000000), 1700000000000);
  assert.equal(parseTimestampMs("2026-12-22T08:00:00Z"), Date.parse("2026-12-22T08:00:00Z"));
  assert.equal(parseTimestampMs(0), null);

  const t0 = 1_700_000_000_000;
  // Initial idle session seeds from backend updated_at; working starts at now.
  const r1 = reconcileActivityTimes({}, [
    { key: "a", status: "idle", seedAt: t0 - 15 * 60000 },
    { key: "b", status: "working", seedAt: t0 - 15 * 60000 },
  ], t0);
  assert.equal(r1.changed, true);
  assert.deepEqual(r1.map.a, { s: "idle", at: t0 - 15 * 60000 });
  assert.deepEqual(r1.map.b, { s: "working", at: t0 });

  // Finishing (working -> done) stamps completion time; viewing (done -> idle) preserves it.
  const t1 = t0 + 2 * 60000;
  const r2 = reconcileActivityTimes(r1.map, [
    { key: "a", status: "idle" },
    { key: "b", status: "done" },
  ], t1);
  assert.equal(r2.changed, true);
  assert.deepEqual(r2.map.b, { s: "idle", at: t1 });
  const r3 = reconcileActivityTimes(r2.map, [
    { key: "a", status: "idle" },
    { key: "b", status: "idle" },
  ], t1 + 5 * 60000);
  assert.equal(r3.changed, false);
  assert.deepEqual(r3.map.b, { s: "idle", at: t1 });

  // Exiting Claude to a plain shell clears its timestamp; stale offline entries >30d are pruned.
  const stale = { ...r3.map, old: { s: "idle", at: t0 - 31 * 86400000 } };
  const r4 = reconcileActivityTimes(stale, [{ key: "a", status: undefined }, { key: "b", status: "working" }], t1 + 6 * 60000);
  assert.equal("a" in r4.map, false);
  assert.equal("old" in r4.map, false);
  assert.deepEqual(r4.map.b, { s: "working", at: t1 + 6 * 60000 });
});

test("nextProjectTerminalAfterRemoval stays within the same project and returns null for the last terminal", () => {
  const groups = [{ folders: ["/projA", "/projA-extra"] }, { folders: ["/projB"] }];
  const a1 = { id: "terminal:a1", kind: "terminal", workspace: "/projA", closed: true };
  const a2 = { id: "terminal:a2", kind: "terminal", workspace: "/projA", closed: true };
  const a3 = { id: "terminal:a3", kind: "terminal", workspace: "/projA-extra", closed: false };
  const b1 = { id: "terminal:b1", kind: "terminal", workspace: "/projB", closed: false };
  const all = [a1, a2, a3, b1];

  // Skips other removed ended tabs and selects the surviving tab in the same project group.
  assert.equal(nextProjectTerminalAfterRemoval(all, a1, new Set([a1.id, a2.id]), groups), a3);
  // Falls back backward within the same project when closing the tail tab.
  assert.equal(nextProjectTerminalAfterRemoval(all, a3, new Set([a3.id]), groups), a2);
  // Returns null when every terminal of that project is removed, never jumping to projB.
  assert.equal(nextProjectTerminalAfterRemoval(all, a1, new Set([a1.id, a2.id, a3.id]), groups), null);
  assert.equal(nextProjectTerminalAfterRemoval([b1], b1, new Set([b1.id]), groups), null);
});
