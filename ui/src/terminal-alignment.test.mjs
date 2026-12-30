import assert from "node:assert/strict";
import test from "node:test";
import xterm from "@xterm/xterm";
import { enableTerminalUnicode, enableTerminalGridAlignment } from "./terminal-alignment.mjs";

function writeSync(terminal, data) {
  return new Promise((resolve) => terminal.write(data, resolve));
}

test("enableTerminalUnicode aligns wide emoji, VS16, ZWJ, flags, and CJK column widths with modern CLIs", async () => {
  const terminal = new xterm.Terminal({ cols: 80, rows: 10, allowProposedApi: true });
  assert.equal(enableTerminalUnicode(terminal), true);
  assert.equal(terminal.unicode.activeVersion, "15");

  const samples = [
    ["a", 1],
    ["中", 2],
    ["│", 1],
    ["⚡", 2],
    ["✨", 2],
    ["✅", 2],
    ["❌", 2],
    ["🤖", 2],
    ["📝", 2],
    ["⚠️", 2],
    ["✏️", 2],
    ["ℹ️", 2],
    ["👨‍💻", 2],
    ["👍🏽", 2],
    ["🇨🇳", 2],
    ["e\u0301", 1],
  ];

  for (const [text, expectedWidth] of samples) {
    terminal.reset();
    await writeSync(terminal, text);
    assert.equal(
      terminal.buffer.active.cursorX,
      expectedWidth,
      `expected cursorX=${expectedWidth} for ${JSON.stringify(text)}, got ${terminal.buffer.active.cursorX}`,
    );
  }
  terminal.dispose();
});

test("enableTerminalGridAlignment isolates vertical box glyphs and pins telescoping device-pixel span widths", () => {
  function makeSpan(text) {
    return {
      textContent: text,
      style: {},
      cloneNode() {
        return makeSpan("");
      },
    };
  }

  // Row: "中文  │ right" + "────"
  const cells = [
    { w: 2, ch: "中" },
    { w: 0, ch: "" },
    { w: 2, ch: "文" },
    { w: 0, ch: "" },
    { w: 1, ch: " " },
    { w: 1, ch: " " },
    { w: 1, ch: "│" },
    { w: 1, ch: " " },
    { w: 1, ch: "r" },
    { w: 1, ch: "─" },
    { w: 1, ch: "─" },
  ];
  const line = {
    length: cells.length,
    loadCell(col, target) {
      target._c = cells[col];
    },
  };
  const workCell = {
    _c: null,
    getWidth() { return this._c.w; },
    getChars() { return this._c.ch; },
    isInvisible() { return false; },
  };
  const rawSpans = [
    makeSpan("中文"),
    makeSpan("  │ r──"),
  ];
  const rowFactory = {
    _workCell: workCell,
    createRow() {
      return rawSpans.map((s) => makeSpan(s.textContent));
    },
  };
  const fakeTerminal = {
    _core: {
      _renderService: {
        _renderer: {
          value: {
            _rowFactory: rowFactory,
            _coreBrowserService: { dpr: 2 },
          },
        },
      },
    },
  };

  const dispose = enableTerminalGridAlignment(fakeTerminal);
  assert.equal(typeof dispose, "function");

  const cellWidth = 7.8272727;
  const aligned = rowFactory.createRow(line, 0, false, "block", "outline", 0, false, cellWidth, null, -1, -1);
  // "中文" | "  " | "│" | " r──" (horizontal dashes stay grouped)
  assert.deepEqual(
    aligned.map((s) => s.textContent),
    ["中文", "  ", "│", " r──"],
  );

  // Sum of widths before "│" equals Math.round(6 * cellWidth * dpr) / dpr exactly.
  const beforeBar = parseFloat(aligned[0].style.width) + parseFloat(aligned[1].style.width);
  const expectedBarX = Math.round(6 * cellWidth * 2) / 2;
  assert.equal(Number(beforeBar.toFixed(4)), expectedBarX);

  dispose();
  const restored = rowFactory.createRow(line, 0, false, "block", "outline", 0, false, cellWidth, null, -1, -1);
  assert.deepEqual(restored.map((s) => s.textContent), ["中文", "  │ r──"]);
});
