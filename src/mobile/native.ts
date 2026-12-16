import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

export interface HttpRequest { url: string; method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number }
export interface HttpResponse { status: number; headers: Record<string, string>; body: string }

/** Ponte para o plugin Java `GfnNative` (android/app/src/main/java/.../GfnNativePlugin.java). */
export interface GfnNativePlugin {
  /** HTTP nativo (OkHttp): sem CORS e com User-Agent/Origin livres. */
  http(req: HttpRequest): Promise<HttpResponse>;
  /** WebSocket nativo: permite Origin e subprotocolo (o WebView não permite). */
  wsOpen(o: { id: string; url: string; protocols: string[]; headers: Record<string, string>; timeoutMs: number }): Promise<void>;
  wsSend(o: { id: string; text: string }): Promise<void>;
  wsClose(o: { id: string }): Promise<void>;
  /** Cofre (Android Keystore, AES-GCM) para os tokens. */
  secureGet(o: { key: string }): Promise<{ value: string | null }>;
  secureSet(o: { key: string; value: string }): Promise<void>;
  secureRemove(o: { key: string }): Promise<void>;
  /** Abre página https da NVIDIA no navegador do sistema. */
  openExternal(o: { url: string }): Promise<void>;
  /** Tela cheia imersiva + tela sempre ligada durante o stream. */
  setImmersive(o: { on: boolean }): Promise<void>;
  /** Vibração curta (feedback dos botões virtuais). */
  vibrate(o: { ms: number }): Promise<void>;
  addListener(event: "wsMessage", cb: (e: { id: string; text: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: "wsClose", cb: (e: { id: string; code: number }) => void): Promise<PluginListenerHandle>;
}

export const GfnNative = registerPlugin<GfnNativePlugin>("GfnNative");
