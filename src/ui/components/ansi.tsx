import React, { useMemo } from 'react';

interface AnsiState {
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
  strike: boolean;
  fgClass?: string;
  bgClass?: string;
  fgRgb?: string;
  bgRgb?: string;
}

interface AnsiSegment {
  text: string;
  state: AnsiState;
}

const DEFAULT_STATE: AnsiState = {
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  inverse: false,
  strike: false,
};

const STANDARD_COLORS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
] as const;

function xterm256ToCss(code: number): string | undefined {
  if (code < 0 || code > 255) return undefined;
  if (code < 16) {
    const palette = [
      '#1e1e1e', '#d14d41', '#3b9a57', '#c58b1f',
      '#2e7de9', '#9b59b6', '#1f9aa8', '#d4d4d4',
      '#6e7681', '#f47067', '#57ab5a', '#e3b341',
      '#539bf5', '#b083f0', '#39c5cf', '#f0f6fc',
    ];
    return palette[code];
  }
  if (code >= 232) {
    const gray = 8 + (code - 232) * 10;
    return `rgb(${gray}, ${gray}, ${gray})`;
  }
  const idx = code - 16;
  const r = Math.floor(idx / 36);
  const g = Math.floor((idx % 36) / 6);
  const b = idx % 6;
  const levels = [0, 95, 135, 175, 215, 255];
  return `rgb(${levels[r]}, ${levels[g]}, ${levels[b]})`;
}

function applySgrCodes(prev: AnsiState, rawParams: string): AnsiState {
  const next: AnsiState = { ...prev };
  const parts = rawParams === '' ? [0] : rawParams.split(';').map((s) => Number.parseInt(s || '0', 10));

  for (let i = 0; i < parts.length; i += 1) {
    const code = Number.isNaN(parts[i]) ? 0 : parts[i];
    if (code === 0) {
      return { ...DEFAULT_STATE };
    }
    if (code === 1) {
      next.bold = true;
    } else if (code === 2) {
      next.dim = true;
    } else if (code === 3) {
      next.italic = true;
    } else if (code === 4) {
      next.underline = true;
    } else if (code === 7) {
      next.inverse = true;
    } else if (code === 9) {
      next.strike = true;
    } else if (code === 21 || code === 22) {
      next.bold = false;
      next.dim = false;
    } else if (code === 23) {
      next.italic = false;
    } else if (code === 24) {
      next.underline = false;
    } else if (code === 27) {
      next.inverse = false;
    } else if (code === 29) {
      next.strike = false;
    } else if (code >= 30 && code <= 37) {
      next.fgClass = `ansi-fg-${STANDARD_COLORS[code - 30]}`;
      next.fgRgb = undefined;
    } else if (code === 39) {
      next.fgClass = undefined;
      next.fgRgb = undefined;
    } else if (code >= 40 && code <= 47) {
      next.bgClass = `ansi-bg-${STANDARD_COLORS[code - 40]}`;
      next.bgRgb = undefined;
    } else if (code === 49) {
      next.bgClass = undefined;
      next.bgRgb = undefined;
    } else if (code >= 90 && code <= 97) {
      next.fgClass = `ansi-fg-bright-${STANDARD_COLORS[code - 90]}`;
      next.fgRgb = undefined;
    } else if (code >= 100 && code <= 107) {
      next.bgClass = `ansi-bg-bright-${STANDARD_COLORS[code - 100]}`;
      next.bgRgb = undefined;
    } else if (code === 38 || code === 48) {
      const isFg = code === 38;
      const mode = parts[i + 1];
      if (mode === 5 && i + 2 < parts.length) {
        const css = xterm256ToCss(parts[i + 2]);
        if (isFg) {
          next.fgClass = undefined;
          next.fgRgb = css;
        } else {
          next.bgClass = undefined;
          next.bgRgb = css;
        }
        i += 2;
      } else if (mode === 2 && i + 4 < parts.length) {
        const r = Math.max(0, Math.min(255, parts[i + 2] || 0));
        const g = Math.max(0, Math.min(255, parts[i + 3] || 0));
        const b = Math.max(0, Math.min(255, parts[i + 4] || 0));
        const css = `rgb(${r}, ${g}, ${b})`;
        if (isFg) {
          next.fgClass = undefined;
          next.fgRgb = css;
        } else {
          next.bgClass = undefined;
          next.bgRgb = css;
        }
        i += 4;
      }
    }
  }

  return next;
}

// Matches OSC sequences, SGR CSI sequences, and other non-SGR CSI / escape sequences.
// eslint-disable-next-line no-control-regex
const ANSI_TOKEN_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[([0-9;]*)m|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_TOKEN_RE, '');
}

export function parseAnsi(input: string): AnsiSegment[] {
  const normalized = input.replace(/\r\n/g, '\n');
  const segments: AnsiSegment[] = [];
  let state: AnsiState = { ...DEFAULT_STATE };
  let lastIndex = 0;

  ANSI_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null = ANSI_TOKEN_RE.exec(normalized);

  while (match !== null) {
    if (match.index > lastIndex) {
      segments.push({
        text: normalized.slice(lastIndex, match.index),
        state: { ...state },
      });
    }
    if (match[1] !== undefined) {
      state = applySgrCodes(state, match[1]);
    }
    lastIndex = ANSI_TOKEN_RE.lastIndex;
    match = ANSI_TOKEN_RE.exec(normalized);
  }

  if (lastIndex < normalized.length) {
    segments.push({
      text: normalized.slice(lastIndex),
      state: { ...state },
    });
  }

  return segments;
}

function hasAnyStyle(state: AnsiState): boolean {
  return (
    state.bold ||
    state.dim ||
    state.italic ||
    state.underline ||
    state.inverse ||
    state.strike ||
    Boolean(state.fgClass) ||
    Boolean(state.bgClass) ||
    Boolean(state.fgRgb) ||
    Boolean(state.bgRgb)
  );
}

export interface AnsiTextProps {
  text: string;
  className?: string;
}

export const AnsiText: React.FC<AnsiTextProps> = ({ text, className }) => {
  const segments = useMemo(() => parseAnsi(text), [text]);

  return (
    <span className={className}>
      {segments.map((seg, idx) => {
        if (!hasAnyStyle(seg.state)) {
          return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
        }
        const classes: string[] = [];
        if (seg.state.bold) classes.push('ansi-bold');
        if (seg.state.dim) classes.push('ansi-dim');
        if (seg.state.italic) classes.push('ansi-italic');
        if (seg.state.underline) classes.push('ansi-underline');
        if (seg.state.inverse) classes.push('ansi-inverse');
        if (seg.state.strike) classes.push('ansi-strike');
        if (seg.state.fgClass) classes.push(seg.state.fgClass);
        if (seg.state.bgClass) classes.push(seg.state.bgClass);

        const inlineStyle: React.CSSProperties | undefined =
          seg.state.fgRgb || seg.state.bgRgb
            ? {
                color: seg.state.fgRgb,
                backgroundColor: seg.state.bgRgb,
              }
            : undefined;

        return (
          <span
            key={idx}
            className={classes.length > 0 ? classes.join(' ') : undefined}
            style={inlineStyle}
          >
            {seg.text}
          </span>
        );
      })}
    </span>
  );
};
