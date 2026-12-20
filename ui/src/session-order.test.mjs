import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeActivity, claudeTitle, matchShells, promptMatches, retainedLinks, shellCatalog, shellDisplay, showClaudeIcon, trackClaude, visibleSession, watchShellMatches } from "./shell-sessions.mjs";
import { SESSION_PREVIEW_LIMIT, TERMINAL_LIMIT, endedTerminalTargets, isLastProjectTerminal, liveTerminalCount, previewSessionRows, projectSessionRows, runningTerminalTargets, sessionKey, terminalCounts, terminalResultMatches, unassignedTerminalTabs } from "./session-order.mjs";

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
  assert.deepEqual(states.map(state => state.activity), [undefined, "working", undefined]);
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
  assert.equal(projectSessionRows(shells, other, {}, [], new Map()).length, 5);
  const external = { ...session, id: "outside" };
  const mixed = projectSessionRows(shells, [...history, external], {}, [], new Map(), links);
  assert.ok(mixed.some(row => row.historySession === external));
  const resolved = projectSessionRows(shells, [...history, external], {}, [], new Map(), new Map([...links, ["second", "b"]]));
  assert.deepEqual(keys(resolved), ["session:outside", "a", "b"]);
  assert.equal(projectSessionRows([{ ...shells[0], claudeActive: false }], [session], {}, [], new Map()).length, 2);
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
test("external running state blocks only history without an owned live terminal", () => {
  const running = [{id:"external",running:true}, {id:"owned",running:true,claude_desktop:true}, {id:"stopped",running:false,claude_desktop:true}, {id:"desktop",running:true,claude_desktop:true}];
  const tabs = [{id:"terminal:owned",cli_session_id:"owned"}, {id:"terminal:old",cli_session_id:"external",closed:true}];
  const rows = projectSessionRows(tabs, running, {}, undefined, new Map());
  assert.equal(rows.find(row=>row.cli_session_id==="external").sessionRunningElsewhere,true);
  assert.equal(rows.find(row=>row.cli_session_id==="owned").sessionRunningElsewhere,false);
  assert.equal(rows.find(row=>row.cli_session_id==="stopped").sessionRunningElsewhere,false);
  assert.equal(rows.find(row=>row.cli_session_id==="desktop").sessionClaudeDesktop,true);
  assert.equal(rows.filter(row=>row.sessionClaudeDesktop).length,1,"only confirmed live Desktop history gets a desktop indicator");
  const exited = projectSessionRows(tabs, running.map(session=>({...session,running:false})), {}, undefined, new Map());
  assert.equal(exited.some(row=>row.sessionRunningElsewhere),false);
  assert.equal(exited.some(row=>row.sessionClaudeDesktop),false);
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
