import assert from "node:assert/strict";
import test from "node:test";
import { macTerminalEditingInput, resolveWorkbenchShortcut, terminalZoomAction } from "./workbench-shortcuts.mjs";

const ctrl = (key, extra = {}) => ({ key, ctrlKey: true, altKey: false, metaKey: false, shiftKey: false, ...extra });
const cmd = (key, extra = {}) => ({ key, ctrlKey: false, altKey: false, metaKey: true, shiftKey: false, ...extra });

test("only unmodified Mac editing chords in the normal terminal buffer send readline input", () => {
  for (const [key, command, option] of [
    ["ArrowLeft", "\x01", "\x1bb"],
    ["ArrowRight", "\x05", "\x1bf"],
    ["Backspace", "\x01\x0b", "\x1b\x7f"],
  ]) {
    const event = cmd(key, { type: "keydown" });
    assert.equal(macTerminalEditingInput(event, "normal", true), command);
    assert.equal(macTerminalEditingInput({ ...event, metaKey: false, altKey: true }, "normal", true), option);
    assert.equal(macTerminalEditingInput(event, "normal", false), null);
    assert.equal(macTerminalEditingInput(event, "alternate", true), null);
    for (const extra of [{ type: "keyup" }, { isComposing: true }, { keyCode: 229 }, { ctrlKey: true },
      { altKey: true }, { shiftKey: true }, { metaKey: false }])
      assert.equal(macTerminalEditingInput({ ...event, ...extra }, "normal", true), null);
  }
});

test("Windows/Linux terminal preserves Ctrl+W/D/L/O/H for shell and CLI apps while Ctrl+T opens a terminal", () => {
  const ctx = { isMac: false, inTerminal: true, hasCurrentTab: true, switchTabCount: 3 };
  for (const key of ["w", "d", "l", "o", "h"]) {
    assert.equal(resolveWorkbenchShortcut(ctrl(key), ctx), null, `Ctrl+${key} must reach terminal`);
  }
  // Ctrl+T creates a new shell terminal and Ctrl+Shift+T opens a web page (matching macOS).
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("t"), ctx), { type: "new-shell" });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("T", { shiftKey: true }), ctx), { type: "new-page" });
  // Safe non-colliding workbench shortcuts still work from terminal.
  assert.deepEqual(resolveWorkbenchShortcut(ctrl(","), ctx), { type: "open-settings" });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("Enter", { shiftKey: true }), ctx), { type: "new-terminal" });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("W", { shiftKey: true }), ctx), { type: "close-tab" });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("Tab"), ctx), { type: "switch-relative", direction: 1 });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("Tab", { shiftKey: true }), ctx), { type: "switch-relative", direction: -1 });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("PageUp"), ctx), { type: "switch-relative", direction: -1 });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("PageDown"), ctx), { type: "switch-relative", direction: 1 });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("2"), ctx), { type: "switch-index", digit: 2 });
});

test("Windows/Linux remote desktop and plugin desktop apps keep Ctrl+W and Ctrl+, inside guest", () => {
  const pluginDesktop = { isMac: false, hasModal: true, inDesktopPane: true, hasCurrentTab: true };
  for (const key of ["w", ",", "o", "t", "d", "h", "l"]) {
    assert.equal(resolveWorkbenchShortcut(ctrl(key), pluginDesktop), null, `Ctrl+${key} must reach desktop app`);
  }
  // Regular settings/management modal without a desktop pane still closes on Ctrl+W.
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("w"), { isMac: false, hasModal: true, inDesktopPane: false }), { type: "close-modal" });
});

test("macOS keeps Cmd shortcuts in terminal and browser", () => {
  const ctx = { isMac: true, inTerminal: true, hasCurrentTab: true, switchTabCount: 3 };
  assert.deepEqual(resolveWorkbenchShortcut(cmd("w"), ctx), { type: "close-tab" });
  assert.deepEqual(resolveWorkbenchShortcut(cmd("t"), ctx), { type: "new-shell" });
  assert.deepEqual(resolveWorkbenchShortcut(cmd("t"), { isMac: true }), { type: "new-shell" });
  assert.deepEqual(resolveWorkbenchShortcut(cmd("T", { shiftKey: true }), ctx), { type: "new-page" });
  assert.deepEqual(resolveWorkbenchShortcut(cmd("o"), ctx), { type: "open-project" });
  assert.deepEqual(resolveWorkbenchShortcut(cmd("y"), ctx), { type: "show-history" });
  assert.deepEqual(resolveWorkbenchShortcut(cmd(","), ctx), { type: "open-settings" });
  assert.equal(resolveWorkbenchShortcut(ctrl("w"), ctx), null);
  assert.equal(resolveWorkbenchShortcut(ctrl("d"), ctx), null);
  // Cmd+Option / Cmd+Ctrl belong to guest apps (e.g. VS Code Close All Editors).
  assert.equal(resolveWorkbenchShortcut(cmd("w", { altKey: true }), ctx), null);
  assert.equal(resolveWorkbenchShortcut(cmd("l", { altKey: true }), ctx), null);
  assert.equal(resolveWorkbenchShortcut(cmd("w", { ctrlKey: true }), ctx), null);
  // Relative tab switch requires at least 2 tabs so single-tab editor keeps Cmd+Shift+[ / ].
  assert.equal(resolveWorkbenchShortcut(cmd("[", { shiftKey: true }), { ...ctx, switchTabCount: 1 }), null);
  assert.deepEqual(resolveWorkbenchShortcut(cmd("[", { shiftKey: true }), ctx), { type: "switch-relative", direction: -1 });
});

test("browser on Windows keeps Ctrl+T/Shift+T/W/L/D/H/Shift+O and rejects Shift variants where unintended", () => {
  const ctx = { isMac: false, hasCurrentTab: true, switchTabCount: 2 };
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("t"), ctx), { type: "new-shell" });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("T", { shiftKey: true }), ctx), { type: "new-page" });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("w"), ctx), { type: "close-tab" });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("l"), ctx), { type: "focus-address" });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("d"), ctx), { type: "add-favorite" });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("h"), ctx), { type: "show-history" });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("O", { shiftKey: true }), ctx), { type: "show-favorites" });
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("N", { shiftKey: true }), ctx), null);
  assert.equal(resolveWorkbenchShortcut(ctrl("D", { shiftKey: true }), ctx), null);
  assert.equal(resolveWorkbenchShortcut(ctrl("L", { shiftKey: true }), ctx), null);
  assert.equal(resolveWorkbenchShortcut(ctrl("W", { shiftKey: true }), ctx), null);
});

test("terminalZoomAction handles shifted Windows Ctrl+Shift+-/_/+ and 0/) reset", () => {
  assert.equal(terminalZoomAction({ key: "_", code: "Minus" }), "out");
  assert.equal(terminalZoomAction({ key: "-", code: "Minus" }), "out");
  assert.equal(terminalZoomAction({ key: "-", code: "NumpadSubtract" }), "out");
  assert.equal(terminalZoomAction({ key: "+", code: "Equal" }), "in");
  assert.equal(terminalZoomAction({ key: "=", code: "Equal" }), "in");
  assert.equal(terminalZoomAction({ key: ")", code: "Digit0" }), "reset");
  assert.equal(terminalZoomAction({ key: "0", code: "Digit0" }), "reset");
  assert.equal(terminalZoomAction({ key: "f", code: "KeyF" }), null);
});

test("non-Latin shortcuts preserve terminal ownership and respect the active layout", () => {
  const terminal = {isMac:false, inTerminal:true, hasCurrentTab:true};
  assert.equal(resolveWorkbenchShortcut(ctrl("ц", {code:"KeyW"}), terminal), null);
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("Ц", {code:"KeyW", shiftKey:true}), terminal), {type:"close-tab"});
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("б", {code:"Comma"}), terminal), {type:"open-settings"});
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("е", {code:"KeyT"}), {isMac:false}), {type:"new-shell"});
  assert.deepEqual(resolveWorkbenchShortcut(ctrl("Е", {code:"KeyT", shiftKey:true}), {isMac:false}), {type:"new-page"});
  assert.equal(resolveWorkbenchShortcut(ctrl("Dead", {code:"KeyT"}), {isMac:false}), null);
  assert.equal(resolveWorkbenchShortcut(ctrl("е", {code:"KeyT", isComposing:true}), {isMac:false}), null);
});
