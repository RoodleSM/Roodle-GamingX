import QRCode from "qrcode";
import { StreamSession } from "../engine/stream.js";
import type { AccountConnection, Game, MobileApi, PreparedSession } from "../core/api.js";
import type { StreamSettings } from "../engine/types.js";
import { attachCapture } from "./capture.js";
import { attachMobileControls, type MobileControls } from "./mobileControls.js";
import { safeKV } from "../mobile/api.js";
import { loadPrefs, savePrefs, DEFAULT_PREFS } from "./prefs.js";
import { applyMotion, attachJelly, attachJellyScroll, closeDialog, isShown, placeIndicator, replay, setShown, stagger } from "./motion.js";
import { DEFAULT_SETTINGS } from "../engine/types.js";
import { IpcSignaling } from "./ipcSignaling.js";
import { cleanError, progressText } from "./progress.js";

const api: MobileApi = window.gfn;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const views = ["login", "library", "launch", "stream"] as const;
const show = (name: (typeof views)[number]) => {
  views.forEach((v) => ($(`view-${v}`).hidden = v !== name));
  if (name === "login" || name === "library") replay($(`view-${name}`), "venter", 600);
};

// ---------- animações (Aparência: "Animações de navegação" e "Modo gelatina") ----------
(function initMotion() {
  const kv = safeKV();
  let p = loadPrefs(kv);
  let saved = false; try { saved = kv.getItem("gfn.ui") !== null; } catch { /* sem armazenamento */ }
  let reduced = false; try { reduced = matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { /* sem matchMedia */ }
  // Primeira abertura com "remover animações" ligado no Android: começa desligado (dá para ligar nas configurações).
  if (!saved && reduced) { p = { ...p, anim: false, jelly: false }; savePrefs(kv, p); }
  applyMotion(p);
  attachJelly();
})();

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(message: string) {
  const el = $("toast");
  el.textContent = message;
  el.hidden = false;
  el.classList.remove("toast-in"); void el.offsetWidth; el.classList.add("toast-in");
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
function artImage(box: HTMLElement, url: string, onFail?: () => void) {
  const img = document.createElement("img");
  img.alt = ""; img.referrerPolicy = "no-referrer"; img.decoding = "async";
  img.addEventListener("load", () => {
    if (img.naturalWidth / Math.max(1, img.naturalHeight) > 1.1) { box.classList.add("wide"); box.style.setProperty("--art", `url("${url.replace(/["\\]/g, "")}")`); }
  });
  img.addEventListener("error", () => { img.remove(); onFail?.(); });
  img.src = url;
  box.append(img);
}

const ICON_CLOUD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18.2a4.2 4.2 0 0 1-.6-8.3A6.2 6.2 0 0 1 18.2 9.6a4.3 4.3 0 0 1-.4 8.6z" fill="currentColor"/></svg>';
const ICON_LOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2.4" fill="currentColor"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>';

/** Cartão de jogo (capa + selo). Loja: Grátis/Pago. Biblioteca: loja da conta. */
function tile(g: Game): HTMLElement {
  const b = document.createElement("button");
  b.className = "game";
  b.type = "button";
  b.setAttribute("aria-label", g.title);
  const art = document.createElement("div");
  art.className = "art";
  if (g.imageUrl) artImage(art, g.imageUrl, () => b.classList.add("noart"));
  else b.classList.add("noart");
  const t = document.createElement("div"); t.className = "t"; t.textContent = g.title;
  const badge = document.createElement("span");
  const free = g.free === true, paid = g.free === false;
  badge.className = `badge${paid ? " paid" : ""}`;
  badge.innerHTML = paid ? ICON_LOCK : ICON_CLOUD;
  const lbl = document.createElement("span"); lbl.textContent = free ? "Grátis" : paid ? "Pago" : (g.store || "Nuvem");
  badge.append(lbl);
  b.append(art, t, badge);
  b.addEventListener("click", () => void play(g.id, g.title, g.imageUrl, g.altId));
  return b;
}

type LibMode = "catalog" | "mine";
let libMode: LibMode = "catalog";
let mineCache: Game[] | undefined;
let storeAll: Game[] | undefined;

// ---------- loja ----------
type Chip = "all" | "paid" | "free" | "cloud";
let chip: Chip = "all";
let cat: string | undefined;            // rótulo da categoria escolhida
let resultsMode: "featured" | "news" | "cats" | undefined;
let shown = 0;
let currentList: Game[] = [];
const PAGE_N = 90;

const CATS: { label: string; re: RegExp; icon: string }[] = [
  { label: "Ação", re: /action|shooter|fighting|beat|ação|acao/i, icon: '<path d="M7 7h10c2.4 0 3.6 1.6 4.2 4.6l.6 3.4c.3 2-.7 3.4-2.4 3.4-1 0-1.8-.5-2.5-1.5L16 15.5H8l-.9 1.4c-.7 1-1.5 1.5-2.5 1.5-1.7 0-2.7-1.4-2.4-3.4l.6-3.4C3.4 8.6 4.6 7 7 7z" fill="currentColor"/><path d="M8.5 10v3M7 11.5h3" stroke="#14101a" stroke-width="1.4" stroke-linecap="round"/><circle cx="15.5" cy="10.8" r="1" fill="#14101a"/><circle cx="17.5" cy="12.5" r="1" fill="#14101a"/>' },
  { label: "RPG", re: /rpg|role/i, icon: '<path d="M5 19L19 5M14 5h5v5M5 5l14 14M5 10V5h5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' },
  { label: "Corrida", re: /racing|driving|corrida/i, icon: '<path d="M4 15l1.600-5c.3-1 1.100-1.600 2.200-1.600h8.400c1.100 0 1.900.6 2.200 1.600L20 15v4h-3v-1.500H7V19H4z" fill="currentColor"/><circle cx="7.500" cy="14.500" r="1.200" fill="#14101a"/><circle cx="16.500" cy="14.500" r="1.200" fill="#14101a"/>' },
  { label: "Esporte", re: /sport|football|soccer|esporte/i, icon: '<path d="M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3M12 14v4M8 20h8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' },
  { label: "Multiplayer", re: /multiplayer|mmo|co-?op|battle royale|moba|online/i, icon: '<circle cx="9" cy="8" r="3.200" fill="currentColor"/><circle cx="17" cy="9" r="2.600" fill="currentColor" opacity=".8"/><path d="M3 20c.4-3.600 3-5.500 6-5.500s5.600 1.900 6 5.500zM15 14.800c3 0 5.400 1.700 5.800 5.200H17" fill="currentColor"/>' },
  { label: "Puzzle", re: /puzzle|quebra/i, icon: '<path d="M10 4a2 2 0 0 1 4 0v2h4v4h-2a2 2 0 0 0 0 4h2v4h-4v-2a2 2 0 0 0-4 0v2H6v-4h2a2 2 0 0 0 0-4H6V6h4z" fill="currentColor"/>' },
  { label: "Indie", re: /indie/i, icon: '<path d="M6 4h2v2h8V4h2v3h2v6h-2v3h-2v-2h-2v2h-4v-2H8v2H6v-3H4V7h2zM8 9v2h2V9zm6 0v2h2V9zM3 9h1v3H3zm17 0h1v3h-1z" fill="currentColor"/>' },
  { label: "Aventura", re: /adventure|aventura/i, icon: '<path d="M12 2.800l2.800 5.800 6.300.9-4.600 4.400 1.100 6.300-5.600-3-5.600 3 1.100-6.300L2.900 9.500l6.300-.9z" fill="currentColor"/>' },
];

const matchCat = (g: Game, c: { re: RegExp }) => (g.genres ?? []).some((x) => c.re.test(x));
function applyFilters(all: Game[]): Game[] {
  const q = $<HTMLInputElement>("search").value.trim().toLowerCase();
  const c = CATS.find((x) => x.label === cat);
  return all.filter((g) => {
    if (q && !`${g.title} ${g.store} ${(g.genres ?? []).join(" ")}`.toLowerCase().includes(q)) return false;
    if (chip === "paid" && g.free !== false) return false;
    if (chip === "free" && g.free !== true) return false;
    if (chip === "cloud" && g.optimized !== true) return false;
    if (c && !matchCat(g, c)) return false;
    return true;
  });
}

const FEATURED = ["marvel rivals", "forza horizon 5", "warzone", "minecraft", "grand theft auto v", "elden ring", "witcher 3", "genshin", "fortnite", "cyberpunk", "counter-strike 2", "apex legends", "baldur", "red dead", "rocket league", "path of exile"];
function featured(all: Game[]): Game[] {
  const out: Game[] = [];
  const used = new Set<string>();
  for (const k of FEATURED) {
    const g = all.find((x) => x.imageUrl && !used.has(x.id) && x.title.toLowerCase().includes(k));
    if (g) { out.push(g); used.add(g.id); }
  }
  if (out.length < 10) for (const g of all) { if (out.length >= 10) break; if (g.imageUrl && !used.has(g.id) && (g.free || g.optimized)) { out.push(g); used.add(g.id); } }
  return out.slice(0, 12);
}
const newest = (all: Game[]) => all.filter((g) => g.imageUrl && (g.order ?? 0) > 0).sort((a, b) => (b.order ?? 0) - (a.order ?? 0));

function showResults(list: Game[], title: string, back: boolean) {
  currentList = list; shown = 0;
  $("store-sections").hidden = true; $("results").hidden = false;
  $("cat-list").hidden = true; $("grid").hidden = false;
  $("results-title").textContent = title;
  $("results-back").hidden = !back;
  $("grid").replaceChildren();
  $("library-status").textContent = list.length ? "" : "Nenhum jogo encontrado.";
  moreResults();
}
function moreResults() {
  const next = currentList.slice(shown, shown + PAGE_N);
  const first = shown === 0;
  $("grid").append(...next.map(tile));
  if (first) stagger($("grid").children);
  shown += next.length;
  $("grid-more").hidden = shown >= currentList.length;
}
$("grid-more").addEventListener("click", moreResults);

function showCatList() {
  resultsMode = "cats";
  $("store-sections").hidden = true; $("results").hidden = false;
  $("grid").hidden = true; $("grid-more").hidden = true; $("cat-list").hidden = false;
  $("results-title").textContent = "Categorias"; $("results-back").hidden = false; $("library-status").textContent = "";
  const genres = new Map<string, number>();
  for (const g of storeAll ?? []) for (const x of g.genres ?? []) genres.set(x, (genres.get(x) ?? 0) + 1);
  const items = [...genres.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => {
    const b = document.createElement("button"); b.type = "button"; b.className = "cat";
    const l = document.createElement("span"); l.textContent = name; const c = document.createElement("small"); c.textContent = `${n}`;
    b.append(l, c);
    b.addEventListener("click", () => { resultsMode = undefined; $<HTMLInputElement>("search").value = name; renderStore(); });
    return b;
  });
  $("cat-list").replaceChildren(...items);
  stagger($("cat-list").children);
  if (!items.length) $("library-status").textContent = "O catálogo não trouxe dados de gênero.";
}

function renderSections(all: Game[]) {
  $("results").hidden = true; $("store-sections").hidden = false;
  $("row-featured").replaceChildren(...featured(all).map(tile));
  $("row-news").replaceChildren(...newest(all).slice(0, 12).map(tile));
  $("row-cats").replaceChildren(...CATS.map((c) => {
    const b = document.createElement("button"); b.type = "button"; b.className = "cat";
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${c.icon}</svg>`;
    const l = document.createElement("span"); l.textContent = c.label; b.append(l);
    b.addEventListener("click", () => { cat = c.label; renderStore(); });
    return b;
  }));
  stagger($("row-featured").children); stagger($("row-cats").children); stagger($("row-news").children);
}

async function renderStore() {
  const seq = ++searchSeq;
  $("chips").hidden = false;
  document.querySelectorAll<HTMLElement>(".chip").forEach((c) => c.classList.toggle("on", c.dataset.f === chip));
  try {
    $("library-status").textContent = "";
    storeAll ??= await api.catalog.list("");
    if (seq !== searchSeq) return;
    const filtered = !!$<HTMLInputElement>("search").value.trim() || chip !== "all" || !!cat;
    if (resultsMode === "cats" && !filtered) return showCatList();
    if (filtered) return showResults(applyFilters(storeAll), cat ? `Categoria: ${cat}` : "Resultados", true);
    if (resultsMode === "featured") return showResults(featured(storeAll), "Em destaque", true);
    if (resultsMode === "news") return showResults(newest(storeAll), "Novidades", true);
    renderSections(storeAll);
  } catch (e) {
    if (seq !== searchSeq) return;
    $("store-sections").hidden = true; $("results").hidden = false; $("grid").replaceChildren(); $("grid-more").hidden = true;
    $("library-status").textContent = `Não foi possível carregar o catálogo: ${cleanError(e)}`;
  }
}
async function renderMine() {
  const seq = ++searchSeq;
  $("chips").hidden = true; $("store-sections").hidden = true;
  $("results-back").hidden = true; $("results-title").textContent = "";
  $("library-status").textContent = "Carregando…";
  try {
    mineCache ??= await api.library.list();
    if (seq !== searchSeq) return;
    const q = $<HTMLInputElement>("search").value.trim().toLowerCase();
    const games = mineCache.filter((g) => !q || `${g.title} ${g.store}`.toLowerCase().includes(q));
    showResults(games, "", false);
    if (!games.length) $("library-status").textContent = q ? "Nenhum jogo encontrado." : "Nenhum jogo na sua biblioteca ainda. Vincule suas lojas em Configurações → Sobre → Contas de jogos e sincronize.";
  } catch (e) {
    if (seq === searchSeq) { $("results").hidden = false; $("library-status").textContent = `Não foi possível carregar a biblioteca: ${cleanError(e)}`; }
  }
}
function loadLibrary(_query?: string) { return libMode === "mine" ? renderMine() : renderStore(); }

type Page = "home" | "lib" | "store";
let page: Page = "home";
const NAV: Record<Page, string> = { home: "nav-home", lib: "nav-lib", store: "nav-store" };
const ORDER: Record<Page, number> = { home: 0, lib: 1, store: 2 };
const pill = document.querySelector<HTMLElement>(".pill")!;
function syncNav(animate: boolean, forward: boolean) { placeIndicator($("nav-ind"), pill, $(NAV[page]), "x", animate, forward); }
window.addEventListener("resize", () => syncNav(false, true));
function setPage(p: Page) {
  const prev = page;
  const changed = p !== prev;
  page = p;
  for (const k of Object.keys(NAV) as Page[]) {
    $(NAV[k]).classList.toggle("on", k === p);
    $(NAV[k]).setAttribute("aria-selected", String(k === p));
  }
  $("page-home").hidden = p !== "home";
  $("page-grid").hidden = p === "home";
  const forward = ORDER[p] > ORDER[prev];
  syncNav(changed, forward);
  if (changed) { const pg = p === "home" ? $("page-home") : $("page-grid"); pg.classList.remove("enter-fwd", "enter-back"); replay(pg, forward ? "enter-fwd" : "enter-back"); }
  if (p === "home") { void renderHome(); return; }
  libMode = p === "lib" ? "mine" : "catalog";
  if (changed) { $<HTMLInputElement>("search").value = ""; chip = "all"; cat = undefined; resultsMode = undefined; }
  $("grid-title").textContent = p === "lib" ? "Minha biblioteca" : "Loja";
  $("store-scroll").scrollTop = 0;
  void loadLibrary();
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
  if (g.imageUrl) artImage(b, g.imageUrl, () => b.classList.add("noart")); else b.classList.add("noart");
  const nm = document.createElement("div"); nm.className = "nm"; nm.textContent = g.title;
  const go = document.createElement("div"); go.className = "go";
  go.innerHTML = `<div class="pl">${PLAY_ICON}<span></span></div><div class="trk"></div>`;
  (go.querySelector("span") as HTMLElement).textContent = label;
  b.append(nm, go);
  b.addEventListener("click", () => void play(g.id, g.title, g.imageUrl, g.altId));
  return b;
}
const HOME_MAX = 5;
let homeSeq = 0;
function homeHint(text: string, action?: [string, () => void]): HTMLElement {
  const d = document.createElement("div"); d.className = "recent-hint";
  const p = document.createElement("p"); p.textContent = text; d.append(p);
  if (action) { const b = document.createElement("button"); b.type = "button"; b.className = "mini"; b.textContent = action[0]; b.addEventListener("click", action[1]); d.append(b); }
  return d;
}
/** "Continue jogando": só jogos da sua biblioteca, no máximo 5 — os que você jogou aqui primeiro, depois os mais recentes da conta. */
function homeItems(library: Game[]): { items: Game[]; played: number } {
  const order = new Map(loadRecents().map((g, i) => [g.id, i] as const));
  const played = library.filter((g) => order.has(g.id)).sort((x, y) => order.get(x.id)! - order.get(y.id)!);
  const rest = library.filter((g) => !order.has(g.id));
  const items = [...played, ...rest].slice(0, HOME_MAX);
  return { items, played: Math.min(played.length, items.length) };
}
async function renderHome() {
  const seq = ++homeSeq;
  const box = $("recent");
  const draw = (library: Game[]) => {
    if (seq !== homeSeq) return;
    const { items, played } = homeItems(library);
    if (!items.length) {
      box.replaceChildren(homeHint("Sua biblioteca está vazia. Vincule suas lojas (Steam, Epic, Ubisoft…) e sincronize para os seus jogos aparecerem aqui.", ["Vincular contas", () => $("btn-accounts").click()]));
      return;
    }
    box.replaceChildren(...items.map((g, i) => pcard(g, i === 0, i < played ? "Continuar" : "Jogar")));
    stagger(box.children);
  };
  const cached = !!mineCache;
  if (mineCache) draw(mineCache); else box.replaceChildren(homeHint("Carregando a sua biblioteca…"));
  try { mineCache ??= await api.library.list(); if (!cached) draw(mineCache); }
  catch (e) { if (seq === homeSeq && !mineCache) box.replaceChildren(homeHint(`Não foi possível carregar a sua biblioteca: ${cleanError(e)}`, ["Tentar de novo", () => void renderHome()])); }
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
$<HTMLInputElement>("search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { resultsMode = undefined; if (!$<HTMLInputElement>("search").value.trim()) cat = undefined; void loadLibrary(); }, 250);
});
document.querySelectorAll<HTMLElement>(".chip").forEach((c) => c.addEventListener("click", () => { chip = c.dataset.f as Chip; resultsMode = undefined; void renderStore(); }));
$("results-back").addEventListener("click", () => { $<HTMLInputElement>("search").value = ""; chip = "all"; cat = undefined; resultsMode = undefined; void renderStore(); });
document.querySelectorAll<HTMLElement>(".more2").forEach((m) => m.addEventListener("click", () => {
  const k = m.dataset.more as "featured" | "news" | "cats";
  resultsMode = k;
  void renderStore();
}));
const playById = () => {
  const id = $<HTMLInputElement>("manual-id").value.trim();
  if (/^\d{1,12}$/.test(id)) { $<HTMLDialogElement>("settings").close(); void play(id, undefined); } else toast("Informe um ID numérico.");
};
$("manual-go").addEventListener("click", playById);
$<HTMLInputElement>("manual-id").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); playById(); } });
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
$("resume-go").addEventListener("click", () => { if (remoteApp) void play(remoteApp, loadRecents().find((g) => g.id === remoteApp)?.title); });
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
const tabsBox = dlg.querySelector<HTMLElement>(".sd-tabs")!;
const panesBox = dlg.querySelector<HTMLElement>(".sd-panes")!;
const tabInd = document.createElement("i"); tabInd.className = "tab-ind"; tabInd.setAttribute("aria-hidden", "true"); tabsBox.prepend(tabInd);
let tabIdx = 0;
function placeTab(animate: boolean, forward = true) {
  const t = tabsBox.querySelector<HTMLElement>(".stab.on");
  if (dlg.open && t) placeIndicator(tabInd, tabsBox, t, "y", animate, forward);
}
function showTab(k: string) {
  const tabs = [...dlg.querySelectorAll<HTMLElement>(".stab")];
  tabs.forEach((t) => { const on = t.dataset.tab === k; t.classList.toggle("on", on); t.setAttribute("aria-selected", String(on)); });
  dlg.querySelectorAll<HTMLElement>(".spane").forEach((p) => (p.hidden = p.dataset.pane !== k));
  const idx = Math.max(0, tabs.findIndex((t) => t.dataset.tab === k));
  const forward = idx >= tabIdx, changed = idx !== tabIdx;
  tabIdx = idx;
  panesBox.scrollTop = 0;
  placeTab(changed, forward);
}
attachJellyScroll(panesBox, () => [...dlg.querySelectorAll<HTMLElement>(".spane:not([hidden]) > *")]);
dlg.querySelectorAll<HTMLElement>(".stab").forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab!)));
function fillUi(p: ReturnType<typeof loadPrefs>) {
  uiVal("set-stretch").checked = p.stretch; uiVal("set-hints").checked = p.hints;
  uiVal("set-pad").checked = p.pad; uiVal("set-trackpad").checked = p.trackpad;
  uiVal("set-sens").value = String(p.sensitivity); uiVal("set-opacity").value = String(p.padOpacity);
  uiVal("set-anim").checked = p.anim; uiVal("set-jelly").checked = p.jelly;
}
// Prévia ao vivo: o efeito aparece na hora; "Cancelar" volta ao que estava salvo.
const previewMotion = () => applyMotion({ anim: uiVal("set-anim").checked, jelly: uiVal("set-jelly").checked });
uiVal("set-anim").addEventListener("change", previewMotion);
uiVal("set-jelly").addEventListener("change", previewMotion);
dlg.addEventListener("close", () => applyMotion(loadPrefs(safeKV())));
dlg.addEventListener("cancel", (e) => { e.preventDefault(); closeDialog(dlg, "cancel"); });
dlg.querySelector<HTMLButtonElement>('button[value="cancel"]')!.addEventListener("click", (e) => { e.preventDefault(); closeDialog(dlg, "cancel"); });
function fillStream(s: StreamSettings) {
  for (const k of ["resolution", "fps", "codec", "keyboardLayout"]) { const el = form.elements.namedItem(k) as HTMLSelectElement | null; if (el) el.value = String((s as any)[k]); }
  fillBitrate(Number(s.maxBitrateKbps) || 50000);
}
$("btn-settings").addEventListener("click", async () => {
  fillStream(await api.settings.get());
  fillUi(loadPrefs(safeKV()));
  showTab("stream");
  dlg.showModal();
  placeTab(false);
});
$("set-reset").addEventListener("click", () => { fillStream(DEFAULT_SETTINGS); fillUi(DEFAULT_PREFS); previewMotion(); toast("Padrões restaurados. Toque em Salvar para aplicar."); });
form.addEventListener("submit", async (e) => {
  const action = (e.submitter as HTMLButtonElement | null)?.value;
  if (action !== "ok") return;
  e.preventDefault();                       // salva primeiro e fecha com animação
  const d = new FormData(form);
  const partial: Partial<StreamSettings> = {
    resolution: String(d.get("resolution")), fps: Number(d.get("fps")), maxBitrateKbps: Number(d.get("maxBitrateKbps")),
    codec: d.get("codec") as StreamSettings["codec"], keyboardLayout: String(d.get("keyboardLayout")),
  };
  try { await api.settings.set(partial); } catch (err) { toast(cleanError(err)); return; }
  savePrefs(safeKV(), {
    ...loadPrefs(safeKV()),
    stretch: uiVal("set-stretch").checked, hints: uiVal("set-hints").checked,
    pad: uiVal("set-pad").checked, trackpad: uiVal("set-trackpad").checked,
    sensitivity: Math.min(4, Math.max(0.5, Number(uiVal("set-sens").value) || DEFAULT_PREFS.sensitivity)),
    padOpacity: Math.min(1, Math.max(0.2, Number(uiVal("set-opacity").value) || DEFAULT_PREFS.padOpacity)),
    anim: uiVal("set-anim").checked, jelly: uiVal("set-jelly").checked,
  });
  previewMotion();
  closeDialog(dlg, "ok");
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
$("acc-close").addEventListener("click", () => { void api.accounts.cancelLink(); closeDialog(accDlg); if (libMode === "mine") void loadLibrary($<HTMLInputElement>("search").value); });

// ---------- jogar ----------
let playing = false;
let backAction: (() => void) | undefined;   // definido durante launch/stream
api.onBack(() => {
  if (accDlg.hasAttribute("open")) { $("acc-close").click(); return; }
  if ($("settings").hasAttribute("open")) { closeDialog(dlg, "cancel"); return; }
  if (backAction) backAction(); else if (page !== "home") setPage("home"); else api.exitApp();
});
$("btn-cancel-launch").addEventListener("click", () => void api.session.cancel());
const offProgress = api.session.onProgress((p) => {
  const t = progressText(p);
  $("launch-title").textContent = t.title;
  $("launch-detail").textContent = t.detail;
});
void offProgress;

/** Jogo que a conta não possui: a GFN recusa (ENTITLEMENT). Como no OpenNOW, abre o cliente da Steam na nuvem para instalar/jogar por lá. */
async function viaStoreClient(err: unknown, title?: string): Promise<PreparedSession> {
  if (!/ENTITLEMENT|HTTP 403/i.test(cleanError(err))) throw err;
  let c: { id: string; title: string };
  try { c = await api.library.storeClient(); } catch (e) { throw new Error(`[Etapa 2: achar a Steam] ${cleanError(e)}`); }
  toast(`${title ?? "Este jogo"} não está na sua biblioteca. Abrindo a Steam na nuvem (ID ${c.id})…`);
  try { return await api.session.prepare(c.id, c.title); } catch (e) { throw new Error(`[Etapa 3: sessão da Steam, ID ${c.id}] ${cleanError(e)}`); }
}

/** Tela de carregamento: capa do jogo em destaque, fundo desfocado com a mesma arte e barra animada. */
function prepareLaunchScreen(appId: string, title: string | undefined, imageUrl: string | undefined) {
  const known = loadRecents().find((g) => g.id === appId);
  const name = title ?? known?.title ?? "Seu jogo";
  const art = imageUrl ?? known?.imageUrl;
  $("lc-game").textContent = name;
  $("lc-initial").textContent = art ? "" : name.trim().charAt(0).toUpperCase();
  for (const id of ["lc-img", "lc-bg"]) {
    const img = $<HTMLImageElement>(id);
    img.onerror = () => { img.removeAttribute("src"); $("lc-initial").textContent = name.trim().charAt(0).toUpperCase(); };
    if (art) img.src = art; else img.removeAttribute("src");
  }
}

async function play(appId: string, title: string | undefined, imageUrl?: string, altId?: string) {
  if (playing) return;
  playing = true;
  rememberRecent(appId, title, imageUrl);
  show("launch");
  backAction = () => void api.session.cancel();
  $("launch-title").textContent = "Conectando…";
  $("launch-detail").textContent = "";
  prepareLaunchScreen(appId, title, imageUrl);
  let keep = false;
  try {
    let prepared: PreparedSession;
    try { prepared = await api.session.prepare(appId, title); } catch (e) {
      // ID de catálogo recusado (ENTITLEMENT): tenta o ID alternativo (Steam) antes de desistir.
      if (altId && /ENTITLEMENT|HTTP 403/i.test(cleanError(e))) {
        try { prepared = await api.session.prepare(altId, title); } catch (e2) { prepared = await viaStoreClient(e2, title); }
      } else prepared = await viaStoreClient(e, title);
    }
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
    const toggleMenu = (on = !isShown(menu)) => setShown(menu, on);
    attachJellyScroll(menu, () => [...menu.children] as HTMLElement[]);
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
      $<HTMLInputElement>("opt-jelly").checked = p.jelly;
    };
    sync();
    $<HTMLInputElement>("opt-stretch").onchange = (e) => controls!.setStretch((e.target as HTMLInputElement).checked);
    $<HTMLInputElement>("opt-pad").onchange = (e) => controls!.setPad((e.target as HTMLInputElement).checked);
    $<HTMLInputElement>("opt-trackpad").onchange = (e) => controls!.setTrackpad((e.target as HTMLInputElement).checked);
    $<HTMLInputElement>("opt-sens").oninput = (e) => controls!.setSensitivity(Number((e.target as HTMLInputElement).value));
    $<HTMLInputElement>("opt-opacity").oninput = (e) => controls!.setPadOpacity(Number((e.target as HTMLInputElement).value));
    $<HTMLInputElement>("opt-jelly").onchange = (e) => { controls!.setJelly((e.target as HTMLInputElement).checked); applyMotion(controls!.prefs); };
    $("opt-stats").onclick = () => { toggleStats(); toggleMenu(false); };

    stream.start().catch((e) => { finished || (detach?.(), finish(e as Error)); });
  });
}

// ---------- início ----------
const bootAt = performance.now();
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
  // Abertura: some com um fade depois de um instante mínimo, para não piscar.
  const boot = document.getElementById("boot");
  setTimeout(() => { boot?.classList.add("out"); setTimeout(() => boot?.remove(), 600); }, Math.max(0, 2200 - (performance.now() - bootAt)));
})();
