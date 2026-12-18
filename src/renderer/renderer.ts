import QRCode from "qrcode";
import { StreamSession } from "../engine/stream.js";
import type { AccountConnection, Game, MobileApi, PreparedSession } from "../core/api.js";
import type { StreamSettings } from "../engine/types.js";
import { attachCapture } from "./capture.js";
import { attachMobileControls, type MobileControls } from "./mobileControls.js";
import { safeKV } from "../mobile/api.js";
import { loadPrefs, savePrefs, DEFAULT_PREFS } from "./prefs.js";
import { DEFAULT_SETTINGS } from "../engine/types.js";
import { IpcSignaling } from "./ipcSignaling.js";
import { cleanError, progressText } from "./progress.js";

const api: MobileApi = window.gfn;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const views = ["login", "library", "launch", "stream"] as const;
const show = (name: (typeof views)[number]) => views.forEach((v) => ($(`view-${v}`).hidden = v !== name));

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(message: string) {
  const el = $("toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 15000);
}

// ---------- login ----------
let challengeUrl = "";
let autoOpen = false;
api.auth.onChallenge(async (c) => {
  challengeUrl = c.verificationUriComplete;
  // Fluxo de celular: o login já abre no navegador com o código preenchido (sem digitar nem escanear).
  if (autoOpen) { autoOpen = false; void api.openExternal(challengeUrl); }
  $("user-code").textContent = c.userCode;
  try { $<HTMLImageElement>("qr").src = await QRCode.toDataURL(c.verificationUriComplete, { margin: 1, width: 180 }); } catch { /* sem QR: o código basta */ }
  $("challenge").hidden = false;
});

async function doLogin(resume = false) {
  $<HTMLButtonElement>("btn-login").disabled = true;
  autoOpen = !resume;
  try {
    await api.auth.login(resume);
    $("challenge").hidden = true;
    await enterLibrary();
  } catch (e) {
    const m = cleanError(e);
    if (!/cancel/i.test(m)) toast(`Login falhou: ${m}`);
    $("challenge").hidden = true;
  } finally { $<HTMLButtonElement>("btn-login").disabled = false; }
}
$("btn-login").addEventListener("click", () => void doLogin());
$("btn-open-login").addEventListener("click", () => void api.openExternal(challengeUrl));
$("btn-copy-code").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("user-code").textContent ?? ""); toast("Código copiado."); } catch { toast("Não foi possível copiar; digite o código."); }
});
$("btn-cancel-login").addEventListener("click", () => void api.auth.cancel());
$("btn-logout").addEventListener("click", async () => { $<HTMLDialogElement>("settings").close(); await api.auth.logout(); page = "home"; show("login"); });

// ---------- biblioteca ----------
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let searchSeq = 0;

/** Imagem do jogo sem corte feio: capa vertical preenche; imagem larga fica inteira sobre um fundo desfocado da própria arte. */
function artImage(box: HTMLElement, url: string) {
  const img = document.createElement("img");
  img.alt = ""; img.referrerPolicy = "no-referrer"; img.decoding = "async";
  img.addEventListener("load", () => {
    if (img.naturalWidth / Math.max(1, img.naturalHeight) > 1.1) { box.classList.add("wide"); box.style.setProperty("--art", `url("${url.replace(/["\\]/g, "")}")`); }
  });
  img.addEventListener("error", () => img.remove());
  img.src = url;
  box.append(img);
}

function tile(g: Game): HTMLElement {
  const b = document.createElement("button");
  b.className = "game";
  b.type = "button";
  const art = document.createElement("div");
  art.className = "art";
  if (g.imageUrl) artImage(art, g.imageUrl);
  const t = document.createElement("div"); t.className = "t"; t.textContent = g.title;
  const s = document.createElement("div"); s.className = "s"; s.textContent = g.store;
  b.append(art, t, s);
  b.addEventListener("click", () => void play(g.id, g.title, g.imageUrl));
  return b;
}

type LibMode = "catalog" | "mine";
let libMode: LibMode = "catalog";
let mineCache: Game[] | undefined;

async function loadLibrary(query: string) {
  const seq = ++searchSeq;
  $("library-status").textContent = "Carregando…";
  try {
    let games: Game[];
    if (libMode === "mine") {
      mineCache ??= await api.library.list();
      const q = query.trim().toLowerCase();
      games = mineCache.filter((g) => !q || `${g.title} ${g.store}`.toLowerCase().includes(q));
    } else games = await api.catalog.list(query);
    if (seq !== searchSeq) return;
    $("grid").replaceChildren(...games.map(tile));
    $("library-status").textContent = games.length ? ""
      : libMode === "mine" && !query.trim() ? "Nenhum jogo na sua biblioteca ainda. Vincule suas lojas em Configurações → Contas de jogos e sincronize."
      : "Nenhum jogo encontrado.";
  } catch (e) {
    if (seq === searchSeq) $("library-status").textContent = `Não foi possível carregar ${libMode === "mine" ? "a biblioteca" : "o catálogo"}: ${cleanError(e)}`;
  }
}
type Page = "home" | "lib" | "store";
let page: Page = "home";
const NAV: Record<Page, string> = { home: "nav-home", lib: "nav-lib", store: "nav-store" };
function setPage(p: Page) {
  page = p;
  for (const k of Object.keys(NAV) as Page[]) {
    $(NAV[k]).classList.toggle("on", k === p);
    $(NAV[k]).setAttribute("aria-selected", String(k === p));
  }
  $("page-home").hidden = p !== "home";
  $("page-grid").hidden = p === "home";
  if (p === "home") { void renderHome(); return; }
  libMode = p === "lib" ? "mine" : "catalog";
  $("grid-title").textContent = p === "lib" ? "Minha biblioteca" : "Loja";
  $("manual").hidden = p !== "store";
  void loadLibrary($<HTMLInputElement>("search").value);
}
$("nav-home").addEventListener("click", () => setPage("home"));
$("nav-lib").addEventListener("click", () => setPage("lib"));
$("nav-store").addEventListener("click", () => setPage("store"));

// ---------- início: "Continue jogando" + descobertas ----------
const RECENT_KEY = "gfn.recent";
function loadRecents(): Game[] {
  try {
    const raw = JSON.parse(safeKV().getItem(RECENT_KEY) ?? "[]");
    return (Array.isArray(raw) ? raw : []).filter((g) => g && /^\d{1,12}$/.test(String(g.id))).slice(0, 12).map((g) => ({
      id: String(g.id), title: String(g.title ?? "").slice(0, 120) || `App ${g.id}`, store: "",
      imageUrl: typeof g.imageUrl === "string" && g.imageUrl.startsWith("https://") ? g.imageUrl : undefined,
    }));
  } catch { return []; }
}
function rememberRecent(id: string, title: string | undefined, imageUrl: string | undefined) {
  const known = loadRecents().find((g) => g.id === id);
  const entry = { id, title: title ?? known?.title ?? `App ${id}`, imageUrl: imageUrl ?? known?.imageUrl };
  const list = [entry, ...loadRecents().filter((g) => g.id !== id)].slice(0, 12);
  try { safeKV().setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* sem armazenamento */ }
}
const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#fff"/><path d="M9.6 7.4v9.2l7.4-4.6z" fill="#111"/></svg>';
function pcard(g: Game, first: boolean, label: string): HTMLElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = first ? "pcard first" : "pcard";
  b.setAttribute("aria-label", `${label}: ${g.title}`);
  if (g.imageUrl) artImage(b, g.imageUrl);
  const nm = document.createElement("div"); nm.className = "nm"; nm.textContent = g.title;
  const go = document.createElement("div"); go.className = "go";
  go.innerHTML = `<div class="pl">${PLAY_ICON}<span></span></div><div class="trk"></div>`;
  (go.querySelector("span") as HTMLElement).textContent = label;
  b.append(nm, go);
  b.addEventListener("click", () => void play(g.id, g.title, g.imageUrl));
  return b;
}
let homeSeq = 0;
async function renderHome() {
  const seq = ++homeSeq;
  const box = $("recent");
  const recents = loadRecents();
  const draw = (items: Game[], nRecent: number) => {
    if (seq !== homeSeq) return;
    box.replaceChildren(...items.slice(0, 10).map((g, i) => pcard(g, i === 0, i < nRecent ? "Continuar" : "Jogar")));
  };
  draw(recents, recents.length);
  if (recents.length >= 5) return;
  // Completa com a sua biblioteca (mais jogados recentemente primeiro) e, se vazia, com o catálogo.
  const seen = new Set(recents.map((g) => g.id));
  const extra: Game[] = [];
  try { mineCache ??= await api.library.list(); extra.push(...mineCache); } catch { /* sem biblioteca */ }
  if (extra.length + recents.length < 5) { try { extra.push(...(await api.catalog.list(""))); } catch { /* sem catálogo */ } }
  draw([...recents, ...extra.filter((g) => !seen.has(g.id) && (seen.add(g.id), true))], recents.length);
}
$("hero").addEventListener("click", () => setPage("store"));
$("tile-cloud").addEventListener("click", () => setPage("store"));
$("tile-hot").addEventListener("click", () => setPage("store"));
$("tile-deals").addEventListener("click", () => toast("Ofertas das suas lojas: em breve."));
$("sec-recent").addEventListener("click", () => setPage("lib"));
$("sec-discover").addEventListener("click", () => setPage("store"));

// ---------- barra de status (relógio, bateria, rede, controle) ----------
function tickStatus() {
  $("st-clock").textContent = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  $("st-wifi").classList.toggle("off", !navigator.onLine);
  $("st-bt").classList.toggle("dim", !(navigator.getGamepads?.() ?? []).some((p) => p));
}
tickStatus();
setInterval(tickStatus, 15000);
window.addEventListener("online", tickStatus); window.addEventListener("offline", tickStatus);
window.addEventListener("gamepadconnected", tickStatus); window.addEventListener("gamepaddisconnected", tickStatus);
try {
  (navigator as any).getBattery?.().then((bt: any) => {
    const paint = () => {
      const pct = Math.round(bt.level * 100);
      $("st-pct").textContent = `${pct}%`;
      ($("st-fill") as HTMLElement).style.width = `${Math.max(8, pct)}%`;
      $("st-fill").parentElement!.parentElement!.classList.toggle("low", pct <= 15 && !bt.charging);
    };
    paint(); bt.addEventListener("levelchange", paint); bt.addEventListener("chargingchange", paint);
  }).catch(() => undefined);
} catch { /* sem Battery API */ }
$<HTMLInputElement>("search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  const q = (e.target as HTMLInputElement).value;
  searchTimer = setTimeout(() => void loadLibrary(q), 250);
});
$("manual").addEventListener("submit", (e) => {
  e.preventDefault();
  const id = $<HTMLInputElement>("manual-id").value.trim();
  if (/^\d{1,12}$/.test(id)) void play(id, undefined); else toast("Informe um ID numérico.");
});
let remoteApp: string | undefined;
async function refreshRemote() {
  const banner = $("resume-banner");
  try {
    const r = playing ? null : await api.session.remote();
    remoteApp = r?.appId;
    banner.hidden = !r;
    if (r) $("resume-text").textContent = `Há um jogo aberto na nuvem (app ${r.appId}). Retome de onde parou ou encerre para liberar.`;
  } catch { banner.hidden = true; }
}
$("resume-go").addEventListener("click", () => { if (remoteApp) void play(remoteApp, undefined); });
$("resume-end").addEventListener("click", async () => {
  $("resume-banner").hidden = true;
  try { await api.session.endRemote(); toast("Sessão encerrada."); } catch (e) { toast(cleanError(e)); await refreshRemote(); }
});
async function enterLibrary() { show("library"); void refreshRemote(); setPage(page); }

// ---------- configurações ----------
const dlg = $<HTMLDialogElement>("settings");
const form = $<HTMLFormElement>("settings-form");
const BITRATES = [10000, 20000, 35000, 50000, 75000, 100000, 150000];
const uiVal = (id: string) => $<HTMLInputElement>(id);
function fillBitrate(v: number) {
  const sel = $<HTMLSelectElement>("set-bitrate");
  const list = [...new Set([...BITRATES, v])].sort((x, y) => x - y);
  sel.replaceChildren(...list.map((n) => { const o = document.createElement("option"); o.value = o.textContent = String(n); return o; }));
  sel.value = String(v);
}
function showTab(k: string) {
  dlg.querySelectorAll<HTMLElement>(".stab").forEach((t) => { const on = t.dataset.tab === k; t.classList.toggle("on", on); t.setAttribute("aria-selected", String(on)); });
  dlg.querySelectorAll<HTMLElement>(".spane").forEach((p) => (p.hidden = p.dataset.pane !== k));
}
dlg.querySelectorAll<HTMLElement>(".stab").forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab!)));
function fillUi(p: ReturnType<typeof loadPrefs>) {
  uiVal("set-stretch").checked = p.stretch; uiVal("set-hints").checked = p.hints;
  uiVal("set-pad").checked = p.pad; uiVal("set-trackpad").checked = p.trackpad;
  uiVal("set-sens").value = String(p.sensitivity); uiVal("set-opacity").value = String(p.padOpacity);
}
function fillStream(s: StreamSettings) {
  for (const k of ["resolution", "fps", "codec", "keyboardLayout"]) { const el = form.elements.namedItem(k) as HTMLSelectElement | null; if (el) el.value = String((s as any)[k]); }
  fillBitrate(Number(s.maxBitrateKbps) || 50000);
}
$("btn-settings").addEventListener("click", async () => {
  fillStream(await api.settings.get());
  fillUi(loadPrefs(safeKV()));
  showTab("stream");
  dlg.showModal();
});
$("set-reset").addEventListener("click", () => { fillStream(DEFAULT_SETTINGS); fillUi(DEFAULT_PREFS); toast("Padrões restaurados. Toque em Salvar para aplicar."); });
form.addEventListener("submit", async (e) => {
  const action = (e.submitter as HTMLButtonElement | null)?.value;
  if (action !== "ok") return;
  const d = new FormData(form);
  const partial: Partial<StreamSettings> = {
    resolution: String(d.get("resolution")), fps: Number(d.get("fps")), maxBitrateKbps: Number(d.get("maxBitrateKbps")),
    codec: d.get("codec") as StreamSettings["codec"], keyboardLayout: String(d.get("keyboardLayout")),
  };
  await api.settings.set(partial);
  savePrefs(safeKV(), {
    ...loadPrefs(safeKV()),
    stretch: uiVal("set-stretch").checked, hints: uiVal("set-hints").checked,
    pad: uiVal("set-pad").checked, trackpad: uiVal("set-trackpad").checked,
    sensitivity: Math.min(4, Math.max(0.5, Number(uiVal("set-sens").value) || DEFAULT_PREFS.sensitivity)),
    padOpacity: Math.min(1, Math.max(0.2, Number(uiVal("set-opacity").value) || DEFAULT_PREFS.padOpacity)),
  });
});

// ---------- contas de jogos ----------
const accDlg = $<HTMLDialogElement>("accounts");
let accBusy = false;

function accStatus(a: AccountConnection): string {
  if (!a.isConnected) return a.supportsLinking ? "Não conectada" : "Vincule pelo site/app oficial do GeForce NOW";
  if (a.status === "expired") return "Vínculo expirado — reconecte";
  const who = a.displayName ? `Conectada como ${a.displayName}` : "Conectada";
  const n = a.syncedGames ? ` · ${a.syncedGames} jogos sincronizados` : "";
  const when = a.syncDate && !Number.isNaN(Date.parse(a.syncDate)) ? ` · ${new Date(a.syncDate).toLocaleDateString("pt-BR")}` : "";
  return `${who}${n}${when}${a.status === "sync_error" ? " · erro na última sincronização" : ""}`;
}

async function accAction(label: string, run: () => Promise<unknown>) {
  if (accBusy) return;
  accBusy = true;
  accDlg.querySelectorAll("button").forEach((b) => ((b as HTMLButtonElement).disabled = true));
  $("acc-list").dataset.busy = label;
  try { await run(); mineCache = undefined; toast(`${label}: pronto`); }
  catch (e) { const m = cleanError(e); if (!/cancel/i.test(m)) toast(`${label}: ${m}`); }
  finally { accBusy = false; delete $("acc-list").dataset.busy; await renderAccounts(); }
}

async function renderAccounts() {
  const list = $("acc-list");
  list.textContent = "Carregando…";
  let accounts: AccountConnection[];
  try { accounts = await api.accounts.list(); } catch (e) { list.textContent = `Não foi possível carregar as contas: ${cleanError(e)}`; accDlg.querySelectorAll("button").forEach((b) => ((b as HTMLButtonElement).disabled = false)); return; }
  list.replaceChildren(...accounts.map((a) => {
    const row = document.createElement("div"); row.className = "acc";
    const info = document.createElement("div"); info.className = "acc-info";
    const name = document.createElement("div"); name.className = "acc-name"; name.textContent = a.label;
    const st = document.createElement("div"); st.className = `acc-st ${a.status}`; st.textContent = accStatus(a);
    info.append(name, st);
    const btns = document.createElement("div"); btns.className = "acc-btns";
    const add = (text: string, fn: () => void) => { const b = document.createElement("button"); b.type = "button"; b.textContent = text; b.addEventListener("click", fn); btns.append(b); };
    if ((!a.isConnected || a.status === "expired") && a.supportsLinking) add(a.status === "expired" ? "Reconectar" : "Conectar", () => {
      toast("Abrindo o login da loja no navegador…");
      void accAction(`Conectar ${a.label}`, () => api.accounts.link(a.provider));
    });
    if (a.isConnected && a.supportsSync) add("Sincronizar", () => void accAction(`Sincronizar ${a.label}`, async () => {
      const r = await api.accounts.sync(a.provider);
      if (r.phase === "failed") throw new Error("a loja reportou falha na sincronização");
      if (r.phase === "timed_out") toast("Ainda sincronizando; veja de novo em instantes.");
    }));
    if (a.isConnected && a.supportsLinking) add("Desconectar", () => void accAction(`Desconectar ${a.label}`, () => api.accounts.unlink(a.provider)));
    row.append(info, btns);
    return row;
  }));
  accDlg.querySelectorAll("button").forEach((b) => ((b as HTMLButtonElement).disabled = false));
}
$("btn-accounts").addEventListener("click", () => { dlg.close(); accDlg.showModal(); void renderAccounts(); });
$("acc-refresh").addEventListener("click", () => void renderAccounts());
$("acc-close").addEventListener("click", () => { void api.accounts.cancelLink(); accDlg.close(); if (libMode === "mine") void loadLibrary($<HTMLInputElement>("search").value); });

// ---------- jogar ----------
let playing = false;
let backAction: (() => void) | undefined;   // definido durante launch/stream
api.onBack(() => {
  if (accDlg.hasAttribute("open")) { $("acc-close").click(); return; }
  if ($("settings").hasAttribute("open")) { $<HTMLDialogElement>("settings").close(); return; }
  if (backAction) backAction(); else if (page !== "home") setPage("home"); else api.exitApp();
});
$("btn-cancel-launch").addEventListener("click", () => void api.session.cancel());
const offProgress = api.session.onProgress((p) => {
  const t = progressText(p);
  $("launch-title").textContent = t.title;
  $("launch-detail").textContent = t.detail;
});
void offProgress;

async function play(appId: string, title: string | undefined, imageUrl?: string) {
  if (playing) return;
  playing = true;
  rememberRecent(appId, title, imageUrl);
  show("launch");
  backAction = () => void api.session.cancel();
  $("launch-title").textContent = "Conectando…";
  $("launch-detail").textContent = title ?? "";
  let keep = false;
  try {
    const prepared = await api.session.prepare(appId, title);
    const settings = await api.settings.get();
    keep = (await runStream(prepared, settings)) === "dropped";
  } catch (e) {
    const m = cleanError(e);
    if (!/cancel/i.test(m)) toast(m);
  } finally {
    // Queda de conexão/segundo plano: a sessão fica aberta na nuvem para retomar depois. Saída pelo usuário: encerra.
    if (!keep) await api.session.stop().catch(() => undefined);
    else await api.session.release().catch(() => undefined);
    playing = false;
    api.setFullscreen(false);
    backAction = undefined;
    await enterLibrary();
  }
}

function runStream(prepared: PreparedSession, settings: StreamSettings): Promise<"exit" | "dropped"> {
  return new Promise<"exit" | "dropped">((resolve, reject) => {
    const video = $<HTMLVideoElement>("video");
    const hint = $("hint");
    const stats = $("stats");
    let detach: (() => void) | undefined;
    let statsTimer: ReturnType<typeof setInterval> | undefined;
    let lastBytes = 0;
    let lastAt = 0;
    let controls: MobileControls | undefined;
    let finished = false;
    let dropped = false;

    const stream = new StreamSession({
      session: { sessionId: prepared.sessionId, iceServers: prepared.iceServers },
      createPeerConnection: (cfg) => new RTCPeerConnection(cfg) as any,
      settings,
      signalingFactory: (ev) => new IpcSignaling(api, ev),
    });

    const finish = (err?: Error) => {
      if (finished) return;
      finished = true;
      detach?.();
      controls?.detach();
      toggleMenu(false);
      clearInterval(statsTimer);
      $("confirm").hidden = true;
      stats.hidden = true;
      video.srcObject = null;
      stream.close("done");
      err ? reject(err) : resolve(dropped ? "dropped" : "exit");
    };

    stream.on("track", (ev: any) => {
      try { if (ev.receiver) { ev.receiver.jitterBufferTarget = 0; ev.receiver.playoutDelayHint = 0; } } catch { /* opcional */ }
      const ms = (video.srcObject as MediaStream | null) ?? new MediaStream();
      if (!ms.getTracks().includes(ev.track)) ms.addTrack(ev.track);
      video.srcObject = ms;
      void video.play().catch(() => undefined);
    });
    stream.on("input-ready", () => {
      show("stream");
      api.setFullscreen(true);
      backAction = () => {
        if (controls?.keyboardOpen) { controls.setKeyboard(false); $("btn-kb").classList.remove("active"); return; }
        toggleMenu(false); confirm.hidden = !confirm.hidden;
      };
      hint.classList.remove("fade");
      setTimeout(() => hint.classList.add("fade"), controls?.prefs.hints === false ? 0 : 6000);
      video.focus();
    });
    stream.on("error", (e) => toast(`Erro no stream: ${e.message}`));
    stream.on("closed", (reason) => {
      if (reason !== "done") {
        const ended = reason === "bye" || reason === "peer-removed";
        dropped = !ended;
        toast(ended ? "A sessão foi encerrada pelo servidor." : "Conexão perdida. Sua sessão continua aberta: toque em Retomar.");
      }
      finish();
    });

    const confirm = $("confirm");
    const menu = $("menu");
    const toggleMenu = (on = menu.hidden) => { menu.hidden = !on; };
    $("btn-exit-yes").onclick = () => finish();
    $("btn-exit-no").onclick = () => { confirm.hidden = true; };
    $("btn-menu").onclick = () => toggleMenu();
    $("btn-kb").onclick = () => { toggleMenu(false); controls?.setKeyboard(!controls.keyboardOpen); $("btn-kb").classList.toggle("active", !!controls?.keyboardOpen); };
    $("btn-menu-exit").onclick = () => { toggleMenu(false); confirm.hidden = false; };
    const toggleStats = () => {
      stats.hidden = !stats.hidden;
      if (stats.hidden) { clearInterval(statsTimer); return; }
      lastBytes = 0; lastAt = 0;
      statsTimer = setInterval(async () => {
        const s = await stream.videoStats();
        if (!s) return;
        const now = performance.now();
        const kbps = lastAt ? Math.round(((s.bytes - lastBytes) * 8) / (now - lastAt)) : 0;
        lastBytes = s.bytes; lastAt = now;
        stats.textContent = `${s.width ?? "?"}x${s.height ?? "?"} @ ${Math.round(s.fps ?? 0)} fps\n${kbps} kbps · perdidos ${s.packetsLost}\njitter ${s.jitterMs?.toFixed(1) ?? "?"} ms`;
      }, 1000);
    };
    // Teclado/mouse físicos (Bluetooth/USB) + toque, gamepad virtual e controles físicos.
    detach = attachCapture(stream, video, { toggleStats, toggleFullscreen() { /* sempre imersivo no celular */ }, requestExit() { confirm.hidden = !confirm.hidden; } });
    controls = attachMobileControls({ stream, surface: $("touch-surface"), padRoot: $("vpad-root"), keyboardRoot: $("kb-root"), kv: safeKV(), haptic: (ms) => api.vibrate(ms), onGuide: () => toggleMenu() });
    const sync = () => {
      const p = controls!.prefs;
      $<HTMLInputElement>("opt-stretch").checked = p.stretch;
      $<HTMLInputElement>("opt-pad").checked = p.pad;
      $<HTMLInputElement>("opt-trackpad").checked = p.trackpad;
      $<HTMLInputElement>("opt-sens").value = String(p.sensitivity);
      $<HTMLInputElement>("opt-opacity").value = String(p.padOpacity);
    };
    sync();
    $<HTMLInputElement>("opt-stretch").onchange = (e) => controls!.setStretch((e.target as HTMLInputElement).checked);
    $<HTMLInputElement>("opt-pad").onchange = (e) => controls!.setPad((e.target as HTMLInputElement).checked);
    $<HTMLInputElement>("opt-trackpad").onchange = (e) => controls!.setTrackpad((e.target as HTMLInputElement).checked);
    $<HTMLInputElement>("opt-sens").oninput = (e) => controls!.setSensitivity(Number((e.target as HTMLInputElement).value));
    $<HTMLInputElement>("opt-opacity").oninput = (e) => controls!.setPadOpacity(Number((e.target as HTMLInputElement).value));
    $("opt-stats").onclick = () => { toggleStats(); toggleMenu(false); };

    stream.start().catch((e) => { finished || (detach?.(), finish(e as Error)); });
  });
}

// ---------- início ----------
(async () => {
  try {
    const { signedIn } = await api.auth.status();
    if (signedIn) await enterLibrary();
    else {
      show("login");
      // O Android pode ter recarregado o app enquanto você aprovava o código no navegador: continua de onde parou.
      if (await api.auth.hasPending()) void doLogin(true);
    }
  } catch (e) { show("login"); toast(cleanError(e)); }
})();
