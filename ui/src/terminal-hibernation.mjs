export const TERMINAL_HIBERNATE_MS = 5 * 60 * 1000;
export const MAX_WARM_BACKGROUND_TERMINALS = 3;

export function selectWarmTerminals(tabs, {
  visibleIds = new Set(),
  activeStatuses = new Map(),
  lastSeenAt = new Map(),
  now = Date.now(),
  maxWarm = MAX_WARM_BACKGROUND_TERMINALS,
  idleMs = TERMINAL_HIBERNATE_MS,
} = {}) {
  const warm = new Set();
  const candidates = [];

  for (const tab of tabs) {
    if (tab.kind !== "terminal") continue;
    if (visibleIds.has(tab.id)) {
      warm.add(tab.id);
      continue;
    }
    const status = activeStatuses.get(tab.id);
    if (!tab.closed && (status === "working" || status === "blocked" || tab.host_input)) {
      warm.add(tab.id);
      continue;
    }
    if (tab.closed || tab.incognito || tab.terminalKind === "claude-login") continue;
    const seen = lastSeenAt.get(tab.id);
    if (typeof seen !== "number" || !Number.isFinite(seen)) continue;
    if (now - seen < idleMs) {
      candidates.push({ id: tab.id, seen });
    }
  }

  candidates.sort((a, b) => b.seen - a.seen);
  for (const item of candidates.slice(0, Math.max(0, maxWarm))) {
    warm.add(item.id);
  }
  return warm;
}

export function nextHibernateDelay(tabs, warmIds, {
  visibleIds = new Set(),
  activeStatuses = new Map(),
  lastSeenAt = new Map(),
  now = Date.now(),
  idleMs = TERMINAL_HIBERNATE_MS,
} = {}) {
  let earliest = Infinity;
  for (const tab of tabs) {
    if (tab.kind !== "terminal" || !warmIds.has(tab.id) || visibleIds.has(tab.id)) continue;
    const status = activeStatuses.get(tab.id);
    if (!tab.closed && (status === "working" || status === "blocked" || tab.host_input)) continue;
    const seen = lastSeenAt.get(tab.id);
    if (typeof seen !== "number" || !Number.isFinite(seen)) continue;
    const remaining = Math.max(0, seen + idleMs - now);
    if (remaining < earliest) earliest = remaining;
  }
  return Number.isFinite(earliest) ? earliest : null;
}
