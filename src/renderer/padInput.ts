import type { StreamSession } from "../engine/stream.js";
import type { GamepadState } from "../engine/input.js";
import { connectedStandardPads, isGuidePressed, mergeStates, padBitmap, sameState, toGamepadState, type PadLike } from "./gamepad.js";

export interface PadInputOptions {
  /** Pad virtual (se ativo e com algum toque ou habilitado). */
  virtual?: () => PadLike | undefined;
  /** Botão Guide de um controle físico. */
  onGuide?: () => void;
  getPads?: () => ArrayLike<PadLike | null>;
  intervalMs?: number;
}

const neutral = (slot: number, bitmap: number): GamepadState => ({ controllerId: slot, bitmap, buttons: 0, leftTrigger: 0, rightTrigger: 0, leftStickX: 0, leftStickY: 0, rightStickX: 0, rightStickY: 0 });

/**
 * Lê controles físicos (Bluetooth/USB, via Gamepad API) e o pad virtual e envia só mudanças.
 * Com controle físico presente, o virtual é somado ao slot 0; sem ele, o virtual vira o slot 0.
 */
export function attachPads(stream: StreamSession, o: PadInputOptions = {}): () => void {
  const last = new Map<number, GamepadState>();
  let lastCount = 0;
  let guideLatched = false;
  const getPads = o.getPads ?? (() => navigator.getGamepads() as unknown as ArrayLike<PadLike | null>);

  const poll = () => {
    // Pausado (app em segundo plano): o servidor já foi zerado. Esquece o último estado para reenviar ao voltar.
    if (stream.isPaused) { last.clear(); lastCount = 0; return; }
    const phys = connectedStandardPads(getPads());
    const virt = o.virtual?.();
    const count = Math.max(phys.length, virt ? 1 : 0);
    const bitmap = padBitmap(count);
    const guide = phys.some(isGuidePressed);
    if (guide && !guideLatched) o.onGuide?.();
    guideLatched = guide;
    for (let slot = count; slot < lastCount; slot++) { stream.sendGamepad(neutral(slot, bitmap)); last.delete(slot); }
    for (let slot = 0; slot < count; slot++) {
      let state = phys[slot] ? toGamepadState(phys[slot], slot, bitmap) : toGamepadState(virt!, slot, bitmap);
      if (slot === 0 && phys[0] && virt) state = mergeStates(state, toGamepadState(virt, 0, bitmap));
      if (!sameState(last.get(slot), state) && stream.sendGamepad(state)) last.set(slot, state);
    }
    lastCount = count;
  };
  const timer = setInterval(poll, o.intervalMs ?? 8);
  return () => clearInterval(timer);
}
