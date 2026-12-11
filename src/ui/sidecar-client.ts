export interface SidecarGlobal {
  conversationId?: string | null;
  fetch?: (url: string, options?: RequestInit) => Promise<Response>;
  agent?: {
    sendMessage?: (message: string, convId?: string) => Promise<unknown>;
  };
  ui?: {
    setTabTitle?: (title: string | null) => void;
    toggleAuxPane?: (request: unknown) => void;
  };
}

declare global {
  interface Window {
    sidecar?: SidecarGlobal;
  }
}

export type ThemeMode = 'light' | 'dark';

function parseColorRgb(raw: string): [number, number, number] | null {
  const val = raw.trim().toLowerCase();
  if (!val) return null;

  if (val.startsWith('#')) {
    const hex = val.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) ? [r, g, b] : null;
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) ? [r, g, b] : null;
    }
    return null;
  }

  const rgbMatch = val.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    return Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) ? [r, g, b] : null;
  }

  return null;
}

export function detectSidecarTheme(): ThemeMode {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return 'light';
  }

  const root = document.documentElement;
  const style = getComputedStyle(root);
  const bg =
    style.getPropertyValue('--background').trim() ||
    style.getPropertyValue('--color-background-primary').trim();

  const rgb = parseColorRgb(bg);
  if (rgb) {
    const luminance = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
    return luminance < 0.5 ? 'dark' : 'light';
  }

  const attr = root.getAttribute('data-theme');
  if (attr === 'dark' || attr === 'light') {
    return attr;
  }

  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applySidecarThemeVariables(vars?: Record<string, string | undefined>): ThemeMode {
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    if (vars) {
      for (const [key, value] of Object.entries(vars)) {
        if (typeof value === 'string') {
          root.style.setProperty(key, value);
        }
      }
    }
    const mode = detectSidecarTheme();
    root.setAttribute('data-theme', mode);
    root.style.colorScheme = mode;
    return mode;
  }
  return 'light';
}

function fallbackUrlToken(): string {
  if (typeof window === 'undefined') return '';
  return new URLSearchParams(window.location.search).get('token') || '';
}

export async function callSidecarApi<T>(
  endpoint: string,
  body: Record<string, unknown> = {},
): Promise<T> {
  const payload = JSON.stringify(body);
  let res: Response;

  if (typeof window !== 'undefined' && typeof window.sidecar?.fetch === 'function') {
    res = await window.sidecar.fetch(endpoint, {
      method: 'POST',
      body: payload,
    });
  } else {
    const token = fallbackUrlToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['X-Sidecar-Token'] = token;
    }
    const targetUrl = token ? `${endpoint}?token=${encodeURIComponent(token)}` : endpoint;
    res = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: payload,
    });
  }

  const text = await res.text();
  let parsed: unknown = null;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      if (!res.ok) {
        throw new Error(text.trim());
      }
      throw new Error(`Invalid JSON response from ${endpoint}`);
    }
  }

  if (!res.ok) {
    const errMsg =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `Request to ${endpoint} failed (HTTP ${res.status})`;
    throw new Error(errMsg);
  }

  if (parsed === null || typeof parsed !== 'object') {
    throw new Error(`Empty response from ${endpoint}`);
  }

  return parsed as T;
}

export function canSendSidecarMessage(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    typeof window.sidecar?.agent?.sendMessage === 'function' && window.sidecar?.conversationId,
  );
}

export async function sendSidecarMessage(message: string): Promise<void> {
  if (typeof window === 'undefined' || typeof window.sidecar?.agent?.sendMessage !== 'function') {
    throw new Error('Sidecar agent messaging is unavailable in this view.');
  }
  await window.sidecar.agent.sendMessage(message);
}
