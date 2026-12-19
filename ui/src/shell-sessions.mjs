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
    activity = name && /^[◐◑◒◓]/u.test(value) ? "working" : undefined;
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
