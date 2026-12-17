import { useEffect, useState } from "react";
import { matchShells, retainedLinks, shellCatalog } from "./shell-sessions.mjs";

export function useShellLinks(tabs, sessions, connection) {
  const catalog = { connection, ...shellCatalog(tabs, sessions) };
  const [resolved, setResolved] = useState(null);
  const links = retainedLinks(catalog, resolved);
  const assigned = new Set(links.values());
  const pending = catalog.sessions.filter(session => !links.has(session.id));
  const available = catalog.shells.filter(shell => !assigned.has(shell.id) &&
    pending.some(session => session.workspace === shell.workspace));
  const lookup = available.length ? JSON.stringify({ shells: available, sessions: pending }) : "";
  useEffect(() => {
    if (resolved && (resolved.connection !== connection || resolved.links.size !== links.size)) {
      setResolved({ connection, links });
    }
  }, [resolved, connection, links]);
  useEffect(() => {
    if (!lookup) return;
    const controller = new AbortController();
    matchShells(JSON.parse(lookup), controller.signal).then(matches => {
      if (controller.signal.aborted || !matches.size) return;
      setResolved(previous => {
        const updated = new Map(previous?.connection === connection ? previous.links : []);
        for (const [session, shell] of matches) updated.set(session, shell);
        return { connection, links: updated };
      });
    });
    return () => controller.abort();
  }, [lookup, connection]);
  return links;
}
