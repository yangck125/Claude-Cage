import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Check,
  ChevronRight,
  Computer,
  FolderInput,
  LoaderCircle,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { api, native, nativeAvailable } from "./api";
import { isWindowVisible, subscribeWindowVisibility } from "./window-visibility";
import { setClientContext } from "./client-context.mjs";
import { Modal } from "./modal";
import { applyInterfaceLanguage } from "./interface-language.mjs";
import { HostForm } from "./remote-host-form";
import { SSHConfigImport } from "./ssh-config-import";
import { WindowsWindowControls } from "./win-titlebar";
import logo from "./logo.png";
import "./remote-hosts.css";
import { translate, useTranslation } from "./interface-language.mjs";
import { localizeBackendMessage } from "./backend-message.mjs";
import { LanguageSettings } from "./language-settings";
import { createSessionBootstrapper } from "./workbench-dialog-state.mjs";

const Navigation = createContext(null);
export const useSSHNavigation = () => useContext(Navigation);
const identity = (context) =>
  `${context.mode}:${context.connection_id || "disconnected"}`;
const occupied = (status) =>
  Boolean(status?.running || status?.busy || status?.live_terminals);
const unknown = () => ({ known: false, message: "本机状态待确认" });
const recentKey = "cage-recent-environment";
function recent() {
  try {
    return localStorage.getItem(recentKey) || "";
  } catch {
    return "";
  }
}
function remember(value) {
  try {
    localStorage.setItem(recentKey, value);
  } catch {
    /* Optional preference. */
  }
}
function localSummary(status) {
  if (!status?.known) return translate("本机状态待确认");
  if (status.busy) return translate("本机正在处理环境操作");
  if (status.live_terminals)
    return translate("本机有 {0} 个活动终端", status.live_terminals);
  if (status.running) return translate("本机环境正在运行");
  return status.service_running ? translate("本机控制服务已启动") : translate("本机环境已停止");
}

export function ClientRoot({ children }) {
  const tr = useTranslation();
  const [languageReady, setLanguageReady] = useState(false);
  const [context, setContext] = useState(null);
  const [error, setError] = useState("");
  const currentIdentity = useRef(null);
  const currentText = useRef("");
  const mounted = useRef(false);
  const serial = useRef(0);
  const retryRef = useRef(null);
  const refresh = useCallback(async () => {
    const query = ++serial.current;
    const value = await api("/client/context");
    if (!mounted.current || query !== serial.current) return value;
    if (!["none", "local", "remote"].includes(value.mode))
      throw new Error("客户端未返回有效的工作环境，请更新 Cage。");
    const next = identity(value);
    if (currentIdentity.current && currentIdentity.current !== next) {
      // Destroy callbacks, local files in flight and input handlers from the previous generation.
      location.reload();
      return value;
    }
    currentIdentity.current = next;
    setClientContext(value);
    // Most polls return the same context; keep the object so the environment
    // shell does not re-render every two seconds.
    const text = JSON.stringify(value);
    if (text !== currentText.current) {
      currentText.current = text;
      setContext(value);
    }
    setError("");
    return value;
  }, []);
  useEffect(() => {
    mounted.current = true;
    let timer, started = false, polling = false;
    async function poll() {
      if (polling) return;
      polling = true;
      clearTimeout(timer);
      try {
        await refresh();
      } catch (e) {
        if (mounted.current) setError(e.message);
      }
      polling = false;
      // A hidden window only needs to notice a switched connection eventually;
      // returning to the window refreshes at once.
      if (mounted.current) timer = setTimeout(poll, isWindowVisible() ? 3000 : 30000);
    }
    const shown = () => {
      if (started && mounted.current && isWindowVisible()) void poll();
    };
    const unsubscribe = subscribeWindowVisibility(shown);
    const bootstrap = createSessionBootstrapper({
      initialToken: location.hash.slice(1),
      postSession: (token) => api("/session", { token }),
      clearHash: () => history.replaceState(null, "", location.pathname),
      onReady: async () => {
        try {
          await applyInterfaceLanguage(await api("/client/language"));
        } catch {
          // An older controller or an unavailable catalog uses the base UI.
        }
        if (!mounted.current) return;
        setLanguageReady(true);
        window.dispatchEvent(new Event("cage-session-ready"));
      },
      startPolling: async () => {
        if (!mounted.current) return;
        started = true;
        await poll();
      },
      refresh: poll,
      onError: (message) => {
        setError(message);
        setLanguageReady(true);
      },
    });
    retryRef.current = () => bootstrap().catch(() => {});
    void bootstrap().catch(() => {});
    return () => {
      mounted.current = false;
      clearTimeout(timer);
      retryRef.current = null;
      unsubscribe();
    };
  }, [refresh]);
  const reconnect = () => {
    setError("");
    if (nativeAvailable()) {
      void native("reconnect").catch(() => retryRef.current?.());
      return;
    }
    void retryRef.current?.();
  };
  return (
    <div
      className="client-shell"
      data-mac-titlebar={window.cageTitlebar || undefined}
      data-win-titlebar={window.cageWindowsTitlebar || undefined}
    >
      <WindowsWindowControls />
      {/* Keep the same spinner mounted through context, account and tab loading. */}
      <div className="client-launch" role="status">
        <LoaderCircle className="spin" size={18} />
        {tr("正在打开工作台…")}
      </div>
      {error && (
        <div className="client-error error-message" role="alert">
          {localizeBackendMessage(error, tr)}
          <button onClick={reconnect}>{tr("重新连接")}</button>
        </div>
      )}
      {languageReady && context ? (
        <Environment context={context} refresh={refresh}>
          {children}
        </Environment>
      ) : !error && <WorkbenchPending />}
    </div>
  );
}

export function WorkbenchPending() {
  return <span hidden className="workbench-pending" />;
}

function HostPicker({ ready, anchor, onClose, actions, refresh, children }) {
  const tr = useTranslation();
  if (ready) {
    return <Modal title="SSH 主机" anchor={anchor} onClose={onClose}>
      <div className="ssh-switcher">
        {children}
        <div className="ssh-list-heading">{actions}{refresh}</div>
      </div>
    </Modal>;
  }
  return <main className="ssh-welcome" aria-label={tr("选择工作环境")}>
    <div className="ssh-welcome-window">
      <section className="ssh-welcome-start">
        <div className="ssh-welcome-actions">
          <img src={logo} alt="" />
          <h1>Cage</h1>
          <div className="launch-actions">{actions}</div>
        </div>
        <LanguageSettings compact />
      </section>
      <section className="ssh-switcher">
        <header className="ssh-list-heading"><h2>{tr("已保存的主机")}</h2>{refresh}</header>
        {children}
      </section>
    </div>
  </main>;
}

function Environment({ context, refresh, children }) {
  const tr = useTranslation();
  const gateway = Boolean(context.desktop_gateway);
  const local = context.mode === "local" && !context.client_only;
  const remote = context.mode === "remote";
  const active = context.connection?.state === "connected" && remote;
  const localLost =
    gateway && local && context.connection?.state !== "connected";
  const ready = (local && !localLost) || active;
  const [expanded, setExpanded] = useState(false);
  const pickerAnchor = useRef(null);
  const [hostMenu, setHostMenu] = useState(null);
  const [hosts, setHosts] = useState([]);
  const [chosen, setSelected] = useState(context.candidate?.connection?.host_id || context.host_id || recent());
  const [form, setForm] = useState(null);
  const [importSSH, setImportSSH] = useState(false);
  const [remove, setRemove] = useState(null);
  const [stop, setStop] = useState(null);
  const [decision, setDecision] = useState(null);
  const [localLocked, setLocalLocked] = useState(false);
  const [localStatus, setLocalStatus] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [obsoleteFailure, setObsoleteFailure] = useState("");
  const [password, setPassword] = useState("");
  const runningAction = useRef(false);
  const serial = useRef(0);
  const secretForTrust = useRef(null);
  const shellPresent = useRef(true);
  const acknowledged = useRef(false);
  const awaitingTarget =
    !ready && gateway && !context.client_only && context.mode === "none";
  const [stayInSSH, setStayInSSH] = useState(() =>
    sessionStorage.getItem("cage-disconnected-generation") === context.connection_id
  );
  const mayEnterLocal = awaitingTarget && !stayInSSH && !expanded && context.candidate?.mode !== "remote";
  const windowOnlyChooser = mayEnterLocal && context.window_only;
  const existingLocal = localStatus?.known && localStatus.service_running && localStatus.controller_id;
  const defaultLocal = mayEnterLocal && (!context.window_only || (windowOnlyChooser && !context.candidate && existingLocal));
  const showHosts = expanded || (!ready && !defaultLocal && !windowOnlyChooser);
  const candidate = gateway ? context.candidate : null;
  const attempt = candidate?.connection || (!gateway ? context.connection : null);
  const verifying = attempt?.state === "connecting";
  const remoteLost = remote && !active && (gateway || !verifying);
  const connection = attempt?.state === "failed" && attempt.connection_id && attempt.connection_id === obsoleteFailure
    ? null : attempt;
  const connectionHostID = connection?.host_id || candidate?.host_id;
  const selected = !gateway && verifying && connectionHostID ? connectionHostID : chosen;
  const host = hosts.find((item) => item.id === selected);
  const menuHost = hostMenu && hosts.find(item => item.id === hostMenu.id);
  const retryHost = !ready && !expanded && host && !decision && (busy === "retry" || (
    connectionHostID === selected && connection?.state === "failed" && connection.error_code === "ssh_connect_failed"
  ));
  const pinnedFailure =
    connectionHostID === selected &&
    connection?.host_key &&
    ["host_key_unknown", "host_key_changed"].includes(connection.error_code);
  const needsDeploy = connectionHostID === selected && connection?.error_code === "deployment_required";
  const needsPassphrase = connectionHostID === selected && host?.auth.kind === "key_file" &&
    ["passphrase_required", "identity_invalid"].includes(connection?.error_code);
  const phase = connection?.phase || "";
  const connectingLabel = phase.startsWith("cloud_upload_")
    ? translate("正在上传部署包 {0}%", phase.slice("cloud_upload_".length))
    : translate({ cloud_install: "正在安装云端环境…", cloud_detect: "正在检测服务器…", cloud_start: "正在启动服务…" }[phase] || "正在验证…");
  const hostName = remote
    ? context.name || tr("远程主机")
    : local
      ? tr("本机环境")
      : tr("选择工作环境");
  const route = () => ({ connection_id: context.connection_id || "" });
  const hostRead = useRef(0);
  const load = useCallback(async () => {
    const read = ++hostRead.current;
    let result;
    try {
      result = await api("/client/hosts");
    } catch (e) {
      if (read === hostRead.current) throw e;
      return;
    }
    if (read !== hostRead.current) return;
    const { hosts = [] } = result;
    setHosts(hosts);
    setSelected((id) =>
      hosts.some((item) => item.id === id) ? id : hosts[0]?.id || "",
    );
    return hosts;
  }, []);
  const statusSerial = useRef(0);
  const readLocal = useCallback(async () => {
    const id = ++statusSerial.current;
    let result;
    try {
      result = await api("/client/local-status");
    } catch {
      result = unknown();
    }
    if (shellPresent.current && id === statusSerial.current)
      setLocalStatus(result);
    return result;
  }, []);
  useEffect(() => {
    shellPresent.current = true;
    load().catch((e) => setError(e.message));
    return () => {
      shellPresent.current = false;
      ++hostRead.current;
      ++serial.current;
    };
  }, [load]);
  useEffect(() => {
    if (!gateway || (local && !showHosts && !decision)) return;
    let live = true,
      timer;
    async function poll() {
      if (isWindowVisible()) await readLocal();
      if (live) timer = setTimeout(poll, isWindowVisible() ? 8000 : 30000);
    }
    poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [gateway, local, showHosts, decision, readLocal]);
  useEffect(() => {
    if (!ready && !defaultLocal && !acknowledged.current && nativeAvailable()) {
      native("workbenchReady")
        .then((ok) => {
          if (ok === true) acknowledged.current = true;
        })
        .catch(() => {});
    }
  }, [ready, defaultLocal]);
  const act = async (name, operation) => {
    if (runningAction.current) return;
    runningAction.current = true;
    setBusy(name);
    setError("");
    setLocalLocked(false);
    try {
      await operation();
    } catch (e) {
      setLocalLocked(e.status === 423);
      setError(
        e.status === 423
          ? "本机环境已锁定。请先返回本机解锁，再停止本机环境。"
          : e.message,
      );
    } finally {
      runningAction.current = false;
      setBusy("");
    }
  };
  async function refreshHosts() {
    secretForTrust.current = null;
    setPassword("");
    const updated = await load();
    if (!updated || connection?.state !== "failed" || !connection.connection_id) return;
    // A fingerprint or deployment prompt applies only to the settings that produced it.
    const settings = list => {
      const item = list.find(host => host.id === connectionHostID);
      return item && JSON.stringify({ ...item, name: undefined });
    };
    if (settings(hosts) !== settings(updated)) setObsoleteFailure(connection.connection_id);
  }
  const closeSidebar = () => {
    secretForTrust.current = null;
    pickerAnchor.current = null;
    setHostMenu(null);
    setExpanded(false);
    setPassword("");
    setError("");
  };
  const openSidebar = (event) => {
    pickerAnchor.current = event?.currentTarget || null;
    setHostMenu(null);
    setExpanded(true);
    setError("");
  };
  const cancel = async (pending = candidate) => {
    ++serial.current;
    if (pending) {
      try {
        await api("/client/cancel", { ...route(), candidate_id: pending.id });
      } catch (e) {
        // Another window may already have cancelled this candidate. Never
        // dismiss a newer one, and keep retry available for a real failure.
        if (e.status !== 409 || (await refresh()).candidate?.id === pending.id)
          throw e;
      }
    }
    secretForTrust.current = null;
    setDecision(null);
    setPassword("");
    await refresh();
  };
  async function commit(pending, action, status) {
    try {
      await api("/client/commit", {
        ...route(),
        candidate_id: pending.id,
        local_action: action,
        ...(action === "stop"
          ? { local_controller_id: status?.controller_id }
          : {}),
      });
    } catch (e) {
      if (action === "auto" && e.status === 409 && pending.mode === "remote") {
        const result = await readLocal();
        if (occupied(result) || !result.known) {
          setDecision({ pending, status: result });
          return;
        }
      }
      if (action === "stop" && e.status !== 423) {
        const actual = await readLocal();
        if (actual.known && !actual.service_running && !occupied(actual)) {
          setDecision(null);
          throw new Error(
            "本机环境已停止。目标连接未完成，请重新连接 SSH 主机。",
          );
        }
      }
      throw e;
    }
    remember(
      pending.mode === "local"
        ? "local"
        : pending.connection?.host_id || pending.host_id || selected,
    );
    // Commit already switched generations. Keep the picker in place until the
    // new document takes over instead of exposing the previous workbench.
    location.reload();
  }
  async function verified(pending) {
    if (pending.mode === "remote") {
      const status = await readLocal();
      if (!status.known || occupied(status)) {
        setDecision({ pending, status });
        return;
      }
    }
    await commit(pending, "auto");
  }
  // Advance only the candidate this window requested. An interrupted window can
  // explicitly resume a verified candidate without applying another window's choice.
  async function requestTarget(
    mode,
    { item = null, secret = "", cancelled = false, deploy = false, controllerID = "" } = {},
  ) {
    setPassword("");
    if (!gateway) {
      const old = context.connection;
      if (old?.state === "connecting") return;
      if (mode === "local")
        await api("/client/local", { connection_id: old?.connection_id || "" });
      else {
        if (old?.connection_id)
          await api("/client/disconnect", { connection_id: old.connection_id });
        await api("/client/connect", { host_id: item.id, passphrase: secret, deploy });
      }
      await refresh();
      return;
    }
    if (candidate && !cancelled) await cancel(candidate);
    secretForTrust.current = null;
    const pending = await api("/client/candidate", {
      ...route(),
      mode,
      ...(item ? { host_id: item.id, passphrase: secret, deploy } : {}),
      ...(controllerID ? { local_controller_id: controllerID } : {}),
    });
    const request = ++serial.current;

    let progress = pending;
    while (shellPresent.current && serial.current === request) {
      if (progress.connection?.state === "connected") {
        await verified(progress);
        return;
      }
      if (
        progress.connection?.state === "failed" ||
        progress.connection?.state === "disconnected"
      ) {
        if (item && secret && (progress.connection?.host_key || progress.connection?.error_code === "deployment_required"))
          secretForTrust.current = { id: item.id, secret };
        await refresh();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (!shellPresent.current || request !== serial.current) return;
      const value = await refresh();
      if (
        value.connection_id !== context.connection_id ||
        value.candidate?.id !== pending.id
      )
        return;
      progress = value.candidate;
    }
  }
  const trust = async () => {
    const saved = hosts.find((h) => h.id === connectionHostID);
    if (!saved || !connection.host_key)
      throw new Error("主机配置已变化，请重新连接。");
    const secret =
      password ||
      (secretForTrust.current?.id === saved.id
        ? secretForTrust.current.secret
        : "");
    if (candidate) await cancel(candidate);
    await api(
      `/client/hosts/${saved.id}`,
      { ...saved, host_key: connection.host_key },
      "PUT",
    );
    await load();
    setSelected(saved.id);
    await requestTarget("remote", { item: saved, secret, cancelled: true });
  };
  const disconnect = async () => {
    const next = await api(
      "/client/disconnect",
      gateway
        ? route()
        : { connection_id: context.connection?.connection_id || "" },
    );
    remember(context.host_id || selected);
    setPassword("");
    setExpanded(true);
    if (gateway) {
      sessionStorage.setItem("cage-disconnected-generation", next.connection_id);
      setStayInSSH(true);
    }
    await refresh();
  };
  const connectHost = (item, deploy = false) => {
    const selectedHost = item.id === selected;
    const secret = selectedHost && needsPassphrase ? password :
      deploy && secretForTrust.current?.id === item.id ? secretForTrust.current.secret : "";
    setSelected(item.id);
    setExpanded(true);
    void act("verify", () => requestTarget("remote", { item, secret, deploy }));
  };
  const manageHost = (action) => {
    setHostMenu(null);
    void act(action, async () => {
      if (action === "disconnect") return disconnect();
      if (candidate?.connection?.host_id === menuHost.id || candidate?.host_id === menuHost.id)
        await cancel(candidate);
      if (action === "edit") setForm({ host: menuHost });
      else setRemove(menuHost);
    });
  };
  // A normal app launch may start the local workbench. A window opened by
  // cage up can only attach to the controller the chooser has observed.
  const attemptedDefault = useRef(false);
  useEffect(() => {
    if (!defaultLocal || attemptedDefault.current) return;
    attemptedDefault.current = true;
    void act("local", () => requestTarget("local", { controllerID: context.window_only ? existingLocal : "" }));
  }, [defaultLocal, existingLocal]);
  const localButton = (label) => (
    <button
      disabled={
        Boolean(busy) ||
        (localStatus?.available === false &&
          localStatus?.known &&
          !localStatus.service_running)
      }
      onClick={() => act("local", () => requestTarget("local"))}
    >
      <Computer size={16} />
      {tr(label)}
    </button>
  );
  const modalOpen = Boolean(menuHost || form || importSSH || remove || stop || decision);
  const offerLocal = !context.client_only && (!local || localLost);
  const refreshButton = (
    <button className="icon-button" aria-label={tr("刷新")} title={tr("刷新")}
      disabled={Boolean(busy) || verifying} onClick={() => act("refresh-hosts", refreshHosts)}>
      <RefreshCw size={15} className={busy === "refresh-hosts" ? "spin" : undefined} />
    </button>
  );
  const hostActions = (
    <>
      {!ready && offerLocal && localButton("进入本机工作台")}
      <button className="ssh-add-host"
        aria-label={tr("添加远程主机")} title={tr("添加远程主机")}
        disabled={Boolean(busy) || verifying} onClick={() => setForm({ host: null })}>
        <Plus size={17} />{tr("添加远程主机")}
      </button>
      <button className={ready ? "icon-button" : "ssh-import"} aria-label={tr("导入本机 SSH 配置")} title={tr("导入本机 SSH 配置")}
        disabled={Boolean(busy) || verifying} onClick={() => setImportSSH(true)}>
        <FolderInput size={16} />{!ready && tr("导入本机 SSH 配置")}
      </button>
    </>
  );
  const decisionBusy = busy === "commit" || busy === "cancel";
  const cancelDecision = () => act("cancel", () => cancel(decision.pending));
  const unlockButton = localLocked && (
    <button
      disabled={Boolean(busy)}
      onClick={() =>
        act("unlock-local", async () => {
          const pending = decision?.pending || candidate;
          if (pending) await cancel(pending);
          setStop(null);
          setDecision(null);
          if (local && !localLost) {
            location.reload();
            return;
          }
          setExpanded(true);
          await requestTarget("local", { cancelled: true });
        })
      }
    >
      {tr("返回本机解锁")}
    </button>
  );
  const access = {
    expanded: showHosts,
    open: openSidebar,
    reconnectLocal: gateway ? () => act("local", () => requestTarget("local", { cancelled: true })) : undefined,
  };
  const showBackground =
    gateway &&
    !local &&
    localStatus &&
    (!localStatus.known ||
      occupied(localStatus) ||
      localStatus.service_running);
  return (
    <Navigation.Provider value={access}>
      {!local && !defaultLocal && (ready || !showHosts) && <header className="client-toolbar">
        {local ? (
          <Computer size={16} />
        ) : remote ? (
          <Server size={16} />
        ) : (
          <img className="brand-logo" src={logo} alt="" />
        )}
        <strong>{ready ? hostName : "Cage"}</strong>
        {ready && (
          <span className="client-toolbar-hint">
            {remote ? tr("SSH · 云端运行") : tr("当前工作环境")}
          </span>
        )}
        {ready && (
          <button className="ssh-fallback" title={tr("SSH 主机")} onClick={openSidebar}>
            <Server size={15} />
            {tr("SSH 主机")}
          </button>
        )}
      </header>}
      {showBackground && (
        <div className="local-background" role="status">
          <Computer size={16} />
          <div>
            <strong>
              {occupied(localStatus)
                ? tr("本机也在运行")
                : localSummary(localStatus)}
            </strong>
            {occupied(localStatus) && (
              <span>
                {localStatus.live_terminals
                  ? tr("{0} 个活动终端", (localStatus.live_terminals))
                  : localStatus.busy
                    ? tr("有操作正在进行")
                    : tr("正在占用本机资源")}
              </span>
            )}
          </div>
          {localStatus.known && localStatus.controller_id && (
            <button
              disabled={Boolean(busy)}
              onClick={() => {
                setError("");
                setStop(localStatus);
              }}
            >
              {tr("停止本机环境")}
            </button>
          )}
        </div>
      )}
      <div
        className="client-stage"
        inert={modalOpen || undefined}
        data-environment-dialog={modalOpen || (ready && showHosts) || undefined}
      >
        {retryHost ? (
          <main className="ssh-start">
            <section className="ssh-retry">
              <header>
                <Server size={26} />
                <div><h1>{host.name}</h1><small>{host.user}@{host.host}:{host.port}</small></div>
              </header>
              {busy ? <p role="status"><LoaderCircle size={15} className="spin" />{tr("正在连接…")}</p>
                : <p role="alert">{localizeBackendMessage(error || connection.message, tr) || tr("连接失败，请重试。")}</p>}
              <div className="remote-button-row">
                <button className="primary" disabled={Boolean(busy)}
                  onClick={() => {
                    // Keep the SSH view while replacing the failed candidate.
                    setStayInSSH(true);
                    void act("retry", () => requestTarget("remote", { item: host }));
                  }}>
                  {tr("重新连接")}
                </button>
                <button disabled={Boolean(busy)} onClick={openSidebar}>{tr("SSH 主机")}</button>
              </div>
            </section>
          </main>
        ) : showHosts && (
          <HostPicker ready={ready} anchor={pickerAnchor.current} actions={hostActions} refresh={refreshButton}
            onClose={(busy && busy !== "refresh-hosts") || verifying ? undefined : closeSidebar}>
            <div className="ssh-sidebar-body">
              {hosts.map((item) => {
                const isSelected = selected === item.id;
                const isConnected = context.host_id === item.id && active;
                const connecting = (busy === "verify" || busy === "trust") ? isSelected : verifying && connectionHostID === item.id;
                const prompt = isSelected && !isConnected && (needsPassphrase || needsDeploy);
                return (
                  <div className="ssh-host-item" key={item.id}>
                    <div className="ssh-host-line">
                      <button className="ssh-host-row" aria-current={isConnected || undefined}
                        disabled={Boolean(busy) || verifying || (isSelected && Boolean(pinnedFailure || prompt))}
                        onClick={() => isConnected ? closeSidebar() : connectHost(item)}>
                        <Server size={17} />
                        <span>
                          <strong>{item.name}</strong>
                          <small>{connecting ? connectingLabel : item.user + "@" + item.host + ":" + item.port}</small>
                        </span>
                        {connecting && <LoaderCircle className="spin" size={15} />}
                        {!ready && !connecting && !prompt && <ChevronRight className="ssh-connect-hint" size={16} />}
                        {isConnected && <Check size={15} aria-label={tr("已连接")} />}
                      </button>
                      <button className="icon-button ssh-more" aria-label={tr("所选主机操作") + " · " + item.name}
                        aria-haspopup="dialog" aria-expanded={menuHost?.id === item.id} disabled={Boolean(busy) || verifying}
                        onClick={event => setHostMenu({ id: item.id, anchor: event.currentTarget })}>
                        <MoreHorizontal size={17} />
                      </button>
                    </div>
                    {prompt && (
                      <form className="ssh-host-actions" onSubmit={event => {
                        event.preventDefault();
                        connectHost(item, needsDeploy);
                      }}>
                        {needsPassphrase && (
                          <label>
                            {tr("密钥口令（如果已设置）")}
                            <input type="password" autoComplete="off" autoFocus disabled={Boolean(busy)}
                              value={password} onChange={event => setPassword(event.target.value)} />
                          </label>
                        )}
                        <button className="primary" disabled={Boolean(busy) || verifying || Boolean(decision)}>
                          {needsDeploy ? tr("部署并连接") : tr("连接此主机")}
                        </button>
                      </form>
                    )}
                  </div>
                );
              })}
              {!hosts.length && !ready && (
                <div className="ssh-empty">
                  <p>{tr("还没有远程主机")}</p>
                </div>
              )}
              {ready && offerLocal && (
                <div className="ssh-local-action">
                  {localButton("进入本机工作台")}
                  <ChevronRight size={15} />
                </div>
              )}
              {error && !decision && !stop && !remove && (
                <p className="error-message" role="alert">
                  {localizeBackendMessage(error, tr)}
                </p>
              )}
              {connection?.state === "failed" &&
                (!connectionHostID || connectionHostID === selected) && (
                  <div className="ssh-connection" role="alert">
                    <strong>
                      {localizeBackendMessage(connection.message, tr) || tr("连接失败，请重试。")}
                    </strong>
                    {pinnedFailure && (
                      <>
                        <p>{tr("请与服务器管理员核对“")}{host?.name}{tr("”的主机指纹。")}</p>
                        <code>
                          {connection.host_key.algorithm}
                          <br />
                          {connection.host_key.fingerprint}
                        </code>
                        <button
                          disabled={Boolean(busy)}
                          className="primary"
                          onClick={() => act("trust", trust)}
                        >
                          <ShieldCheck size={15} />
                          {tr("我已核对指纹，信任此主机")}
                        </button>
                      </>
                    )}
                  </div>
                )}
              {remoteLost && !connection?.message && (
                <p className="ssh-help" role="status">
                  {tr("连接已断开。请重新连接并核对云端任务。")}
                </p>
              )}
              {!decision && (candidate || (!gateway && verifying)) && (
                <>
                  {candidate?.connection?.state === "connected" && !busy && (
                    <button
                      onClick={() => act("verify", () => verified(candidate))}
                    >
                      {tr("继续连接")}
                    </button>
                  )}
                  <button
                    disabled={gateway ? decisionBusy : Boolean(busy)}
                    onClick={() => gateway
                      ? cancel().catch((e) => setError(e.message))
                      : act("disconnect", disconnect)}
                  >
                    {tr("取消此次连接")}
                  </button>
                </>
              )}
            </div>
          </HostPicker>
        )}
        {ready ? (
          <div className="client-workbench" inert={showHosts || undefined}>{children}</div>
        ) : showHosts ? null : defaultLocal && !error && candidate?.connection?.state !== "failed" ? (
          <WorkbenchPending />
        ) : (
          <main className="environment-picker">
            <div className="environment-picker-header">
              <div className="startup-language-slot"><LanguageSettings compact /></div>
            </div>
            <div className="environment-picker-body">
              <img className="environment-logo" src={logo} alt="" />
              <h1>
                {localLost
                  ? tr("重新连接本机工作台")
                  : remoteLost
                    ? tr("重新连接 SSH 主机")
                    : defaultLocal ? tr("本机工作台连接未完成") : windowOnlyChooser ? tr("选择工作环境") : tr("连接 SSH 主机")}
              </h1>
              <p>
                {context.client_only
                  ? tr("通过 SSH 连接服务器，首次连接可自动部署 Cage。项目、应用和网络由服务器管理。")
                  : tr("本机和 SSH 主机使用同一个工作台。项目、应用和网络由选中的环境管理。")}
              </p>
              {!context.client_only &&
                localStatus?.known &&
                localStatus.available === false &&
                !localStatus.service_running && (
                  <p>{tr("本机运行组件不可用，可通过 SSH 连接服务器。")}</p>
                )}
              {error && (
                <p className="error-message" role="alert">
                  {localizeBackendMessage(error, tr)}
                </p>
              )}
              <div className="environment-actions">
                {!context.client_only && localButton(windowOnlyChooser ? "进入本机工作台" : "重新连接本机")}
                <button disabled={Boolean(busy)} onClick={openSidebar}>
                  <Server size={16} />
                  {tr("连接 SSH 主机")}
                </button>
              </div>
              {hosts.length > 0 && (
                <div className="environment-recent">
                  <h2>{tr("已保存的主机")}</h2>
                  {hosts.map((item) => (
                    <button key={item.id} disabled={Boolean(busy)} onClick={() => connectHost(item)}>
                      <Server size={15} />
                      {item.name}
                      {recent() === item.id && <small>{tr("上次使用")}</small>}
                    </button>
                  ))}
                </div>
              )}
              {busy === "local" && <p role="status">{tr("正在连接本机工作台…")}</p>}
              {candidate?.connection?.state === "failed" && (
                <p role="alert" className="error-message">
                  {localizeBackendMessage(candidate.connection.message, tr) || tr("连接失败，请重试。")}
                </p>
              )}
            </div>
          </main>
        )}
      </div>
      {menuHost && (
        <Modal title="所选主机操作" anchor={hostMenu.anchor} onClose={() => setHostMenu(null)}>
          <div className="ssh-host-menu">
            {active && context.host_id === menuHost.id ? (
              <button onClick={() => manageHost("disconnect")}><LogOut size={14} />{tr("断开连接")}</button>
            ) : <>
              <button onClick={() => manageHost("edit")}><Pencil size={14} />{tr("编辑")}</button>
              <button onClick={() => manageHost("remove-prompt")}><Trash2 size={14} />{tr("移除连接")}</button>
            </>}
          </div>
        </Modal>
      )}
      {form && (
        <HostForm
          initial={form.host}
          platform={context.client_platform}
          onClose={() => setForm(null)}
          onSaved={async (saved) => {
            secretForTrust.current = null;
            if (connection?.connection_id && (!gateway || saved.id === connectionHostID)) {
              setObsoleteFailure(connection.connection_id);
            }
            await load();
            setSelected(saved.id);
            setPassword("");
            setForm(null);
          }}
        />
      )}
      {importSSH && (
        <SSHConfigImport
          platform={context.client_platform}
          onClose={() => setImportSSH(false)}
          onSaved={async (added) => {
            await load();
            if (added.length) setSelected(added[0].id);
            setPassword("");
          }}
        />
      )}
      {remove && (
        <Modal
          title={tr("移除 SSH 主机")}
          onClose={busy ? undefined : () => setRemove(null)}
          footer={
            <>
              <button disabled={Boolean(busy)} onClick={() => setRemove(null)}>
                {tr("取消")}
              </button>
              <button
                className="primary"
                disabled={Boolean(busy)}
                onClick={() =>
                  act("remove", async () => {
                    await api(
                      `/client/hosts/${remove.id}`,
                      undefined,
                      "DELETE",
                    );
                    setRemove(null);
                    setPassword("");
                    await load();
                  })
                }
              >
                {tr("确认移除")}
              </button>
            </>
          }
        >
          <div className="ssh-dialog-body">
            <p>{tr("移除“")}{remove.name}{tr("”的本机连接配置？云端文件和任务会保留。")}</p>
            {error && <p role="alert">{localizeBackendMessage(error, tr)}</p>}
          </div>
        </Modal>
      )}
      {decision && (
        <Modal
          title={tr("切换到 SSH 主机")}
          onClose={decisionBusy ? undefined : cancelDecision}
          footer={
            <>
              <button disabled={decisionBusy} onClick={cancelDecision}>
                {tr("取消")}
              </button>
              <button
                disabled={decisionBusy}
                onClick={() =>
                  act("commit", () =>
                    commit(decision.pending, "keep", decision.status),
                  )
                }
              >
                {tr("保留本机运行")}
              </button>
              <button
                className="primary"
                disabled={
                  decisionBusy ||
                  !decision.status.known ||
                  !decision.status.controller_id
                }
                onClick={() =>
                  act("commit", () =>
                    commit(decision.pending, "stop", decision.status),
                  )
                }
              >
                {tr("停止本机并连接")}
              </button>
            </>
          }
        >
          <div className="ssh-dialog-body">
            <p>
              <Check size={16} />{" " + tr("已验证")}{" "}
              {hosts.find(
                (h) =>
                  h.id ===
                  (decision.pending.connection?.host_id ||
                    decision.pending.host_id),
              )?.name || tr("目标主机")}{" "}
              {tr("的 SSH 与 Cage 服务。")}
            </p>
            <p>
              <strong>{localSummary(decision.status)}。</strong>{" "}
              {tr("停止本机会结束终端任务并释放资源，未保存的内容可能丢失。选择保留后可以在云端工作台稍后停止。")}
            </p>
            {busy === "commit" && (
              <p role="status">{tr("正在确认环境切换，请稍候…")}</p>
            )}
            {error && (
              <p role="alert" className="error-message">
                {localizeBackendMessage(error, tr)}
              </p>
            )}
            {unlockButton}
          </div>
        </Modal>
      )}
      {stop && (
        <Modal
          title={tr("停止本机环境？")}
          onClose={busy ? undefined : () => setStop(null)}
          footer={
            <>
              <button disabled={Boolean(busy)} onClick={() => setStop(null)}>
                {tr("取消")}
              </button>
              <button
                className="primary"
                disabled={Boolean(busy)}
                onClick={() =>
                  act("stop", async () => {
                    await api("/client/local-stop", {
                      ...route(),
                      local_controller_id: stop.controller_id,
                    });
                    await readLocal();
                    setStop(null);
                  })
                }
              >
                {tr("确认停止本机")}
              </button>
            </>
          }
        >
          <div className="ssh-dialog-body">
            <p>
              {localSummary(stop)}
              {tr("。停止将结束本机终端任务并释放资源，未保存的内容可能丢失。云端任务继续运行。")}
            </p>
            {busy === "stop" && <p role="status">{tr("正在停止本机环境…")}</p>}
            {error && (
              <p role="alert" className="error-message">
                {localizeBackendMessage(error, tr)}
              </p>
            )}
            {unlockButton}
          </div>
        </Modal>
      )}
    </Navigation.Provider>
  );
}
