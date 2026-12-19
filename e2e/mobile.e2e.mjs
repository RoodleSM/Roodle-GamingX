// E2E no Chromium real, em viewport de celular com toque. Roda o código REAL do app (engine, controller,
// rede nativa, signaling, WebRTC, controles) contra um "nativo" falso que simula NVIDIA + servidor de stream.
// Uso: npm run build && node e2e/mobile.e2e.mjs   (precisa de `playwright` global e Chromium)
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cpSync, readFileSync, mkdirSync, rmSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { build } = require("esbuild");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "e2e-www");
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
await build({
  entryPoints: [path.join(root, "e2e/boot-e2e.ts")], outfile: path.join(out, "renderer.js"), bundle: true, format: "iife", platform: "browser", target: "chrome100",
  alias: { "node:events": require.resolve("events/"), events: require.resolve("events/") },
  inject: [path.join(root, "scripts/buffer-shim.mjs")], define: { global: "globalThis" }, logLevel: "error",
});
for (const f of ["index.html", "styles.css", "controller.webp", "skypro.webp", "skypro-art.webp"]) cpSync(path.join(root, "src/renderer", f), path.join(out, f));
const url = "file://" + path.join(out, "index.html");

const fakeNative = () => {
  const log = (window.__log = []);
  const raw = () => { try { return JSON.parse(sessionStorage.getItem("__vault") || "[]"); } catch { return []; } };
  const vault = (window.__vault = { get: (k) => new Map(raw()).get(k), set: (k, v) => { const m = new Map(raw()); m.set(k, v); sessionStorage.setItem("__vault", JSON.stringify([...m])); }, delete: (k) => { const m = new Map(raw()); m.delete(k); sessionStorage.setItem("__vault", JSON.stringify([...m])); }, entries: () => raw().filter(([k]) => k === "tokens") });
  const listeners = { wsMessage: [], wsClose: [], linkCallback: [] };
  const acct = (window.__acct = { epic: false, steamDate: "2026-12-01", syncs: 0, unlinked: 0 });
  const server = (window.__server = { pc: null, received: [], wsId: null, open: null });
  let tokenPolls = 0, sessionPolls = 0;
  const games = [{ id: 620, title: "Portal 2", status: "AVAILABLE", store: "Steam", steamUrl: "https://store.steampowered.com/app/620/", genres: ["Puzzle", "Adventure"], isFullyOptimized: true }, { id: 730, title: "Counter-Strike 2", status: "AVAILABLE", store: "Steam", steamUrl: "https://store.steampowered.com/app/730/", genres: ["Action", "Free to Play", "Multiplayer"] }];
  const json = (status, body) => ({ status, headers: {}, body: JSON.stringify(body) });
  const wsPush = (obj) => listeners.wsMessage.forEach((cb) => cb({ id: server.wsId, text: JSON.stringify(obj) }));

  async function startServer() {
    const pc = (server.pc = new RTCPeerConnection({ iceServers: [] }));
    const canvas = document.createElement("canvas"); canvas.width = 320; canvas.height = 180;
    const ctx = canvas.getContext("2d"); let n = 0;
    setInterval(() => { ctx.fillStyle = `hsl(${(n += 5) % 360},80%,50%)`; ctx.fillRect(0, 0, 320, 180); }, 33);
    const ms = canvas.captureStream(30);
    ms.getTracks().forEach((t) => pc.addTrack(t, ms));
    pc.createDataChannel("probe");
    pc.onicecandidate = (e) => e.candidate && wsPush({ peer_msg: { from: 1, to: 0, msg: JSON.stringify({ candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid, sdpMLineIndex: e.candidate.sdpMLineIndex }) } });
    pc.ondatachannel = (e) => {
      log.push("server datachannel " + e.channel.label);
      e.channel.binaryType = "arraybuffer";
      if (e.channel.label === "input_channel_v1") {
        e.channel.onmessage = (m) => server.received.push(Array.from(new Uint8Array(m.data)));
        const send = () => e.channel.readyState === "open" && e.channel.send(new Uint8Array([0x0e, 2, 3, 0]));
        e.channel.onopen = send; send();
      }
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    wsPush({ ackid: 1, peer_msg: { from: 1, to: 0, msg: JSON.stringify({ type: "offer", sdp: offer.sdp + "a=ri.partialReliableThresholdMs:30\r\n" }) } });
  }

  window.__native = {
    async http(req) {
      const u = new URL(req.url);
      log.push(`http ${req.method} ${u.host}${u.pathname}`);
      window.__lastHeaders = window.__lastHeaders || {}; window.__lastHeaders[u.pathname] = req.headers;
      if (u.host === "login.nvidia.com" && u.pathname === "/device/authorize")
        return json(200, { device_code: "DC", user_code: "ABCD-1234", verification_uri: "https://login.nvidia.com/device", verification_uri_complete: "https://login.nvidia.com/device?user_code=ABCD-1234", expires_in: 600, interval: 1 });
      if (u.host === "login.nvidia.com" && u.pathname === "/token")
        return ++tokenPolls < 2 ? json(400, { error: "authorization_pending" }) : json(200, { access_token: "ACC-SECRET", id_token: "ID-SECRET", refresh_token: "REF-SECRET", expires_in: 86400 });
      if (u.host === "static.nvidiagrid.net") return json(200, games);
      if (u.pathname === "/v2/serverInfo") return json(200, { requestStatus: { statusCode: 1, serverId: "NP-AMS-08" } });
      if (u.host === "games.geforce.com" && u.pathname === "/graphql") {
        const q = JSON.parse(req.body).query;
        if (q.includes("appStoreDefinitions")) return json(200, { data: { appStoreDefinitions: [
          { store: "STEAM", label: "Steam", sortOrder: 108, features: [{ __typename: "AccountGamesSyncing", supported: true }] },
          { store: "EPIC", label: "Epic Games", sortOrder: 104, features: [{ __typename: "AccountLinkingSso", supported: true }] }] } });
        if (q.includes("userAccount")) return json(200, { data: { userAccount: { subscriptions: [], storesData: [
          { store: "STEAM", accountLinkingData: { userDisplayName: "viena", expiresIn: "-1", accountSyncingData: { totalNumberOfSyncedGfnGames: 2, syncState: "SYNC_SUCCESS", syncDate: acct.steamDate } } },
          ...(acct.epic ? [{ store: "EPIC", accountLinkingData: { userDisplayName: "epicuser", expiresIn: "-1" } }] : [])] } } });
        if (localStorage.getItem("__emptyLib")) return json(200, { data: { apps: { items: [], pageInfo: { hasNextPage: false } } } });
        return json(200, { data: { apps: { items: [{ title: "Hades", variants: [{ id: "900", appStore: "STEAM", gfn: { library: { status: "MANUAL", selected: true } } }, { id: "901", appStore: "EPIC", gfn: { library: { status: "MANUAL" } } }] },
          ...["Celeste", "Hollow Knight", "Dead Cells", "Stardew Valley", "Control", "Cyberpunk 2077"].map((title, i) => ({ title, variants: [{ id: String(910 + i), appStore: "STEAM", gfn: { library: { status: "MANUAL" } } }] }))], pageInfo: { hasNextPage: false } } } });
      }
      if (u.host === "als.geforcenow.com") {
        if (u.pathname.endsWith("/login_url")) return json(200, { login_url: "https://epic.example/login" });
        if (req.method === "POST" && u.pathname.endsWith("/sync/STEAM")) { acct.syncs++; acct.steamDate = "2026-12-17"; return { status: 202, headers: {}, body: "" }; }
        if (req.method === "DELETE") { acct.unlinked++; acct.epic = false; return { status: 204, headers: {}, body: "" }; }
      }
      if (u.pathname === "/v2/session" && req.method === "POST") return json(200, { requestStatus: { statusCode: 1 }, session: { sessionId: "sess-1", status: 1, seatSetupInfo: { queuePosition: 3, seatSetupStep: 1 } } });
      if (u.pathname === "/v2/session/sess-1" && req.method === "GET") {
        const ready = ++sessionPolls >= 2;
        return json(200, { requestStatus: { statusCode: 1 }, session: ready
          ? { sessionId: "sess-1", status: 2, connectionInfo: [{ usage: 14, ip: "5.6.7.8", resourcePath: "/nvst/" }], iceServerConfiguration: { iceServers: [] } }
          : { sessionId: "sess-1", status: 1, seatSetupInfo: { queuePosition: 3, seatSetupStep: 1 } } });
      }
      if (u.pathname === "/v2/session/sess-1" && req.method === "DELETE") return json(200, { requestStatus: { statusCode: 1 } });
      return json(404, {});
    },
    async wsOpen(o) {
      log.push("wsOpen " + JSON.stringify({ url: o.url, protocols: o.protocols, origin: o.headers.Origin }));
      server.wsId = o.id; server.open = o;
    },
    async wsSend({ id, text }) {
      const m = JSON.parse(text);
      if (m.peer_info) setTimeout(startServer, 30);
      if (m.peer_msg) {
        const p = JSON.parse(m.peer_msg.msg);
        if (p.type === "answer") { window.__nvst = p.nvstSdp; log.push("answer"); await server.pc.setRemoteDescription({ type: "answer", sdp: p.sdp }); }
        else if (p.candidate) { try { await server.pc.addIceCandidate({ candidate: p.candidate, sdpMid: p.sdpMid, sdpMLineIndex: p.sdpMLineIndex }); } catch (e) { log.push("cand err " + e.message); } }
      }
    },
    async wsClose() { log.push("wsClose"); },
    async secureGet({ key }) { return { value: vault.get(key) ?? null }; },
    async secureSet({ key, value }) { vault.set(key, value); log.push("secureSet"); },
    async secureRemove({ key }) { vault.delete(key); },
    async linkListen({ ports }) { log.push("linkListen"); return { port: ports[0] }; },
    async linkStop() { log.push("linkStop"); },
    async openLoginPage({ url }) { log.push("loginPage " + url); setTimeout(() => { acct.epic = true; }, 50); },
    async openExternal({ url }) { log.push("open " + url); },
    async setImmersive({ on }) { log.push("immersive " + on); },
    async vibrate() { log.push("vibrate"); },
    async addListener(ev, cb) { listeners[ev]?.push(cb); return { remove: async () => { listeners[ev] = listeners[ev].filter((x) => x !== cb); } }; },
  };
};

const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "ok" : "FAIL"} - ${name}${extra ? " (" + extra + ")" : ""}`); };
const browser = await chromium.launch({ args: ["--disable-features=WebRtcHideLocalIpsWithMdns", "--autoplay-policy=no-user-gesture-required", "--use-gl=swiftshader"] });
const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, bypassCSP: true, deviceScaleFactor: 2 });
// capas de jogos: imagem local no lugar do CDN (o teste não usa a rede)
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAADCAYAAAC+TcpiAAAAD0lEQVR4nGP4z8Dwn4EBAAYAAf8hgl4AAAAASUVORK5CYII=", "base64");
await ctx.route(/steamstatic\.com/, (r) => r.fulfill({ status: 200, contentType: "image/webp", body: process.env.SHOTS ? readFileSync(path.join(root, "src/renderer/controller.webp")) : PIXEL }));
const page = await ctx.newPage();
const shot = (n) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${n}` }) : undefined);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
await page.addInitScript(fakeNative);
await page.addInitScript(() => { window.__anim = []; document.addEventListener("animationstart", (e) => window.__anim.push(e.animationName), true); });
await page.goto(url);
const cdp = await ctx.newCDPSession(page);
if (process.env.E2E_CPU) await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.E2E_CPU) });
const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
const center = async (sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, sel);
const received = () => page.evaluate(() => window.__server.received.filter((p) => p.length > 4));
const clear = () => page.evaluate(() => (window.__server.received.length = 0));
// Esperas por evento, não por tempo: o servidor do GitHub é bem mais lento que o meu computador, e medir
// posição no meio de uma animação (ou procurar uma animação que já acabou) reprova à toa.
const animNames = () => page.evaluate(() => window.__anim.slice());
const resetAnims = () => page.evaluate(() => (window.__anim.length = 0));
const animStarted = (name, ms = 4000) => page.waitForFunction((n) => window.__anim.includes(n), name, { timeout: ms }).then(() => true, () => false);
// Espera todas as animações/transições FINITAS acabarem (as infinitas, como o brilho da barra de carregamento, não contam).
const settle = (ms = 6000) => page.evaluate(async (limit) => {
  const t0 = performance.now();
  const running = () => document.getAnimations().filter((a) => a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming().endTime));
  for (;;) {
    const now = running();
    if (!now.length) {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); // pega as que começam no próximo quadro
      if (!running().length) return true;
      continue;
    }
    if (performance.now() - t0 > limit) return false;
    await Promise.race([Promise.allSettled(now.map((a) => a.finished)), new Promise((r) => setTimeout(r, 1200))]);
  }
}, ms);

// ---- login real (device flow via HTTP nativo)
await page.waitForSelector("#view-login:not([hidden])");
await page.tap("#btn-login");
await page.waitForSelector("#challenge:not([hidden])", { timeout: 8000 }).catch(async (e) => { console.log("ERRORS", errors, await page.evaluate(() => window.__log), await page.textContent("#toast").catch(() => "")); throw e; });
check("login abre o navegador sozinho com o código preenchido", (await page.evaluate(() => window.__log)).includes("open https://login.nvidia.com/device?user_code=ABCD-1234"));
await shot("0-login.png");
check("login mostra o código", (await page.textContent("#user-code")) === "ABCD-1234");
// O Android pode recarregar o app enquanto o usuário aprova no navegador: o login tem que continuar.
const preLog = await page.evaluate(() => window.__log);
await page.reload();
await page.waitForSelector("#challenge:not([hidden])", { timeout: 8000 }).then(() => check("após recarregar o app, o login pendente é retomado (mesmo código)", true), () => check("após recarregar o app, o login pendente é retomado (mesmo código)", false));
check("o código continua o mesmo após a recarga", (await page.textContent("#user-code")) === "ABCD-1234");
await page.waitForSelector("#view-library:not([hidden])", { timeout: 10000 });
const lg = await page.evaluate(() => ({ log: window.__log, vault: [...window.__vault.entries()], h: window.__lastHeaders, ls: JSON.stringify({ ...localStorage }) }));
check("login: authorize + token pelo HTTP nativo, com Origin e UA do OpenNOW", preLog.some((l) => l.includes("/device/authorize")) && lg.h["/token"].Origin === "https://play.geforcenow.com" && /Steam Deck/.test(lg.h["/token"]["User-Agent"]));
check("tokens foram para o cofre nativo e NÃO para o localStorage", lg.vault.length === 1 && lg.vault[0][1].includes("ID-SECRET") && !lg.ls.includes("SECRET"));

// ---- início (Continue jogando / descobertas) e loja
await page.waitForSelector(".pcard", { timeout: 8000 });
check("início mostra as descobertas", (await page.locator(".tile").count()) === 3 && !!(await page.locator("#hero").count()));
const homeNames = () => page.$$eval("#recent .pcard", (els) => els.map((e) => e.getAttribute("aria-label").split(": ").slice(1).join(": ")));
const libNames = ["Hades", "Celeste", "Hollow Knight", "Dead Cells", "Stardew Valley", "Control", "Cyberpunk 2077"];
check("Continue jogando: no máximo 5 cartões, todos da biblioteca (7 jogos na conta)", (await homeNames()).length === 5 && (await homeNames()).every((n) => libNames.includes(n)), JSON.stringify(await homeNames()));
await settle(); // os cartões entram em sequência (~0,8 s): o alinhamento só vale depois que assentam
check("Continue jogando: cartões centralizados", await page.evaluate(() => { const box = document.getElementById("recent").getBoundingClientRect(), c = [...document.querySelectorAll("#recent .pcard")], l = c[0].getBoundingClientRect().left - box.left, r = box.right - c.at(-1).getBoundingClientRect().right; return Math.abs(l - r) < 12; }));
check("primeiro cartão tem destaque e botão Continuar/Jogar", /Jogar|Continuar/.test(await page.textContent(".pcard.first .go")));
await page.waitForSelector("#boot", { state: "detached", timeout: 8000 }).then(() => check("tela de abertura some sozinha depois do carregamento", true), () => check("tela de abertura some sozinha depois do carregamento", false));
await shot("1a-home.png");
await page.tap("#nav-store");
await page.waitForSelector("#row-news .game");
check("loja: seções Em destaque / Categorias / Novidades", (await page.locator("#row-news .game").count()) === 2 && (await page.locator("#row-cats .cat").count()) === 8 && (await page.locator("#row-featured .game").count()) >= 1);
check("loja: selos Grátis e Pago nos cartões", /Grátis/.test(await page.textContent("#row-news")) && /Pago/.test(await page.textContent("#row-news")));
await shot("1-store.png");
await page.tap('.chip[data-f="free"]');
await page.waitForFunction(() => document.querySelectorAll("#grid .game").length === 1);
check("filtro Grátis mostra só o jogo gratuito", (await page.textContent("#grid .game .t")) === "Counter-Strike 2");
await page.tap('.chip[data-f="paid"]');
await page.waitForFunction(() => document.querySelectorAll("#grid .game").length === 1 && document.querySelector("#grid .game .t").textContent === "Portal 2");
check("filtro Pagos mostra só o jogo pago", true);
await page.tap("#results-back");
await page.waitForSelector("#row-news .game");
await page.tap("#row-cats .cat:nth-child(5)");
await page.waitForFunction(() => document.querySelectorAll("#grid .game").length === 1 && document.querySelector("#grid .game .t").textContent === "Counter-Strike 2");
check("categoria Multiplayer filtra por gênero", true);
await page.tap("#results-back");
await page.waitForSelector("#row-news .game");
await page.fill("#search", "portal");
await page.waitForFunction(() => document.querySelectorAll("#grid .game").length === 1 && document.querySelector("#grid .game .t").textContent === "Portal 2", null, { timeout: 8000 }).catch(async () => console.log("DBG", await page.evaluate(() => ({ g: document.querySelectorAll("#grid .game").length, v: document.getElementById("search").value, r: document.getElementById("results").hidden, s: document.getElementById("store-sections").hidden }))));
check("busca filtra", (await page.textContent("#grid .game .t")) === "Portal 2");
await shot("1-library.png");

// ---- minha biblioteca + contas de jogos
await page.fill("#search", "");
await page.tap("#nav-lib");
await page.waitForFunction(() => document.querySelector("#grid .game .t")?.textContent === "Hades", null, { timeout: 8000 }).then(() => check("aba Minha biblioteca lista jogos sincronizados (Steam +1)", true), () => check("aba Minha biblioteca lista jogos sincronizados (Steam +1)", false));
check("loja mostra +1 (várias lojas)", /\+1/.test(await page.textContent("#grid .game")));
await shot("1b-mine.png");
await page.tap("#nav-store");
await page.waitForSelector("#row-news .game");
await page.tap("#btn-settings");
await page.waitForSelector("#settings[open]");
await shot("1d-settings.png");
await page.tap('.stab[data-tab="about"]');
check("configurações: aba Sobre mostra contas e sair", await page.isVisible("#btn-accounts") && await page.isVisible("#btn-logout"));
await page.tap("#btn-accounts");
await page.waitForFunction(() => document.querySelectorAll("#acc-list .acc").length === 2, null, { timeout: 8000 });
const accTxt = () => page.textContent("#acc-list");
check("contas: Steam conectada (viena) e Epic desconectada", /viena/.test(await accTxt()) && !!(await page.locator("#acc-list .acc", { hasText: "Epic" }).locator("button", { hasText: "Conectar" }).count()));
await shot("1c-accounts.png");
await page.locator("#acc-list .acc", { hasText: "Epic" }).locator("button", { hasText: "Conectar" }).tap();
await page.waitForFunction(() => /epicuser/.test(document.getElementById("acc-list").textContent), null, { timeout: 15000 }).then(() => check("conectar Epic: abre login da loja, espera confirmação e mostra a conta", true), () => check("conectar Epic: abre login da loja, espera confirmação e mostra a conta", false));
let al = await page.evaluate(() => window.__log);
check("login da loja aberto via navegador e listener local encerrado", al.includes("loginPage https://epic.example/login") && al.includes("linkListen") && al.includes("linkStop"));
await page.locator("#acc-list .acc", { hasText: "Steam" }).locator("button", { hasText: "Sincronizar" }).tap();
await page.waitForFunction(() => window.__acct.syncs === 1, null, { timeout: 8000 }).then(() => check("sincronizar Steam chama o ALS", true), () => check("sincronizar Steam chama o ALS", false));
await page.waitForFunction(() => !document.getElementById("acc-list").dataset.busy, null, { timeout: 15000 });
await page.locator("#acc-list .acc", { hasText: "Epic" }).locator("button", { hasText: "Desconectar" }).tap();
await page.waitForFunction(() => window.__acct.unlinked === 1, null, { timeout: 8000 }).then(() => check("desconectar Epic chama o ALS", true), () => check("desconectar Epic chama o ALS", false));
await page.waitForFunction(() => !document.getElementById("acc-list").dataset.busy, null, { timeout: 8000 });
await page.tap("#acc-close");
await page.waitForFunction(() => !document.getElementById("accounts").hasAttribute("open"));

// ---- animações de navegação e modo gelatina
const motion = () => page.evaluate(() => ({ anim: document.documentElement.dataset.anim, jelly: document.documentElement.dataset.jelly, ui: JSON.parse(localStorage.getItem("gfn.ui") || "{}") }));
const settingsClosed = () => page.waitForFunction(() => !document.getElementById("settings").hasAttribute("open"), null, { timeout: 5000 });
check("animações e gelatina vêm ligadas por padrão", (await motion()).anim === "on" && (await motion()).jelly === "on");
await page.tap("#nav-home");
await settle();
const geo = () => page.evaluate(() => { const r = (id) => document.getElementById(id).getBoundingClientRect(); const i = r("nav-ind"); const out = {}; for (const k of ["nav-home", "nav-lib", "nav-store"]) { const b = r(k); out[k] = Math.abs((i.left + i.width / 2) - (b.left + b.width / 2)); } return { out, w: i.width, ready: document.getElementById("nav-ind").classList.contains("ready") }; });
let g1 = await geo();
check("menu de navegação: o indicador fica sob a aba ativa (Início)", g1.ready && g1.out["nav-home"] < 3, JSON.stringify(g1.out));
await resetAnims();
await page.tap("#nav-store");
if (process.env.SHOTS) { await page.waitForTimeout(120); await shot("5-nav-mid.png"); }
await settle();
let g2 = await geo();
check("menu de navegação: o indicador desliza até a Loja", g2.out["nav-store"] < 3 && g2.out["nav-home"] > 20, JSON.stringify(g2.out));
check("a página entra animada no sentido da aba (Início → Loja: para a frente)", await animStarted("pgjf"), JSON.stringify(await animNames()));
await resetAnims();
await page.tap("#nav-home");
check("a página entra animada no sentido da aba (Loja → Início: para trás)", await animStarted("pgjb"), JSON.stringify(await animNames()));
await settle();
await resetAnims();
await page.tap("#btn-settings");
await page.waitForSelector("#settings[open]");
check("configurações abrem com a animação de gelatina", await animStarted("jellypop"), JSON.stringify(await animNames()));
if (process.env.SHOTS) { await page.waitForTimeout(150); await shot("5-settings-jelly-mid.png"); }
await settle();
await page.tap('.stab[data-tab="look"]');
if (process.env.SHOTS) { await page.waitForTimeout(150); await shot("5-settings-look-mid.png"); }
await settle();
const tabGeo = () => page.evaluate(() => { const i = document.querySelector(".tab-ind").getBoundingClientRect(), b = document.querySelector('.stab[data-tab="look"]').getBoundingClientRect(); return Math.abs((i.top + i.height / 2) - (b.top + b.height / 2)); });
check("abas das configurações: o indicador acompanha a aba ativa", (await tabGeo()) < 3, String(await tabGeo()));
check("Aparência traz 'Animações de navegação' e 'Modo gelatina' ligados", (await page.isChecked("#set-anim")) && (await page.isChecked("#set-jelly")));
await page.uncheck("#set-jelly");
await page.waitForFunction(() => document.documentElement.dataset.jelly === "off", null, { timeout: 3000 }).catch(() => {});
check("modo gelatina: prévia ao vivo ao desligar", (await motion()).jelly === "off");
await page.tap("#settings button[value=cancel]");
await settingsClosed();
await page.waitForFunction(() => document.documentElement.dataset.jelly === "on", null, { timeout: 3000 }).catch(() => {});
check("cancelar desfaz a prévia (volta ao que estava salvo)", (await motion()).jelly === "on" && (await motion()).ui.jelly !== false);
await page.tap("#btn-settings");
await page.waitForSelector("#settings[open]");
await settle();
await page.tap('.stab[data-tab="stream"]');
await settle();
const sc = await page.evaluate(() => { const p = document.querySelector(".sd-panes"); return { max: p.scrollHeight - p.clientHeight }; });
if (sc.max > 20) {
  await page.evaluate(() => { document.querySelector(".sd-panes").scrollTop = 70; });
  const kicked = () => [...document.querySelectorAll(".spane:not([hidden]) > .srow")].some((r) => /translateY\(-?[1-9]/.test(r.style.transform) || /translateY\(-?0\.[2-9]/.test(r.style.transform));
  await page.waitForFunction(kicked, null, { polling: "raf", timeout: 3000 }).then(() => check("gelatina na rolagem: os itens ficam para trás e balançam", true), () => check("gelatina na rolagem: os itens ficam para trás e balançam", false));
  await page.waitForFunction(() => [...document.querySelectorAll(".spane > .srow")].every((r) => r.style.transform === ""), null, { timeout: 5000 }).then(() => check("gelatina na rolagem: tudo assenta de volta", true), () => check("gelatina na rolagem: tudo assenta de volta", false));
} else check("gelatina na rolagem (painel sem rolagem neste tamanho: ignorado)", true);
await page.tap('.stab[data-tab="look"]');
await settle();
await page.uncheck("#set-jelly");
await page.tap("#settings button[value=ok]");
await settingsClosed();
check("salvar com gelatina desligada persiste e aplica", (await motion()).jelly === "off" && (await motion()).ui.jelly === false);
await resetAnims();
await page.tap("#btn-settings");
await page.waitForSelector("#settings[open]");
const simple = await animStarted("sdpop");
check("sem gelatina: configurações abrem com a animação simples (sdpop)", simple && !(await animNames()).includes("jellypop"), JSON.stringify(await animNames()));
await settle();
await page.tap('.stab[data-tab="look"]');
await settle();
check("a chave do modo gelatina reflete o que foi salvo (desligado)", !(await page.isChecked("#set-jelly")));
await page.check("#set-jelly");
await page.tap("#settings button[value=ok]");
await settingsClosed();
check("gelatina religada e salva", (await motion()).jelly === "on" && (await motion()).ui.jelly === true);
await settle();
await page.tap("#nav-store");
await page.waitForSelector("#row-news .game");
await settle();

// ---- jogar
await page.tap(".game");
await page.waitForSelector("#view-launch:not([hidden])");
await page.waitForTimeout(1000);
await shot("3-launch.png");
await page.waitForFunction(() => /fila/i.test(document.getElementById("launch-title").textContent), null, { timeout: 8000 }).then(() => check("progresso de fila", true), () => check("progresso de fila", false, "sem fila"));
await page.waitForSelector("#view-stream:not([hidden])", { timeout: 25000 }).then(() => check("stream abriu (input pronto)", true), () => check("stream abriu (input pronto)", false, JSON.stringify(errors.slice(0, 3))));
await page.waitForFunction(() => { const v = document.getElementById("video"); return v.videoWidth > 0 && v.readyState >= 2; }, null, { timeout: 15000 }).then(() => check("vídeo recebido e decodificado", true), () => check("vídeo recebido e decodificado", false));
const info = await page.evaluate(() => ({ log: window.__log, nvst: window.__nvst, open: window.__server.open }));
check("WebSocket nativo: Origin, subprotocolo e URL sign_in corretos", info.open.headers.Origin === "https://play.geforcenow.com" && info.open.protocols[0] === "x-nv-sessionid.sess-1" && /^wss:\/\/5\.6\.7\.8\/nvst\/sign_in\?peer_id=peer-[0-9a-f]{24}&version=3\.0&peer_role=1&pairing_id=sess-1$/.test(info.open.url), info.open.url);
check("resposta com nvstSdp e 3 canais de input", /a=general\.iceUserNameFragment:\S+/.test(info.nvst) && ["input_channel_v1", "input_channel_partially_reliable", "stats_channel"].every((c) => info.log.some((l) => l.includes(c))));
check("tela cheia imersiva ligada", info.log.includes("immersive true"));
await page.waitForTimeout(300);
await shot("2-stream.png");

// ---- gamepad virtual
check("gamepad virtual visível", await page.isVisible(".vpad"));
await clear();
const A = await center(".vbtn.a");
await touch("touchStart", [A]); await page.waitForTimeout(500);
await touch("touchEnd", []); await page.waitForTimeout(500);
let pk = await received();
const pads = pk.filter((p) => p[9] === 0x21 && p[12] === 12);
const btn = (p) => p[24] | (p[25] << 8);
check("toque no botão A envia gamepad com A (0x1000) e depois solta", pads.some((p) => btn(p) === 0x1000) && btn(pads.at(-1)) === 0, pads.map(btn).join(","));
await clear();
const L = await page.evaluate(() => { const r = document.querySelector(".vstick.left").getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.width / 2]; });
await touch("touchStart", [[L[0], L[1]]]); await touch("touchMove", [[L[0] + L[2], L[1]]]); await page.waitForTimeout(500);
pk = await received();
const sx = (p) => ((p[28] | (p[29] << 8)) << 16) >> 16;
check("analógico esquerdo para a direita → eixo X positivo", pk.filter((p) => p[9] === 0x21 && p[12] === 12).some((p) => sx(p) > 20000));
await touch("touchEnd", []); await page.waitForTimeout(500);
pk = await received();
check("soltar o analógico volta ao centro", sx(pk.filter((p) => p[9] === 0x21 && p[12] === 12).at(-1)) === 0);
// multitoque: A + analógico juntos
await clear();
await touch("touchStart", [A, [L[0] + L[2] * 0.8, L[1]]]); await page.waitForTimeout(500);
pk = await received();
check("multitoque: A e analógico ao mesmo tempo", pk.filter((p) => p[9] === 0x21 && p[12] === 12).some((p) => btn(p) === 0x1000 && sx(p) > 20000));
await touch("touchEnd", []); await page.waitForTimeout(500);
await clear();
{ const c = await center('.vbtn.l3'); await touch("touchStart", [c]); await page.waitForTimeout(150); await touch("touchEnd", []); }
await page.waitForTimeout(500);
const l3 = (await received()).filter((p) => p[9] === 0x21 && p[12] === 12).map(btn);
check("botão L3 na tela envia 0x40 e depois solta", l3.includes(0x40) && l3.at(-1) === 0, l3.join(","));
await clear();
{ const c = await center('.vbtn.r3'); await touch("touchStart", [c]); await page.waitForTimeout(150); await touch("touchEnd", []); }
await page.waitForTimeout(500);
const r3 = (await received()).filter((p) => p[9] === 0x21 && p[12] === 12).map(btn);
check("botão R3 na tela envia 0x80 e depois solta", r3.includes(0x80) && r3.at(-1) === 0, r3.join(","));


// ---- toque como mouse (trackpad)
await clear();
const C = [422, 200];
await touch("touchStart", [C]); await touch("touchEnd", []); await page.waitForTimeout(100);
pk = await received();
const down = pk.find((p) => p[10] === 8), up = pk.find((p) => p[10] === 9);
check("toque rápido = clique esquerdo (botão 1)", !!down && !!up && down[14] === 1 && up[14] === 1);
await clear();
await page.waitForTimeout(400);
await touch("touchStart", [C]);
for (let i = 1; i <= 10; i++) await touch("touchMove", [[C[0] + i * 8, C[1] + i * 3]]);
await touch("touchEnd", []); await page.waitForTimeout(100);
pk = await received();
const mv = pk.filter((p) => p[9] === 0x21 && p[12] === 7);
const dxs = mv.map((p) => ((p[16] << 8) | p[17]) << 16 >> 16);
check("arrastar um dedo move o cursor (dx positivo) sem clicar", mv.length > 0 && dxs.reduce((a, b) => a + b, 0) > 40 && !pk.some((p) => p[10] === 8), "dx=" + dxs.reduce((a, b) => a + b, 0));
await clear();
await page.waitForTimeout(400);
await touch("touchStart", [C, [C[0] + 60, C[1]]]); await touch("touchEnd", []); await page.waitForTimeout(100);
pk = await received();
check("toque com 2 dedos = botão direito (3)", pk.some((p) => p[10] === 8 && p[14] === 3) && pk.some((p) => p[10] === 9 && p[14] === 3));
await clear();
await page.waitForTimeout(400);
await touch("touchStart", [C, [C[0] + 60, C[1]]]);
for (let i = 1; i <= 8; i++) await touch("touchMove", [[C[0], C[1] + i * 12], [C[0] + 60, C[1] + i * 12]]);
await touch("touchEnd", []); await page.waitForTimeout(100);
pk = await received();
const wh = pk.filter((p) => p[10] === 10);
check("2 dedos descendo = roda (delta Y positivo = rolagem natural)", wh.length > 0 && wh.every((p) => ((((p[16] << 8) | p[17]) << 16) >> 16) > 0));

// ---- menu e preferências
await page.waitForTimeout(1500); // o Chromium suprime "tap" logo após rolagem com 2 dedos
await resetAnims();
await page.tap("#btn-menu");
await page.waitForSelector("#menu:not([hidden])");
check("menu do jogo abre com a animação de gelatina", await animStarted("sheetjelly"), JSON.stringify(await animNames()));
if (process.env.SHOTS) { await page.waitForTimeout(120); await shot("3-menu-mid.png"); }
await settle();
await shot("3-menu.png");
check("menu do jogo: chave do modo gelatina ligada", await page.isChecked("#opt-jelly"));
await page.uncheck("#opt-jelly");
check("menu do jogo: desligar a gelatina aplica e persiste", (await motion()).jelly === "off" && (await motion()).ui.jelly === false);
await page.check("#opt-jelly");
check("menu do jogo: religar a gelatina", (await motion()).jelly === "on" && (await motion()).ui.jelly === true);
await page.uncheck("#opt-pad");
check("menu: desligar o gamepad virtual esconde os botões e persiste", (await page.isHidden(".vpad")) && (await page.evaluate(() => JSON.parse(localStorage.getItem("gfn.ui")).pad)) === false);
await page.check("#opt-pad");
await page.tap("#opt-stats");
await page.waitForFunction(() => document.getElementById("stats").textContent.includes("fps"), null, { timeout: 5000 }).then(() => check("estatísticas de vídeo", true), () => check("estatísticas de vídeo", false));

// ---- teclado virtual
await page.waitForTimeout(800);
await page.tap("#btn-kb");
await page.waitForSelector(".vkb:not([hidden])");
check("teclado virtual abre e esconde o gamepad virtual", await page.isHidden(".vpad"));
await shot("4-keyboard.png");
await clear();
const Q = await center('.vk[data-code="KeyQ"]');
await touch("touchStart", [Q]); await page.waitForTimeout(400); await touch("touchEnd", []); await page.waitForTimeout(400);
pk = await received();
const keys = pk.filter((p) => p[10] === 3 || p[10] === 4).map((p) => [p[10], (p[14] << 8) | p[15], (p[16] << 8) | p[17]]);
check("tecla Q: pressiona e solta com VK 0x51", JSON.stringify(keys) === JSON.stringify([[3, 0x51, 0], [4, 0x51, 0]]), JSON.stringify(keys));
await clear();
const SH = await center('.vk[data-code="ShiftLeft"]');
await touch("touchStart", [SH]); await touch("touchEnd", []); await page.waitForTimeout(300);
const A2 = await center('.vk[data-code="KeyA"]');
await touch("touchStart", [A2]); await page.waitForTimeout(300); await touch("touchEnd", []); await page.waitForTimeout(400);
pk = await received();
const keys2 = pk.filter((p) => p[10] === 3 || p[10] === 4).map((p) => [p[10], (p[14] << 8) | p[15], (p[16] << 8) | p[17]]);
check("Shift (um toque) + A: Shift pressionado, A com máscara shift, Shift solto depois", JSON.stringify(keys2) === JSON.stringify([[3, 0xa0, 0], [3, 0x41, 1], [4, 0x41, 1], [4, 0xa0, 0]]), JSON.stringify(keys2));
await clear();
const FNK = await center('.vk[data-code="Fn"]');
await touch("touchStart", [FNK]); await touch("touchEnd", []); await page.waitForTimeout(300);
const F5 = await center('.vk[data-code="F5"]');
await touch("touchStart", [F5]); await page.waitForTimeout(300); await touch("touchEnd", []); await page.waitForTimeout(400);
pk = await received();
check("camada F1-F12: F5 envia VK 0x74", pk.some((p) => p[10] === 3 && ((p[14] << 8) | p[15]) === 0x74));
await page.waitForTimeout(800);
await page.tap("#btn-kb");
await page.waitForSelector(".vkb", { state: "hidden" });
check("fechar o teclado traz o gamepad virtual de volta", await page.isVisible(".vpad"));

// ---- sair
await page.tap("#btn-menu");
await page.tap("#btn-menu-exit");
await page.waitForSelector("#confirm:not([hidden])");
await page.tap("#btn-exit-yes");
await page.waitForSelector("#view-library:not([hidden])", { timeout: 10000 });
const end = await page.evaluate(() => window.__log);
check("sair apaga a sessão (DELETE), fecha o WebSocket e desliga o imersivo", end.some((l) => l.startsWith("http DELETE") && l.includes("/v2/session/sess-1")) && end.includes("wsClose") && end.at(-1) !== "immersive true" && end.includes("immersive false"));
await page.tap("#nav-home");
await page.waitForSelector("#recent .pcard");
check("jogo da loja (fora da biblioteca) não entra em Continue jogando, mesmo depois de jogado", (await homeNames()).length === 5 && (await homeNames()).every((n) => libNames.includes(n)), JSON.stringify(await homeNames()));
// ---- biblioteca vazia: o início explica como sincronizar (e não mostra jogos da loja)
await page.evaluate(() => localStorage.setItem("__emptyLib", "1"));
await page.reload();
await page.waitForSelector("#boot", { state: "detached", timeout: 8000 });
await page.waitForSelector("#recent .recent-hint", { timeout: 8000 }).then(() => check("biblioteca vazia: início mostra a orientação para vincular contas", true), () => check("biblioteca vazia: início mostra a orientação para vincular contas", false));
check("biblioteca vazia: nenhum cartão de jogo", (await page.locator("#recent .pcard").count()) === 0 && /vazia/.test(await page.textContent("#recent")));
await shot("1e-home-empty.png");
await page.evaluate(() => localStorage.removeItem("__emptyLib"));
check("sem erros de página/console", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close();
rmSync(out, { recursive: true, force: true });
process.exit(results.every(Boolean) ? 0 : 1);
