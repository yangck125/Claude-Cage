// Align xterm.js DOM renderer rows to exact terminal grid columns and modern
// Unicode cell widths (Unicode 15+/Emoji Presentation, VS16, ZWJ, flags) so
// vertical dividers such as Claude Code's `/btw` split pane stay straight
// across mixed ASCII, CJK, styled spans, symbols, and emoji rows.

const KIND_DEFAULT = 0;
const KIND_TEXT_EMOJI = 1;
const KIND_EMOJI = 2;
const KIND_ZWJ = 3;
const KIND_RI = 4;

const EMOJI_PRESENTATION_RE = /\p{Emoji_Presentation}/u;
const EMOJI_RE = /\p{Emoji}/u;
const ZERO_WIDTH_RE = /[\p{Mn}\p{Me}\p{Cf}]/u;

function createPropertyValue(kind, width, shouldJoin = false) {
  return ((kind & 0xffffff) << 3) | ((width & 3) << 1) | (shouldJoin ? 1 : 0);
}

function isModernEastAsianWide(cp) {
  return (
    (cp >= 0x16fe0 && cp <= 0x16fff) ||
    (cp >= 0x17000 && cp <= 0x187f7) ||
    (cp >= 0x18800 && cp <= 0x18cd5) ||
    (cp >= 0x18d00 && cp <= 0x18d08) ||
    (cp >= 0x1aff0 && cp <= 0x1b2fb) ||
    (cp >= 0x1f200 && cp <= 0x1f2ff) ||
    (cp >= 0x20000 && cp <= 0x2fffd) ||
    (cp >= 0x30000 && cp <= 0x3fffd)
  );
}

function isVerticalBoxGlyph(ch) {
  if (!ch || ch.length !== 1) return false;
  const code = ch.charCodeAt(0);
  if (code < 0x2502 || code > 0x259f) return false;
  // Keep pure horizontal rules grouped in a single span; isolate vertical bars,
  // corners, junctions, and vertical block elements onto exact column starts.
  if (
    (code >= 0x2504 && code <= 0x2505) ||
    (code >= 0x2508 && code <= 0x2509) ||
    (code >= 0x254c && code <= 0x254d) ||
    code === 0x2550
  ) {
    return false;
  }
  return true;
}

export function createModernUnicodeProvider(baseProvider) {
  const widthCache = new Map();
  const emojiCache = new Map();

  function isEmoji(cp) {
    let cached = emojiCache.get(cp);
    if (cached === undefined) {
      cached = cp >= 0x00a9 && EMOJI_RE.test(String.fromCodePoint(cp));
      emojiCache.set(cp, cached);
    }
    return cached;
  }

  function wcwidth(cp) {
    if (cp < 0x0300) return baseProvider.wcwidth(cp);
    const cached = widthCache.get(cp);
    if (cached !== undefined) return cached;
    let width;
    if (cp === 0x200d || cp === 0xfe0e || cp === 0xfe0f) {
      width = 0;
    } else if (cp >= 0x1f1e6 && cp <= 0x1f1ff) {
      width = 2;
    } else if (cp >= 0x1f3fb && cp <= 0x1f3ff) {
      width = 2;
    } else if (isModernEastAsianWide(cp)) {
      width = 2;
    } else if (cp >= 0x2300 && EMOJI_PRESENTATION_RE.test(String.fromCodePoint(cp))) {
      width = 2;
    } else {
      width = baseProvider.wcwidth(cp);
      if (width === 1 && ZERO_WIDTH_RE.test(String.fromCodePoint(cp))) {
        width = 0;
      }
    }
    widthCache.set(cp, width);
    return width;
  }

  function charProperties(cp, preceding) {
    const prevWidth = (preceding >> 1) & 3;
    const prevKind = preceding >> 3;

    // Variation Selector-16 upgrades a preceding text-presentation emoji to width 2.
    if (cp === 0xfe0f && preceding !== 0) {
      if (prevKind === KIND_TEXT_EMOJI && prevWidth === 1) {
        return createPropertyValue(KIND_EMOJI, 2, true);
      }
      if (prevWidth > 0) {
        return createPropertyValue(prevKind, prevWidth, true);
      }
    }

    // Zero-Width Joiner binds the following emoji into the same grapheme cell.
    if (cp === 0x200d && prevWidth > 0) {
      return createPropertyValue(KIND_ZWJ, prevWidth, true);
    }

    // Emoji immediately following a ZWJ joins into the existing grapheme.
    if (prevKind === KIND_ZWJ && isEmoji(cp)) {
      return createPropertyValue(KIND_EMOJI, prevWidth || 2, true);
    }

    // Emoji skin-tone modifiers join onto a preceding emoji.
    if (cp >= 0x1f3fb && cp <= 0x1f3ff && (prevKind === KIND_EMOJI || prevKind === KIND_TEXT_EMOJI)) {
      return createPropertyValue(KIND_EMOJI, 2, true);
    }

    // Regional indicator pairs combine into a single 2-cell flag glyph.
    if (cp >= 0x1f1e6 && cp <= 0x1f1ff) {
      if (prevKind === KIND_RI) {
        return createPropertyValue(KIND_EMOJI, 2, true);
      }
      return createPropertyValue(KIND_RI, 2, false);
    }

    const width = wcwidth(cp);
    if (width === 0) {
      const shouldJoin = preceding !== 0 && prevWidth > 0;
      return createPropertyValue(shouldJoin ? prevKind : KIND_DEFAULT, shouldJoin ? prevWidth : 0, shouldJoin);
    }

    let kind = KIND_DEFAULT;
    if (width === 2 && isEmoji(cp)) {
      kind = KIND_EMOJI;
    } else if (width === 1 && isEmoji(cp)) {
      kind = KIND_TEXT_EMOJI;
    }
    return createPropertyValue(kind, width, false);
  }

  return {
    version: "15",
    wcwidth,
    charProperties,
  };
}

export function enableTerminalUnicode(terminal) {
  const service = terminal?._core?.unicodeService;
  const base = service?._providers?.["6"] || service?._activeProvider;
  if (!terminal?.unicode || !base) return false;
  if (!terminal.unicode.versions.includes("15")) {
    terminal.unicode.register(createModernUnicodeProvider(base));
  }
  terminal.unicode.activeVersion = "15";
  return true;
}

export function enableTerminalGridAlignment(terminal) {
  const core = terminal?._core;
  const renderer = core?._renderService?._renderer?.value;
  const rowFactory = renderer?._rowFactory;
  if (!rowFactory?.createRow || !rowFactory._workCell) return undefined;

  const originalCreateRow = rowFactory.createRow;
  rowFactory.createRow = function alignedCreateRow(
    line,
    row,
    isCursorRow,
    cursorStyle,
    cursorInactiveStyle,
    cursorX,
    cursorBlink,
    cellWidth,
    widthCache,
    linkStart,
    linkEnd,
  ) {
    const spans = originalCreateRow.call(
      this,
      line,
      row,
      isCursorRow,
      cursorStyle,
      cursorInactiveStyle,
      cursorX,
      cursorBlink,
      cellWidth,
      widthCache,
      linkStart,
      linkEnd,
    );
    if (!spans.length || !Number.isFinite(cellWidth) || cellWidth <= 0) {
      return spans;
    }
    const dpr = renderer._coreBrowserService?.dpr || globalThis.devicePixelRatio || 1;
    const work = this._workCell;
    const lineLength = line.length;
    const out = [];
    let col = 0;
    let prevPx = 0;

    const pinWidth = (node, startCol, cells) => {
      const endPx = Math.round((startCol + cells) * cellWidth * dpr) / dpr;
      const width = endPx - prevPx;
      if (width > 0) node.style.width = `${width}px`;
      prevPx = endPx;
    };

    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      const text = sp.textContent || "";
      if (!text) {
        out.push(sp);
        continue;
      }

      const startColSnapshot = col;
      const segments = [];
      let curText = "";
      let curStart = col;
      let curCells = 0;
      let matched = 0;

      while (col < lineLength && matched < text.length) {
        line.loadCell(col, work);
        const w = work.getWidth();
        if (w === 0) {
          col++;
          continue;
        }
        const raw = work.isInvisible() ? " " : (work.getChars() || " ");
        const actual = text[matched] === "\u00a0" && raw === " " ? "\u00a0" : raw;
        if (matched + actual.length > text.length) {
          col = startColSnapshot;
          segments.length = 0;
          break;
        }
        if (isVerticalBoxGlyph(raw)) {
          if (curCells > 0) {
            segments.push([curText, curStart, curCells]);
            curText = "";
            curCells = 0;
          }
          segments.push([actual, col, w]);
          curStart = col + w;
        } else {
          if (curCells === 0) curStart = col;
          curText += actual;
          curCells += w;
        }
        matched += actual.length;
        col += w;
      }

      if (matched !== text.length) {
        // Unexpected joined or synthesized span; leave remaining spans untouched.
        out.push(sp);
        for (let rest = i + 1; rest < spans.length; rest++) out.push(spans[rest]);
        return out;
      }
      if (curCells > 0) {
        segments.push([curText, curStart, curCells]);
      }

      if (segments.length <= 1) {
        if (segments.length === 1) {
          pinWidth(sp, segments[0][1], segments[0][2]);
        }
        out.push(sp);
      } else {
        for (let k = 0; k < segments.length; k++) {
          const node = k === 0 ? sp : sp.cloneNode(false);
          node.textContent = segments[k][0];
          pinWidth(node, segments[k][1], segments[k][2]);
          out.push(node);
        }
      }
    }
    return out;
  };

  return () => {
    rowFactory.createRow = originalCreateRow;
  };
}
