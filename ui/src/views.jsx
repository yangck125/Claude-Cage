import { isMac, terminalModifier, shortcutKey } from "./platform.mjs";
import { macTerminalEditingInput, terminalZoomAction } from "./workbench-shortcuts.mjs";
import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useImperativeHandle,
  forwardRef,
} from "react";
import { useAppearance } from "./appearance";
import { terminalTheme, systemCodeFont } from "./appearance-state.mjs";
import { Terminal } from "../.generated/xterm.mjs";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { signInHistoryHint } from "./backend-message.mjs";
import { claudeLoginLink, isClaudeLoginLink } from "./terminal-login-link.mjs";
import { FitAddon } from "@xterm/addon-fit";
import RFB from "../.generated/novnc/core/rfb.js";
import { api, writeClipboard, nativeAvailable } from "./api";
import { runtimeSocketURL } from "./client-context.mjs";
import { readClipboardContent, transferFiles, hasFiles, imagePayload, prepareClipboardPaste, sendImage } from "./image-transfer";
import { terminalClipboardText } from "./terminal-clipboard.mjs";
import { openTerminalStream } from "./terminal-stream.mjs";
import { enableMacScroll } from "./terminal-scroll.mjs";
import { enableTerminalUnicode, enableTerminalGridAlignment } from "./terminal-alignment.mjs";
import { trackClaude } from "./shell-sessions.mjs";
import { sendFiles, shellFilePaths } from "./file-transfer";
import { installRemoteInput } from "./remote-input";
import { desktopInputChannel } from "./desktop-input-channel.mjs";
import { desktopTextInput } from "./desktop-text-input.mjs";
import { useWindowVisibility } from "./window-visibility";
import { followDisplaySize, limitDisplayHandshake } from "./remote-display.mjs";
import { guestKeys } from "./guest-keys.mjs";
import { RefreshCw, Clipboard, ArrowUpRight } from "lucide-react";
import { PausedSession } from "./paused-session";
import "@xterm/xterm/css/xterm.css";
import { useTranslation, translate } from "./interface-language.mjs";

const terminalAccountRequest = (path, options) => api("/cli" + path, options.body);

export const RemoteView = forwardRef(function RemoteView(
  { visible, retainWhileHidden = false, focused = true, keyboard, systemClipboard = true, tabId, copyScope = tabId, onStatus, onFallback, desktop = false, zoom = 1 },
  ref,
) {
  const windowVisible = useWindowVisibility();
  const screenVisible = visible && windowVisible;
  const box = useRef(),
    rfb = useRef(),
    input = useRef(),
    current = useRef({ visible, keyboard, onStatus, onFallback }),
    displayResize = useRef();
  current.current = { visible: screenVisible && focused, keyboard, systemClipboard, tabId, onStatus, onFallback, zoom };
  const failures = useRef(0);
  const [connection, setConnection] = useState("connecting"),
    [attempt, setAttempt] = useState(0),
    [sizeError, setSizeError] = useState(false);
  const [warm, setWarm] = useState(false);
  const retain = retainWhileHidden && windowVisible && connection === "connected";
  const streamWanted = screenVisible || (retain && warm);
  useEffect(() => {
    if (!retain) { setWarm(false); return; }
    if (screenVisible) { setWarm(true); return; }
    const timeout = setTimeout(() => setWarm(false), 2000);
    return () => clearTimeout(timeout);
  }, [retain, screenVisible]);
  useEffect(() => {
    if (!screenVisible || !focused) input.current?.deactivate();
    if (rfb.current) rfb.current.viewOnly = !screenVisible;
  }, [screenVisible, focused]);
  useEffect(() => { displayResize.current?.update(); }, [zoom]);
  useEffect(() => { input.current?.cancelCopy(); }, [copyScope]);
  useImperativeHandle(ref, () => ({
    focus: () => screenVisible && rfb.current?.focus(),
    edit: (action) =>
      screenVisible && input.current?.focused()
        ? input.current?.edit(action)
        : false,
    copy: () => screenVisible && input.current?.copy(),
    receiveCopy: (value) => screenVisible && input.current?.receiveCopy(value),
    paste: () => screenVisible && input.current?.readAndPaste(),
    pasteText: (text) => Boolean(screenVisible && input.current?.paste(text)),
    transfer: () =>
      screenVisible && onFallback(input.current?.text() || "", "可在此使用本机复制、粘贴。"),
  }));
  useEffect(() => {
    if (!streamWanted) return;
    const container = box.current;
    if (!container) return;
    let disposed = false,
      client,
      sizing,
      keys,
      clearHandshake,
      reconnectTimer;
    setConnection("connecting");
    setSizeError(false);
    const retry = () => {
      if (disposed) return;
      setConnection("disconnected");
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(
        () => setAttempt((v) => v + 1),
        Math.min(1000 * 2 ** failures.current++, 5000),
      );
    };
    const desktopPrefix = desktop ? "/claude-desktop" : "";
    const credentials = new AbortController();
    const desktopChannel = desktop ? desktopInputChannel(
      () => new WebSocket(runtimeSocketURL("/claude-desktop/input")),
      { legacyRequest: value => api("/input", { target: "desktop", id: "desktop", ...value }, "POST", {}, { signal: credentials.signal }) },
    ) : null;
    api(`${desktopPrefix}/vnc-credentials`, undefined, "GET", {}, { signal: credentials.signal })
      .then(({ password, display_scale, dynamic_scale, pixel_wheel }) => {
        if (disposed) return;
        client = new RFB(
          container,
          runtimeSocketURL(`${desktopPrefix}/vnc`),
          {
            credentials: { password }, cageBrowserDisplay: !desktop,
            // The Linux browser scrolls its page by the distance of a trackpad
            // gesture. A menu or a second pane declines it and gets wheel steps.
            cageWheelSink: !desktop && pixel_wheel === true
              ? wheel => api("/browser/wheel", wheel).then(reply => reply?.handled === true)
              : undefined,
          },
        );
        clearHandshake = limitDisplayHandshake(client);
        rfb.current = client;
        // A Linux guest takes key events as sent; see guest-keys.mjs.
        keys = guestKeys(client.sendKey.bind(client));
        client.sendKey = keys.sendKey;
        client.scaleViewport = true;
        client.resizeSession = false;
        client.background = "var(--paper)";
        client.qualityLevel = 8;
        client.compressionLevel = 2;
        client.addEventListener("firstframe", () => {
          if (disposed) return;
          failures.current = 0;
          setConnection("connected");
        });
        client.addEventListener("connect", () => {
          if (disposed) return;
          setConnection("waiting");
          sizing = followDisplaySize({
            client, container, desktop, density: display_scale, follow: dynamic_scale === true,
            zoom: () => current.current.zoom,
            resize: (size) => api(desktop ? "/claude-desktop/resize" : "/browser/resize", size),
            onError: () => setSizeError(true),
            onSuccess: () => setSizeError(false),
          });
          displayResize.current = sizing;
          const desktopText = desktop && desktopTextInput(
            client, desktopChannel?.request,
            committed => !disposed && (committed || current.current.visible),
            () => window.cageSharedClipboardActive,
          );
          const preparePaste = () => {
            const id = current.current.tabId;
            return prepareClipboardPaste(desktop ? "desktop" : "browser", id, {
              valid: () => !disposed && current.current.visible && current.current.tabId === id,
            });
          };
          input.current = installRemoteInput({
            events: client,
            setKeyboardTarget: target => client.cageSetKeyboardTarget(target),
            sendKey: (...key) => client.sendKey(...key),
            focus: () => client.focus(),
            pasteText: text => {
              if (desktop || current.current.systemClipboard) return client.cagePasteText(text);
              const prepared = preparePaste();
              return client.cageRunInput(() => prepared.send({ text })).finally(() => prepared.dispose());
            },
            runKeyAction: action => client.cageRunInput(action),
          }, container, {
            systemClipboard: () => current.current.systemClipboard,
            claudeDesktop: desktop,
            copyText: !desktop
              ? (_sendCopy, valid, { id, context, key }) => {
                if (current.current.systemClipboard !== false) return undefined;
                if (!valid()) throw new Error("复制位置已切换，请重新复制");
                return api("/browser/" + (key === "x" ? "cut" : "copy"), { id, context });
              }
              : undefined,
            setCopyContext: desktop ? undefined : (context, valid) => client.cageRunInput(async () => {
              if (!valid()) return;
              try { await api("/browser/copy-context", { id: current.current.tabId, context }); }
              catch {
                if (valid()) {
                  input.current?.cancelCopy();
                  current.current.onStatus("复制按钮同步暂未就绪，可使用复制快捷键或文本传递");
                }
                // A metadata failure must not cancel the user's queued click.
              }
            }),
            preparePaste,
            pasteContent: (content, prepared) => {
              const id = current.current.tabId;
              const valid = () => !disposed && current.current.visible && current.current.tabId === id;
              return client.cagePasteContent(content,
                (payload) => {
                  if (!valid()) throw new Error("输入目标已切换，请重新粘贴图片");
                  return payload.files || payload.fileSelection
                    ? sendFiles(payload, desktop ? "desktop" : "browser", id, { valid })
                    : sendImage(payload, desktop ? "desktop" : "browser", id, { prepared });
                }, valid, !desktop && !current.current.systemClipboard ? text => prepared.send({ text }) : undefined);
            },
            insertText: desktop ? desktopText.insert : (text) => {
              const id = current.current.tabId;
              return client.cageRunInput(() => {
                if (disposed || !current.current.visible || current.current.tabId !== id)
                  throw new Error("输入位置已切换，请重新输入");
                return api("/browser/insert-text", { id, text });
              });
            },
            insertComposition: (id, value) => client.cageRunInput(async () => {
              if (value.mode !== "cancel" && (disposed || !current.current.visible ||
                  (desktop ? "desktop" : current.current.tabId) !== id))
                throw new Error("输入位置已切换，请重新输入");
              const result = desktop ? await desktopChannel.request(value)
                : await api("/input", { target: "browser", id, ...value });
              if (value.mode !== "cancel" && !result.available)
                throw new Error("输入位置已失去焦点，请重新输入");
              return result;
            }, value),
            tabId: () => desktop ? "desktop" : current.current.tabId,
            caretRect: async (session) => {
              const id = desktop ? "desktop" : current.current.tabId;
              const value = desktop ? await desktopText.status(session)
                : await api("/input", { target: "browser", id, mode: "status", session });
              return !disposed && current.current.visible &&
                (desktop ? "desktop" : current.current.tabId) === id ? value : null;
            },
            mode: () => current.current.keyboard,
            isActive: () => current.current.visible,
            onStatus: (t) => current.current.onStatus(t),
            onFallback: (...args) => current.current.onFallback(...args),
          });
          if (current.current.visible && !document.activeElement?.closest(".chrome")) client.focus();
        });
        client.addEventListener("disconnect", () => {
          desktopChannel?.dispose();
          keys?.stop();
          if (disposed) return;
          input.current?.dispose();
          input.current = null;
          sizing?.dispose();
          displayResize.current = null;
          retry();
        });
        client.addEventListener("securityfailure", () => {
          retry();
        });
      })
      .catch(() => {
        retry();
      });
    return () => {
      disposed = true;
      credentials.abort();
      desktopChannel?.dispose();
      sizing?.dispose();
      displayResize.current = null;
      clearTimeout(reconnectTimer);
      input.current?.dispose();
      input.current = null;
      keys?.stop();
      clearHandshake?.();
      client?.disconnect();
      rfb.current = null;
    };
  }, [attempt, streamWanted, desktop]);
  useEffect(() => {
    if (focused && screenVisible && connection === "connected") {
      const t = setTimeout(() => { if (!document.activeElement?.closest(".chrome")) rfb.current?.focus(); }, 80);
      return () => clearTimeout(t);
    }
  }, [focused, screenVisible, connection]);
  return (
    <div className={`remote-view ${visible ? "" : "concealed"}`}>
      <div className="remote-canvas" ref={box} />
      {sizeError && connection === "connected" && (
        <div className="remote-size-warning connection-banner" role="alert">
          {translate("画面尺寸未能同步，显示比例可能不准确。")}
          <button onClick={() => displayResize.current?.retry()}>{translate("重试调整")}</button>
        </div>
      )}
      {connection !== "connected" && (
        // Once an attempt has failed, retries (automatic or from the button)
        // only spin the icon: the title and button stay put instead of
        // swapping with "connecting" on every attempt.
        <div className="view-overlay">
          <RefreshCw className={connection !== "disconnected" ? "spin" : ""} />
          <h3>
            {connection !== "disconnected" && failures.current === 0 ? translate("正在连接画面") : translate("画面连接已断开")}
          </h3>
          <p>{translate("后台任务不会因画面断开而自动结束。")}</p>
          {(connection !== "connecting" || failures.current > 0) && (
            <button
              className="primary"
              onClick={() => setAttempt((v) => v + 1)}
            >
              {translate("重新连接画面")}
            </button>
          )}
        </div>
      )}
    </div>
  );
});

export function TerminalView(props) {
  const [opened, setOpened] = useState(props.visible);
  const [replayedID, setReplayedID] = useState(null);
  useEffect(() => {
    if (props.visible || props.trackActivity) setOpened(true);
    else if (props.hibernated) setOpened(false);
  }, [props.visible, props.trackActivity, props.hibernated]);
  const { session } = props;
  const kind = session.terminalKind || session.kind;
  // A prompt lookup for another shell can finish before this PTY has even
  // delivered its first frame. Only this terminal's replay can retire it.
  const restoreTitle = kind === "shell" && !session.closed && !session.cli_session_id &&
    !session.incognito && session.id !== replayedID;
  if (!props.visible && (kind === "claude-login" || (props.hibernated && !restoreTitle) || (!opened && !props.trackActivity && !restoreTitle))) return null;
  return <OpenedTerminalView {...props} trackActivity={props.trackActivity || restoreTitle} onReplayed={setReplayedID} />;
}

// Switching back to a parked terminal briefly reopens its stream. Only
// mount the reconnect controls if the same visible pane keeps waiting.
function TerminalNote({ closed, children }) {
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (closed) return;
    const timer = setTimeout(() => setWaiting(true), 400);
    return () => clearTimeout(timer);
  }, [closed]);
  if (!closed && !waiting) return null;
  return <div className="terminal-note">{children}</div>;
}

function OpenedTerminalView({ session, visible, focused = true, sidebarResizing, onActivate, onStatus, onControls, onAccountChanged, onLoginTab, onContinued, onClaudeState, trackActivity, initialClaudeTitle, onReplayed }) {
  const tr = useTranslation();
  const { appearance, theme, variant } = useAppearance();
  const box = useRef(),
    instance = useRef(),
    resizeTerminal = useRef(),
    socket = useRef();
  const [connected, setConnected] = useState(false),
    [screenReady, setScreenReady] = useState(false),
    [historyGap, setHistoryGap] = useState(false),
    [preparing, setPreparing] = useState(Boolean(session.cli_session_id && !session.closed));
  const revealStartup = useRef();
  const hostInput = useRef(false);
  hostInput.current = Boolean(session.host_input);
  const paused = useRef(false);
  paused.current = Boolean(session.paused);
  const replayingHistory = useRef(false);
  const discardInput = useRef(null);
  useEffect(() => {
    if (session.paused) discardInput.current?.();
    if (instance.current) instance.current.options.disableStdin = Boolean(session.paused || replayingHistory.current);
  }, [session.paused]);
  const sessionClosed = useRef(false);
  sessionClosed.current = Boolean(session.closed);
  const claudeRunningRef = useRef(false);
  claudeRunningRef.current = Boolean(session.claude_running);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;
  const codeFontSizeRef = useRef(appearance.codeFontSize);
  codeFontSizeRef.current = appearance.codeFontSize;
  const focusInput = () => {
    if (visibleRef.current && !hostInput.current && !paused.current && !sessionClosed.current)
      instance.current?.focus();
  };
  useEffect(() => {
    setConnected(false);
    setScreenReady(false);
    setHistoryGap(false);
    let disposed = false, emittingPaste = false, inputChain = Promise.resolve();
    let inputTimer = null, pendingInput = [], inputGeneration = 0;
    const clearPendingInput = () => {
      inputGeneration++;
      clearTimeout(inputTimer);
      inputTimer = null;
      pendingInput = [];
    };
    discardInput.current = clearPendingInput;
    const enqueue = (action) => {
      const result = inputChain.then(action);
      inputChain = result;
      const reset = () => { if (inputChain === result) inputChain = Promise.resolve(); };
      result.then(reset, reset);
      return result;
    };
    const activateLogin = async (_event, uri) => {
      if (disposed || !visibleRef.current || !focusedRef.current || !isClaudeLoginLink(uri)) return;
      try {
        const tab = await api(`/terminals/${session.id}/login-link`, { url: uri });
        if (!disposed && visibleRef.current && focusedRef.current) await onLoginTab?.({ ...tab, url: uri });
      } catch (error) { if (!disposed) onStatus(error.message); }
    };
    const terminal = new Terminal({
      allowProposedApi: true,
      disableStdin: paused.current,
      linkHandler: { activate(event, uri) {
        if (isClaudeLoginLink(uri)) return void activateLogin(event, uri);
        // Keep xterm's user confirmation for other explicit HTTP(S) links.
        if (window.confirm(translate("打开此终端链接？\n{0}", uri))) window.open(uri, "_blank", "noopener,noreferrer");
      } },
      fontFamily: theme.fonts.code || systemCodeFont,
      fontSize: appearance.codeFontSize,
      lineHeight: 1.3,
      cursorBlink: true,
      macOptionClickForcesSelection: true,
      minimumContrastRatio: 4.5,
      scrollback: 3000,
      theme: terminalTheme(theme, variant),
    });
    enableTerminalUnicode(terminal);
    const fitter = new FitAddon();
    terminal.loadAddon(fitter);
    terminal.loadAddon(new WebLinksAddon(activateLogin, { urlRegex: claudeLoginLink }));
    terminal.open(box.current);
    const disposeGrid = enableTerminalGridAlignment(terminal);
    const disposeScroll = isMac ? enableMacScroll(terminal) : undefined;
    let claudeActive = Boolean(initialClaudeTitle || claudeRunningRef.current);
    const claude = trackClaude(terminal, state => {
      claudeActive = Boolean(state.title || state.activity);
      onClaudeState?.(session.id, state);
    }, initialClaudeTitle);
    instance.current = terminal;
    let startupPending = Boolean(session.cli_session_id && !session.closed);
    let startupVisible = !startupPending;
    setPreparing(startupPending);
    const reveal = () => {
      if (disposed || startupVisible) return;
      startupVisible = true;
      clearTimeout(startupTimer);
      setPreparing(false);
    };
    revealStartup.current = reveal;
    // A stalled launch or login prompt must remain accessible. The output is
    // retained in xterm throughout preparation, including on reconnect.
    let startupTimer = startupPending ? setTimeout(reveal, 8000) : null;
    const painted = () => {
      if (disposed || startupPending || startupVisible) return;
      const buffer = terminal.buffer.active;
      const screen = Array.from({ length: terminal.rows }, (_, row) =>
        buffer.getLine(buffer.viewportY + row)?.translateToString(true) || "",
      ).join("").replace(/\s/g, "");
      // Channel registration can precede the TUI's final repaint. Reveal only
      // after the confirmation has left the visible screen.
      if (!screen.includes("WARNING:Loadingdevelopmentchannels")) reveal();
    };
    const startupRender = terminal.onRender(painted);
    let lastSize = null;
    let pendingRepaint = false;
    const resize = (repaint = false) => {
      if (!box.current?.clientWidth || !box.current.clientHeight) return;
      try {
        // FitAddon.fit clears all rendered rows before the next paint. Keep
        // the current frame until xterm replaces it at the new dimensions.
        const size = fitter.proposeDimensions();
        if (size && Number.isFinite(size.cols) && Number.isFinite(size.rows) &&
            (terminal.cols !== size.cols || terminal.rows !== size.rows)) {
          terminal.resize(size.cols, size.rows);
        }
        // Size the local grid before the first background replay. Only the
        // visible pane may resize the PTY or request a remote repaint.
        if (!visibleRef.current) return;
        if (hostInput.current) {
          lastSize = null;
          return;
        }
        if (ws.readyState !== WebSocket.OPEN) return;
        const forceRepaint = repaint || (pendingRepaint && !sessionClosed.current && !outputEnded && !paused.current);
        pendingRepaint = false;
        const { cols, rows } = terminal;
        if (!forceRepaint && lastSize?.cols === cols && lastSize.rows === rows) return;
        ws.resize(cols, rows, forceRepaint);
        lastSize = { cols, rows };
      } catch {}
    };
    replayingHistory.current = false;
    let outputEnded = false;
    const ws = openTerminalStream({
      url: () => runtimeSocketURL(`/terminals/${session.id}/stream`),
      // xterm 6 exposes handler registration but no public parser position.
      // Use its actual state only at the replay/live boundary so split control
      // strings and UTF-8 C1 introducers need no second terminal parser.
      pendingControl() {
        const input = terminal._core._inputHandler;
        return input._parser.currentState !== input._parser.initialState || input._utf8Decoder.interim[0] === 0xc2;
      },
      ended: () => sessionClosed.current,
      control(state) {
        if (state.type === "terminal-end") outputEnded = true;
        if (state.type === "cli-startup") {
          startupPending = state.pending;
          if (startupPending && startupVisible) {
            startupVisible = false;
            setPreparing(true);
            clearTimeout(startupTimer);
            startupTimer = setTimeout(reveal, 8000);
          }
          terminal.refresh(0, terminal.rows - 1);
        }
      },
      write(data, historical, done) {
        replayingHistory.current = historical;
        terminal.options.disableStdin = historical || paused.current;
        let output = data;
        if (historical && (session.terminalKind || session.kind) === "claude-login") {
          const history = new TextDecoder().decode(data);
          if (history.trimEnd() === signInHistoryHint) {
            output = tr(signInHistoryHint) + history.slice(signInHistoryHint.length);
          }
        }
        terminal.write(output, () => {
          if (disposed) return;
          if (!historical) claude.flush();
          replayingHistory.current = false;
          terminal.options.disableStdin = paused.current;
          done();
        });
      },
      restore(mode, done) {
        setHistoryGap(mode === "gap");
        if (mode === "reset") {
          terminal.reset();
          done();
          return;
        }
        // End any partial control string and return to the normal screen.
        // DECSTR resets terminal modes without erasing its existing scrollback.
        replayingHistory.current = true;
        terminal.options.disableStdin = true;
        terminal.write("\x18\x1b\\\x1b[?1049l\x1b[!p\x1b[0m\r\n", () => {
          if (disposed) return;
          replayingHistory.current = false;
          terminal.options.disableStdin = paused.current;
          done();
        });
      },
      connection(active, parked) {
        if (disposed) return;
        if (!active) {
          clearPendingInput();
          lastSize = null;
        }
        setConnected(active);
        if (parked || (!active && !outputEnded && !sessionClosed.current)) {
          setScreenReady(false);
          terminal.blur();
        }
        if (!parked && !active) reveal();
      },
      ready(truncated, truncatedInteractive = false) {
        if (disposed) return;
        claude.flush();
        // The initial socket-open notification precedes any replay data.
        if (truncated !== undefined) onReplayed(session.id);
        setScreenReady(true);
        // Claude can keep a static prompt (horizontal rules, mode labels) while
        // emitting only cursor moves and changed cells; startup mode flags like
        // ?1000h/?1049h can also roll off the front of a truncated tail.
        const interactive = terminal.modes.mouseTrackingMode !== "none" ||
          terminal.buffer.active.type === "alternate" ||
          terminal.modes.applicationCursorKeysMode ||
          Boolean(terminal._core?.coreService?.isCursorHidden) ||
          claudeActive ||
          claudeRunningRef.current ||
          truncatedInteractive;
        const needsRepaint = Boolean(truncated) && interactive &&
          !sessionClosed.current && !outputEnded && !paused.current;
        if (!visibleRef.current) {
          if (needsRepaint) pendingRepaint = true;
          return;
        }
        const repaint = needsRepaint || pendingRepaint;
        pendingRepaint = false;
        resize(repaint);
      },
    });
    socket.current = ws;
    resizeTerminal.current = resize;
    const clipboardHandler = terminal.parser.registerOscHandler(52, async (data) => {
      if (disposed || replayingHistory.current || !visibleRef.current || !focusedRef.current || !box.current?.contains(document.activeElement)) return true;
      const text = terminalClipboardText(data);
      if (text === undefined) return true;
      try {
        await writeClipboard(text);
      } catch { if (!disposed) onStatus("无法写入本机剪贴板"); }
      return true;
    });
    const send = (data) => {
      if (hostInput.current || paused.current || !visibleRef.current || replayingHistory.current) return;
      if (disposed || ws.readyState !== WebSocket.OPEN) throw new Error("终端已断开，请重新连接后重试");
      // A redraw can produce several synchronous device replies. Preserve
      // byte order but send each event-loop batch as one PTY input message.
      pendingInput.push(data);
      if (inputTimer === null) inputTimer = setTimeout(() => {
        inputTimer = null;
        const data = pendingInput.join("");
        pendingInput = [];
        if (!disposed && visibleRef.current && !hostInput.current && !paused.current && ws.readyState === WebSocket.OPEN)
          ws.send(JSON.stringify({ type: "input", data }));
      }, 0);
    };
    terminal.onData((data) => {
      // Replayed history can contain DA/DSR/OSC queries; xterm's answers to
      // them belong to a past screen and would flood the shell's input.
      if (disposed || replayingHistory.current || paused.current || !visibleRef.current) return;
      const generation = inputGeneration;
      if (emittingPaste) send(data);
      else void enqueue(() => { if (generation === inputGeneration) send(data); }).catch(() => {});
    });
    const receive = (content) => {
      if (hostInput.current || paused.current) return;
      const drop = content?.kind === "drop";
      const generation = inputGeneration;
      const pasteAllowed = () => generation === inputGeneration && !disposed && visibleRef.current &&
        (drop || focusedRef.current) && !hostInput.current && !paused.current && ws.readyState === WebSocket.OPEN;
      // Attach rejection immediately, even while another image is in flight.
      const ready = Promise.resolve(content).then(value => ({ value }), error => ({ error }));
      void enqueue(async () => {
        const { value, error } = await ready;
        if (error) throw error;
        if (!pasteAllowed()) throw new Error("终端已切换或断开，请重新粘贴");
        let text = value.text || "";
        if (value.files || value.fileSelection) {
          const result = await sendFiles(value, "terminal", session.id, { valid: pasteAllowed });
          text = shellFilePaths(result.paths);
        }
        if (value.png) {
          const result = await sendImage(value, "terminal", session.id, { valid: pasteAllowed });
          text = shellFilePaths([result.path]);
        }
        if (!pasteAllowed()) throw new Error("终端已切换，请回到原终端重新粘贴");
        // Honor xterm's bracketed-paste mode without enqueuing behind this job.
        emittingPaste = true;
        try { terminal.paste(text); } finally { emittingPaste = false; }
      }).catch((error) => { if (!disposed) onStatus(error.message); });
    };
    const host = box.current;
    const onPaste = (event) => {
      if (!visibleRef.current || !focusedRef.current) return;
      event.preventDefault(); event.stopImmediatePropagation();
      const files = transferFiles(event.clipboardData);
      if (files.length === 1 && files[0].type.startsWith("image/")) receive(imagePayload(files[0]));
      else if (files.length) receive({ files });
      else if (event.clipboardData?.types.includes("text/plain")) receive({ text: event.clipboardData.getData("text/plain") });
    };
    const onDragOver = (event) => {
      if (!visibleRef.current || !hasFiles(event.dataTransfer)) return;
      event.preventDefault(); event.dataTransfer.dropEffect = "copy";
    };
    const onDrop = (event) => {
      if (!visibleRef.current || !hasFiles(event.dataTransfer)) return;
      event.preventDefault(); event.stopPropagation();
      onActivateRef.current?.();
      receive({ files: transferFiles(event.dataTransfer), kind: "drop" });
      terminal.focus();
    };
    host.addEventListener("paste", onPaste, true);
    host.addEventListener("dragover", onDragOver);
    host.addEventListener("drop", onDrop);
    const copySelection = () => {
      const text = terminal.getSelection();
      if (!text) {
        // Claude owns its TUI selection while mouse reporting is enabled. CSI-u
        // preserves Ctrl+Shift+C, which cannot be represented as plain Ctrl+C.
        if (terminal.modes.mouseTrackingMode !== "none") {
          void enqueue(() => send("\x1b[99;6u")).catch(error => {
            if (!disposed) onStatus(error.message);
          });
        } else {
          onStatus(translate("请先拖选要复制的终端文字"));
        }
        return;
      }
      void writeClipboard(text)
        .catch(() => onStatus("无法写入本机剪贴板"));
    };
    const onCopy = (event) => {
      if (!visibleRef.current || !focusedRef.current) return;
      event.preventDefault(); event.stopImmediatePropagation();
      const text = terminal.getSelection();
      if (text) event.clipboardData?.setData("text/plain", text);
      copySelection();
    };
    host.addEventListener("copy", onCopy, true);
    onControls?.({
      focus: focusInput,
      edit(action) {
        if (!visibleRef.current || !focusedRef.current || !box.current?.contains(document.activeElement)) return false;
        if (action === "copy") {
          copySelection();
          return true;
        }
        if (action === "paste") {
          receive(readClipboardContent());
          return true;
        }
        if (action === "selectAll") {
          terminal.selectAll();
          return true;
        }
        return false;
      },
    });
    terminal.attachCustomKeyEventHandler((event) => {
      // macOS can emit this keydown when switching input sources. Let the
      // following compositionend commit the text once, without an early flush.
      if (isMac && event.type === "keydown" && event.isComposing && event.key === "Unidentified" && event.keyCode === 0) {
        return false;
      }
      if (event.key === "Enter" && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey &&
          !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        if (event.type === "keydown") {
          // Bracketed insertion adds a line inside shell/CLI editors. Programs
          // without paste mode receive the distinct CSI-u Shift+Enter key.
          void enqueue(() => send(terminal.modes.bracketedPasteMode
            ? "\x1b[200~\n\x1b[201~" : "\x1b[13;2u")).catch(() => {});
        }
        return false;
      }
      if (event.type !== "keydown") return true;
      const editingInput = macTerminalEditingInput(event, terminal.buffer.active.type);
      if (editingInput !== null) {
        event.preventDefault();
        terminal.input(editingInput, true);
        return false;
      }
      const key = shortcutKey(event);
      const claudeImagePaste = ((session.terminalKind || session.kind) === "claude" || session.cli_session_id) &&
        event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && key === "v";
      if (claudeImagePaste && nativeAvailable()) {
        event.preventDefault();
        receive(readClipboardContent());
        return false;
      }
      if (!terminalModifier(event)) return true;
      if (key === "c") {
        event.preventDefault();
        copySelection();
        return false;
      }
      if (key === "v") {
        // Native paste events may be absent when the shortcut key is non-Latin.
        if (!nativeAvailable() && event.key.toLowerCase() === "v") return true;
        event.preventDefault();
        receive(readClipboardContent());
        return false;
      }
      if (key === "a") {
        event.preventDefault();
        terminal.selectAll();
        return false;
      }
      const zoom = terminalZoomAction(event);
      if (zoom) {
        event.preventDefault();
        terminal.options.fontSize = zoom === "reset"
          ? codeFontSizeRef.current
          : Math.max(10, Math.min(26, terminal.options.fontSize + (zoom === "out" ? -1 : 1)));
        resize();
        return false;
      }
      return isMac ? false : true;
    });
    resize();
    ws.setVisible(visibleRef.current);
    return () => {
      disposed = true;
      discardInput.current = null;
      clearPendingInput();
      clearTimeout(startupTimer);
      revealStartup.current = null;
      startupRender.dispose();
      clipboardHandler.dispose();
      claude.dispose();
      host.removeEventListener("paste", onPaste, true);
      host.removeEventListener("copy", onCopy, true);
      host.removeEventListener("dragover", onDragOver);
      host.removeEventListener("drop", onDrop);
      onControls?.(null);
      ws.close();
      socket.current = null;
      resizeTerminal.current = null;
      disposeScroll?.();
      disposeGrid?.();
      terminal.dispose();
      instance.current = null;
    };
  // The backend can replace a login PTY with the real Claude PTY while
  // retaining the tab ID. Recreate xterm for that new PTY generation so the
  // previous buffer can never be displayed as the new session's history.
  }, [session.id, session.generation, session.cli_session_id]);
  // During a sidebar drag the pane clips the existing grid. Re-observing
  // delivers its final size once, including for each visible split pane.
  useEffect(() => {
    if (sidebarResizing || !visible) return;
    const observer = new ResizeObserver(() => resizeTerminal.current?.());
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [sidebarResizing, visible]);
  useLayoutEffect(() => {
    // Transfer focus before the first paint of an already connected tab.
    if (!visible) instance.current?.blur();
    if (visible && focused && !preparing && socket.current?.readyState === WebSocket.OPEN) {
      instance.current?.focus();
    }
  }, [visible, focused, preparing]);
  useEffect(() => {
    socket.current?.setVisible(visible || trackActivity);
    if (visible) {
      if (socket.current?.readyState !== WebSocket.OPEN) return;
      resizeTerminal.current?.();
      // xterm cannot take focus until React has revealed the host. A control
      // the user focused while waiting for the screen keeps its keyboard input.
      if (focused && screenReady && !preparing && document.activeElement === document.body) focusInput();
    }
  }, [visible, trackActivity, focused, preparing, screenReady, session.host_input, session.paused, session.id, session.cli_session_id]);
  useEffect(() => {
    if (!instance.current) return;
    instance.current.options.theme = terminalTheme(theme, variant);
    instance.current.options.fontFamily = theme.fonts.code || systemCodeFont;
    instance.current.options.fontSize = appearance.codeFontSize;
    resizeTerminal.current?.();
  }, [theme, variant, appearance.codeFontSize]);
  return (
    <div className={`terminal-view ${visible ? "" : "concealed"}`} onClick={event => {
      if (event.target === event.currentTarget || event.target === box.current || event.target === instance.current?.textarea)
        focusInput();
    }}>
      {session.workspace_notice && <p className="connection-banner" role="status">{session.workspace_notice}</p>}
      {visible && session.paused && <PausedSession id={session.cli_session_id} request={terminalAccountRequest} onContinued={onContinued} disabled={!connected} />}
      {session.host_input && <p className="connection-banner" role="status">{tr("正在本机终端输入。关闭本机终端后可在这里继续。")}</p>}
      {historyGap && <p className="connection-banner" role="status">{tr("隐藏期间的输出超过回放上限，已接回最近的终端输出。")}</p>}
      <div className={`terminal-host ${preparing || !screenReady ? "terminal-preparing" : ""}`} ref={box} aria-hidden={preparing || !screenReady || undefined} />
      {preparing && (
        <div className="terminal-startup" role="status">
          <span>{tr("正在准备 Claude 会话…")}</span>
          <button onClick={() => revealStartup.current?.()}>{tr("显示启动过程")}</button>
        </div>
      )}
      {visible && (!connected || (!screenReady && !preparing)) && (
        <TerminalNote key={session.id} closed={session.closed}>
          {session.closed
            ? session.login_notice ? tr(session.login_notice) : tr("终端会话已结束。可点击项目右侧的终端图标新建终端。")
            : tr("正在连接终端…")}
          {!session.closed && !connected && (
            <button onClick={() => { setScreenReady(false); socket.current?.reconnect(); }}>
              <RefreshCw size={13} />
              {tr("重新连接")}
            </button>
          )}
        </TerminalNote>
      )}
    </div>
  );
}

export { Modal } from "./modal";
