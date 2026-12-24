import { runtimeSocketURL } from "./client-context.mjs";

// Claude Code sets an OSC title before the first prompt and clears it on exit.
// Other programs may also set titles, including the shell's current directory.
export function claudeTitle(title) {
  if (title === "Claude Code") return title;
  return /^[✳◐◑◒◓][\ufe0e\ufe0f]?\s+(.+)$/u.exec(title)?.[1].trim() || "";
}

// Let xterm frame the OSCs, including split UTF-8 characters. Publish only
// after a write (or the entire replay), never for each spinner frame.
export function trackClaude(terminal, publish, initialTitle) {
  let title = initialTitle, lastTitle = initialTitle;
  let activity, report, lastActivity;
  const titles = terminal.onTitleChange(value => {
    // A title update can drop the spinner without changing the session.
    const name = value && value === title ? title : claudeTitle(value);
    if (!name && value && !title) return;
    title = name;
    if (!name) report = undefined;
    // ✳ is the idle glyph. Publish it so a stale session.active flag cannot
    // keep the sidebar spinner after the turn, including after /btw.
    activity = !name ? undefined : /^[◐◑◒◓]/u.test(value) ? "working" : /^✳/u.test(value) ? "idle" : undefined;
  });
  // Herdr's OSC 7501 root status takes precedence over the title animation.
  const reports = terminal.parser.registerOscHandler(7501, data => {
    const fields = new URLSearchParams(data.replaceAll(":", "&"));
    const app = fields.get("app");
    if (fields.get("id") || (app ? !["claude", "claude-code"].includes(app) : !title)) return false;
    const state = fields.get("state");
    if (state === "clear") {
      title = "";
      activity = report = undefined;
    } else if (["working", "blocked", "error", "idle", "done"].includes(state)) {
      title ||= "Claude Code";
      report = state;
    }
    return true;
  });
  return {
    flush() {
      const current = report || activity;
      if (title === lastTitle && current === lastActivity) return;
      lastTitle = title;
      lastActivity = current;
      publish({ title, activity: current });
    },
    // Replacing a view doesn't end the PTY or its Claude session.
    dispose() {
      titles.dispose();
      reports.dispose();
    },
  };
}

export function claudeActivity(tab, signal, session, previous, watching) {
  if (!showClaudeIcon(tab) || session?.paused || session?.running === false) return;
  if (signal === "blocked" || signal === "error") return "blocked";
  if (signal === "working" || (!signal && session?.active)) return "working";
  // An idle initial replay isn't a completion. Keep an unseen finish until
  // the user returns to this terminal, even while the project is folded.
  if (!watching && previous && previous !== "idle") return "done";
  return "idle";
}

export function parseTimestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "string" && value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

// Match Herdr's compact relative duration format beside the agent status mark.
export function claudeActivityAge(ms) {
  if (!Number.isFinite(ms)) return "";
  const minutes = Math.floor(Math.max(0, ms) / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

// Stamp terminals whose agent state changed. Done and idle share one bucket:
// viewing a finished agent turns done into idle, which is not new agent work.
export function reconcileActivityTimes(previous, entries, now = Date.now(), retentionMs = 30 * 86400000) {
  const base = previous && typeof previous === "object" ? previous : {};
  const next = { ...base };
  const live = new Set();
  let changed = false;
  for (const { key, status, seedAt } of entries) {
    if (!key) continue;
    live.add(key);
    if (!status) {
      if (key in next) { delete next[key]; changed = true; }
      continue;
    }
    const state = status === "done" ? "idle" : status;
    if (next[key]?.s === state && Number.isFinite(next[key]?.at)) continue;
    const seeded = !(key in next) && state === "idle" && Number.isFinite(seedAt) && seedAt > 0 && seedAt <= now
      ? seedAt : now;
    next[key] = { s: state, at: seeded };
    changed = true;
  }
  for (const [key, entry] of Object.entries(next)) {
    if (!live.has(key) && (!Number.isFinite(entry?.at) || now - entry.at > retentionMs)) {
      delete next[key];
      changed = true;
    }
  }
  return { map: changed ? next : base, changed };
}

// An empty title is an explicit exit. An unseen title can still be restored
// from a live session when a background terminal has not replayed its output.
export function shellDisplay(tab, title, session) {
  if (tab.terminalKind !== "shell" || tab.cli_session_id) return {};
  if (tab.closed || title === "") return { claudeActive: false };
  const name = title && title !== "Claude Code" ? title : session?.title || title;
  return { claudeActive: Boolean(title || session || tab.claude_running), claudeName: name };
}

export function showClaudeIcon(tab) {
  return !tab.closed && (tab.claudeActive ?? tab.claude_running ?? Boolean(
    tab.terminalKind === "claude" || tab.cli_session_id || tab.linkedSession));
}

export function visibleSession(session) {
  return session.running || session.paused;
}

// Older hosts don't report a session ID when Claude was started in a shell.
// These matches are navigation hints only. Never use them to manage a session.
export function shellCatalog(tabs, sessions, claudeTitles = {}) {
  const owned = new Set(tabs.filter(tab => !tab.closed).map(tab => tab.cli_session_id));
  const pending = sessions.filter(session => session.running && !session.paused &&
    !session.claude_desktop && !owned.has(session.id));
  const shells = tabs.filter(tab => tab.terminalKind === "shell" && !tab.closed && !tab.cli_session_id &&
    pending.some(session => session.workspace === tab.workspace));
  return {
    // A new OSC title can arrive after the first history snapshot. Invalidate
    // an unresolved lookup then, but never match on the generated title alone.
    shells: shells.map(({ id, sessionId, workspace }) => ({ id, sessionId, workspace, title: claudeTitles[sessionId] })),
    sessions: pending.map(({ id, title, workspace }) => ({ id, title, workspace })),
  };
}

export function promptMatches(history, sessions) {
  const text = history
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\s/g, "");
  return sessions.filter(session => {
    const title = session.title?.replace(/\s/g, "");
    return title?.length >= 5 && text.includes("❯" + title);
  }).map(session => session.id);
}

// Read just the history frame. Don't acquire a replay lease, resize the PTY,
// render escape sequences, or keep a subscription to a hidden terminal.
function readMatches(shell, sessions, signal) {
  return new Promise(resolve => {
    const socket = new WebSocket(runtimeSocketURL("/terminals/" + encodeURIComponent(shell.sessionId) + "/stream"));
    socket.binaryType = "arraybuffer";
    const cancel = () => finish(null);
    const timer = setTimeout(cancel, 5000);
    function finish(matches) {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      socket.onmessage = socket.onclose = socket.onerror = null;
      socket.close();
      resolve(matches);
    }
    signal.addEventListener("abort", cancel, { once: true });
    socket.onerror = socket.onclose = cancel;
    let history = false;
    socket.onmessage = ({ data }) => {
      if (typeof data === "string") {
        try { history = JSON.parse(data).type === "history"; } catch { cancel(); }
        return;
      }
      finish(history ? promptMatches(new TextDecoder().decode(data), sessions) : []);
    };
  });
}

// Keep established links visible while new shells and sessions are discovered.
// A changed connection, stopped session, or replaced shell invalidates its link.
export function retainedLinks(catalog, previous) {
  const links = new Map();
  if (!previous || previous.connection !== catalog.connection) return links;
  for (const session of catalog.sessions) {
    const id = previous.links.get(session.id);
    if (id && catalog.shells.some(shell => shell.id === id && shell.workspace === session.workspace)) {
      links.set(session.id, id);
    }
  }
  return links;
}

export async function matchShells({ shells, sessions }, signal, read = readMatches) {
  const hits = await Promise.all(shells.map(shell =>
    read(shell, sessions.filter(s => s.workspace === shell.workspace), signal).catch(() => null)));
  const links = new Map();
  for (const [index, ids] of hits.entries()) {
    if (ids?.length !== 1) continue;
    const ambiguous = hits.some((other, i) => i !== index && shells[i].workspace === shells[index].workspace &&
      (!other || other.includes(ids[0])));
    if (!ambiguous) links.set(ids[0], shells[index].id);
  }
  return links;
}

// The session list can arrive before the shell has drawn its first prompt.
// Each new terminal can draw its first prompt at a different time.
export function watchShellMatches(catalog, publish, read = readMatches) {
  const controller = new AbortController();
  const delays = [350, 1500];
  const started = Date.now();
  let timer;
  async function check(attempt) {
    const matches = await matchShells(catalog, controller.signal, read);
    if (controller.signal.aborted) return;
    if (matches.size < Math.min(catalog.shells.length, catalog.sessions.length) &&
        attempt < delays.length && Date.now() - started < 2000) {
      timer = setTimeout(() => check(attempt + 1), delays[attempt]);
      return;
    }
    publish(matches);
  }
  check(0);
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}

export const CLAUDE_EXIT_GRACE_MS = 6000;

// Exiting Claude in a shell clears its OSC title immediately, while the
// /cli/sessions snapshot can lag by up to one poll interval. Retain an
// exiting credit until the snapshot drops the session (or links it) or the
// grace window expires, so unmatched sessions never flash into the sidebar.
export function reconcileExitingShells(previous, tabs, sessions, links, connection, now = Date.now(), graceMs = CLAUDE_EXIT_GRACE_MS) {
  const owned = new Set(tabs.filter(tab => tab.kind === "terminal" && !tab.closed && tab.cli_session_id).map(tab => tab.cli_session_id));
  const running = sessions.filter(session => session.running && !session.paused && !session.claude_desktop && !owned.has(session.id));
  const runningIds = new Set(running.map(session => session.id));
  const liveShells = new Map();
  const active = new Map();
  const linkedByShell = new Map();
  if (links) {
    for (const [sessionId, shellId] of links) {
      if (runningIds.has(sessionId) && !linkedByShell.has(shellId)) linkedByShell.set(shellId, sessionId);
    }
  }
  for (const tab of tabs) {
    if (tab.kind !== "terminal" || tab.terminalKind !== "shell" || tab.closed || tab.cli_session_id) continue;
    liveShells.set(tab.id, tab);
    if (tab.claudeActive) {
      active.set(tab.id, { workspace: tab.workspace, linkedSessionId: linkedByShell.get(tab.id) || "" });
    }
  }
  const prior = previous?.connection === connection ? previous : null;
  const consumed = new Set();
  const exiting = [];
  for (const entry of prior?.exiting || []) {
    if (entry.until <= now) continue;
    if (entry.linkedSessionId) {
      if (runningIds.has(entry.linkedSessionId) && !links?.get(entry.linkedSessionId)) exiting.push(entry);
      continue;
    }
    const gone = [...entry.baseline].find(id => (!runningIds.has(id) || links?.get(id)) && !consumed.has(id));
    if (gone) {
      consumed.add(gone);
      continue;
    }
    const remaining = new Set([...entry.baseline].filter(id => runningIds.has(id) && !links?.get(id)));
    if (remaining.size > 0) {
      exiting.push(remaining.size === entry.baseline.size ? entry : { ...entry, baseline: remaining });
    }
  }
  const unlinkedByWorkspace = new Map();
  for (const session of running) {
    if (links?.get(session.id)) continue;
    if (!unlinkedByWorkspace.has(session.workspace)) unlinkedByWorkspace.set(session.workspace, []);
    unlinkedByWorkspace.get(session.workspace).push(session.id);
  }
  let exited = false;
  for (const [tabId, info] of prior?.active || []) {
    if (active.has(tabId)) continue;
    exited = true;
    const linkedId = info.linkedSessionId;
    // A shell that exited Claude while staying open still hides its explicit
    // link through retained shellLinks; only closed/unlinked exits need a credit.
    if (linkedId && liveShells.has(tabId) && links?.get(linkedId) === tabId) continue;
    if (linkedId && runningIds.has(linkedId) && !links?.get(linkedId)) {
      exiting.push({ id: tabId, workspace: info.workspace, linkedSessionId: linkedId, baseline: new Set([linkedId]), until: now + graceMs });
      continue;
    }
    const baseline = new Set(unlinkedByWorkspace.get(info.workspace) || []);
    if (baseline.size > 0) {
      exiting.push({ id: tabId, workspace: info.workspace, linkedSessionId: "", baseline, until: now + graceMs });
    }
  }
  return { connection, active, exiting, exited };
}
