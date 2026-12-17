import { virtualKey } from "./keymap.js";

export type KeySink = (vk: number, pressed: boolean, modifiers: number) => void;

const MOD_BIT: Record<string, number> = { ShiftLeft: 1, ControlLeft: 2, AltLeft: 4, MetaLeft: 8 };
export const isStickyMod = (code: string) => code in MOD_BIT;
type ModState = "off" | "once" | "lock";

/**
 * Lógica do teclado virtual (sem DOM).
 * - Tecla comum: envia "pressionada" ao encostar e "solta" ao soltar (segurar e multitoque funcionam, como nos jogos).
 * - Shift/Ctrl/Alt/Win: 1 toque = vale só para a próxima tecla ("once"); 2º toque = travado ("lock", p.ex. correr com Shift); 3º = solta.
 */
export class VirtualKeyboardModel {
  private mods = new Map<string, ModState>();
  private held = new Map<string, number>();     // code → VK pressionado (teclas comuns)
  constructor(private sink: KeySink) {}

  state(code: string): ModState { return this.mods.get(code) ?? "off"; }

  private mask(except?: string): number {
    let m = 0;
    for (const [code, st] of this.mods) if (st !== "off" && code !== except) m |= MOD_BIT[code];
    return m;
  }

  private sendMod(code: string, pressed: boolean) {
    const vk = virtualKey(code);
    if (vk !== undefined) this.sink(vk, pressed, this.mask(code));
  }

  tapModifier(code: string) {
    if (!isStickyMod(code)) return;
    const cur = this.state(code);
    if (cur === "off") { this.mods.set(code, "once"); this.sendMod(code, true); }
    else if (cur === "once") this.mods.set(code, "lock");
    else { this.sendMod(code, false); this.mods.delete(code); }
  }

  down(code: string) {
    const vk = virtualKey(code);
    if (vk === undefined || this.held.has(code)) return;
    this.held.set(code, vk);
    this.sink(vk, true, this.mask());
  }

  up(code: string) {
    const vk = this.held.get(code);
    if (vk === undefined) return;
    this.held.delete(code);
    this.sink(vk, false, this.mask());
    // modificadores "once" valem só para esta tecla
    for (const [m, st] of [...this.mods]) if (st === "once") { this.sendMod(m, false); this.mods.delete(m); }
  }

  releaseAll() {
    for (const [code, vk] of [...this.held]) { this.held.delete(code); this.sink(vk, false, 0); }
    for (const m of [...this.mods.keys()]) { this.sendMod(m, false); this.mods.delete(m); }
  }

  get active() { return this.held.size > 0 || this.mods.size > 0; }
}

interface Key { code: string; label: string; w?: number }
const k = (code: string, label: string, w = 1): Key => ({ code, label, w });
const letters = (s: string) => [...s].map((c) => k(`Key${c}`, c));

const MAIN: Key[][] = [
  [k("Escape", "Esc"), ...[..."1234567890"].map((d) => k(`Digit${d}`, d)), k("Minus", "-"), k("Equal", "="), k("Backspace", "⌫", 1.6)],
  [k("Tab", "Tab", 1.4), ...letters("QWERTYUIOP"), k("BracketLeft", "["), k("BracketRight", "]"), k("Backslash", "\\", 1.2)],
  [k("CapsLock", "Caps", 1.6), ...letters("ASDFGHJKL"), k("Semicolon", ";"), k("Quote", "'"), k("Enter", "Enter", 1.8)],
  [k("ShiftLeft", "Shift", 2.2), ...letters("ZXCVBNM"), k("Comma", ","), k("Period", "."), k("Slash", "/"), k("ArrowUp", "↑")],
  [k("ControlLeft", "Ctrl", 1.5), k("MetaLeft", "Win", 1.3), k("AltLeft", "Alt", 1.3), k("Space", "Espaço", 6), k("Fn", "F1-12", 1.6), k("ArrowLeft", "←"), k("ArrowDown", "↓"), k("ArrowRight", "→")],
];
const FN: Key[][] = [
  [k("Escape", "Esc"), ...Array.from({ length: 12 }, (_, i) => k(`F${i + 1}`, `F${i + 1}`))],
  [k("Insert", "Ins"), k("Delete", "Del"), k("Home", "Home"), k("End", "End"), k("PageUp", "PgUp"), k("PageDown", "PgDn"), k("PrintScreen", "PrtSc"), k("Pause", "Pause"), k("NumLock", "NumLk"), k("ScrollLock", "ScrLk")],
  [...[..."1234567890"].map((d) => k(`Numpad${d}`, `N${d}`)), k("NumpadAdd", "N+"), k("NumpadSubtract", "N-"), k("NumpadMultiply", "N*"), k("NumpadDivide", "N/")],
  [k("ShiftLeft", "Shift", 2.2), k("ControlLeft", "Ctrl", 1.5), k("AltLeft", "Alt", 1.3), k("MetaLeft", "Win", 1.3), k("ContextMenu", "Menu"), k("Backquote", "`"), k("NumpadDecimal", "N."), k("NumpadEnter", "NEnter", 1.6)],
  [k("Main", "ABC", 2), k("Space", "Espaço", 6), k("ArrowLeft", "←"), k("ArrowDown", "↓"), k("ArrowUp", "↑"), k("ArrowRight", "→")],
];

export interface VirtualKeyboardUi { model: VirtualKeyboardModel; setVisible(v: boolean): void; readonly visible: boolean; destroy(): void }

export function mountVirtualKeyboard(root: HTMLElement, sink: KeySink, haptic: (ms: number) => void = () => undefined): VirtualKeyboardUi {
  const model = new VirtualKeyboardModel(sink);
  const el = document.createElement("div");
  el.className = "vkb";
  el.hidden = true;
  let layer: "main" | "fn" = "main";
  const refresh = () => {
    el.querySelectorAll<HTMLElement>(".vk[data-mod]").forEach((b) => { b.dataset.state = model.state(b.dataset.code!); });
  };
  const render = () => {
    el.replaceChildren();
    for (const row of layer === "main" ? MAIN : FN) {
      const r = document.createElement("div");
      r.className = "vkrow";
      for (const key of row) {
        const b = document.createElement("div");
        b.className = "vk";
        b.textContent = key.label;
        b.dataset.code = key.code;
        b.style.flex = String(key.w ?? 1);
        if (isStickyMod(key.code)) b.dataset.mod = "1";
        const ids = new Set<number>();
        b.addEventListener("pointerdown", (e) => {
          e.preventDefault(); e.stopPropagation();
          haptic(6);
          if (key.code === "Fn" || key.code === "Main") { layer = key.code === "Fn" ? "fn" : "main"; render(); return; }
          b.setPointerCapture(e.pointerId); ids.add(e.pointerId);
          if (isStickyMod(key.code)) { model.tapModifier(key.code); refresh(); return; }
          if (ids.size === 1) { model.down(key.code); b.classList.add("on"); }
        });
        const end = (e: PointerEvent) => {
          if (!ids.delete(e.pointerId) || isStickyMod(key.code)) return;
          if (ids.size === 0) { model.up(key.code); b.classList.remove("on"); refresh(); }
        };
        b.addEventListener("pointerup", end);
        b.addEventListener("pointercancel", end);
        b.addEventListener("lostpointercapture", end);
        r.append(b);
      }
      el.append(r);
    }
    refresh();
  };
  render();
  el.addEventListener("contextmenu", (e) => e.preventDefault());
  root.append(el);
  return {
    model,
    get visible() { return !el.hidden; },
    setVisible(v) { el.hidden = !v; if (!v) { model.releaseAll(); layer = "main"; render(); } },
    destroy() { model.releaseAll(); el.remove(); },
  };
}
