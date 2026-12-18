import type { KV } from "../core/settings.js";

export interface UiPrefs { pad: boolean; trackpad: boolean; sensitivity: number; padOpacity: number; stretch: boolean; hints: boolean }
export const DEFAULT_PREFS: UiPrefs = { pad: true, trackpad: true, sensitivity: 1.6, padOpacity: 0.55, stretch: true, hints: true };
const KEY = "gfn.ui";

export function loadPrefs(kv: KV): UiPrefs {
  try {
    const p = JSON.parse(kv.getItem(KEY) ?? "{}");
    return {
      pad: typeof p.pad === "boolean" ? p.pad : DEFAULT_PREFS.pad,
      trackpad: typeof p.trackpad === "boolean" ? p.trackpad : DEFAULT_PREFS.trackpad,
      sensitivity: Number.isFinite(p.sensitivity) ? Math.min(4, Math.max(0.5, p.sensitivity)) : DEFAULT_PREFS.sensitivity,
      padOpacity: Number.isFinite(p.padOpacity) ? Math.min(1, Math.max(0.2, p.padOpacity)) : DEFAULT_PREFS.padOpacity,
      hints: typeof p.hints === "boolean" ? p.hints : DEFAULT_PREFS.hints,
      stretch: typeof p.stretch === "boolean" ? p.stretch : DEFAULT_PREFS.stretch,
    };
  } catch { return { ...DEFAULT_PREFS }; }
}
export function savePrefs(kv: KV, p: UiPrefs) { try { kv.setItem(KEY, JSON.stringify(p)); } catch { /* ignora */ } }
