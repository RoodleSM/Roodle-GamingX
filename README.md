# SKYPRO

Cliente **Android** não oficial para o GeForce NOW (stream por WebRTC), feito com **Capacitor + TypeScript**.
Baseado no protocolo estudado no [OpenNOW](https://github.com/OpenCloudGaming/OpenNOW) (MIT). Use a sua própria conta NVIDIA.

> Não é afiliado à NVIDIA. Nunca foi testado contra o serviço real da NVIDIA (o ambiente de desenvolvimento não alcança os servidores deles):
> os testes cobrem o protocolo, o motor, a interface e o fluxo completo contra um servidor simulado.

## Recursos

- Login por código/QR (device flow da NVIDIA), tokens guardados no **Android Keystore** (AES-GCM) — nunca em texto puro.
- Catálogo público de jogos + busca; iniciar por ID de app.
- **Minha biblioteca + Contas de jogos** (Configurações → *Contas de jogos*): vincule Epic, Ubisoft, GOG, Xbox, Battle.net etc. (login da loja abre no navegador; um listener local temporário em localhost recebe o retorno), sincronize ou desconecte. Steam só sincroniza (o vínculo é feito pelo app oficial da NVIDIA). Os jogos aparecem na aba *Minha biblioteca* e iniciam pela variante que você possui.
- Stream WebRTC (H.264/H.265), entrada pelos canais de dados do GFN (teclado, mouse, gamepad).
- **Controles**
  - **Controle físico** Bluetooth/USB (Gamepad API, mapeamento *standard*, até 4). Botão Guide abre o menu.
  - **Gamepad virtual** multitoque (2 analógicos, A/B/X/Y, D-pad, LB/RB/LT/RT, Start/Back) com vibração e opacidade ajustável.
  - **Toque como trackpad**: arrastar = mover; toque = clique; toque+arrastar = segurar botão esquerdo; 2 dedos = botão direito; 2 dedos arrastando = rolagem.
  - **Teclado virtual** (botão ⌨ no topo): QWERTY completo + camada F1–F12/Ins/Del/Home/End/PgUp/PgDn/numpad. Segura e multitoque funcionam; Shift/Ctrl/Alt/Win: 1 toque = próxima tecla, 2 toques = travado, 3º solta.
  - Teclado/mouse físicos (OTG/Bluetooth) também funcionam.
- **Animações e modo gelatina** (Configurações → Aparência, e também no menu do jogo): transições entre Início/Biblioteca/Loja com indicador deslizante, cartões que entram em sequência e janelas animadas. O **modo gelatina** deixa tudo elástico — configurações e menu do jogo abrem esticando e quicando, botões amassam ao toque e balançam ao soltar, as chaves esticam, e a lista das configurações balança ao rolar. Os dois liga/desliga e valem para o app inteiro; se o Android estiver com "remover animações" na primeira abertura, o app começa com eles desligados.
- Tela cheia imersiva, tela sempre ligada durante o jogo, botão Voltar (cancela/abre o menu de saída).
- Sair pelo menu encerra a sessão na nuvem. Se a conexão cair ou o app for para segundo plano/fechar, a sessão **continua aberta**: ao voltar aparece "Retomar/Encerrar" na biblioteca, e tocar no mesmo jogo retoma de onde parou; tocar em outro jogo encerra a sessão antiga e abre a nova (sem o erro "existing session blocks a new one"). A NVIDIA encerra sozinha sessões esquecidas após um tempo.

## Como funciona

```
WebView (TypeScript)                        Java (plugin GfnNative)
 UI + AppController + engine (CloudMatch,    OkHttp: HTTP e WebSocket com Origin/User-Agent/subprotocolo livres
 sinalização, SDP, input) + RTCPeerConnection  Android Keystore, tela cheia, vibração
```

O WebView não consegue definir `Origin` nem o subprotocolo do WebSocket de sinalização nem escapar do CORS; por isso a rede da NVIDIA
passa pelo plugin nativo (`android/app/src/main/java/dev/gfnclient/mobile/GfnNativePlugin.java`). O HTTP nativo só fala com
`nvidia.com`, `nvidiagrid.net` e `geforcenow.com`. Todo o resto (inclusive o WebRTC) roda no WebView.

## Gerar o APK (sem instalar nada: GitHub Actions)

1. Suba este projeto no GitHub (o workflow `.github/workflows/android.yml` roda sozinho).
2. Em **Actions → Android → (última execução) → Artifacts**, baixe `gfn-mobile-debug-apk` e instale no celular
   (permita "instalar apps desconhecidos").
3. Para publicar numa release: `git tag v0.1.0 && git push --tags` — o APK é anexado à release.

O APK é de **debug** (assinado com a chave de debug do Android): serve para uso pessoal. Para a Play Store é preciso assinar com sua chave.

## Desenvolvimento local

Requisitos: Node ≥ 20; para o APK, JDK 17 + Android SDK.

```bash
npm install
npm run typecheck && npm test         # 64 testes (protocolo, motor, gestos, gamepad, rede nativa, animações)
npm run build                         # gera www/
node e2e/mobile.e2e.mjs               # E2E no Chromium (precisa de `npm i --no-save playwright` + Chromium)
E2E_CPU=4 node e2e/mobile.e2e.mjs     # o mesmo, simulando um computador 4x mais lento (como o do GitHub)
npm run android:apk                   # sync + gradle assembleDebug  → android/app/build/outputs/apk/debug/
```

Para testar no celular conectado por USB: `npx cap run android`.

## Limites conhecidos

- Biblioteca/contas usam os serviços GraphQL (games.geforce.com) e ALS (als.geforcenow.com) como o OpenNOW; também não testados ao vivo. Se a tela de contas mostrar erro, o texto dele indica onde falhou.
- Não testado contra o serviço real; se algo falhar no login/sessão, os suspeitos são os cabeçalhos do CloudMatch e o endereço de sinalização.
- O teclado virtual é próprio do app (posição das teclas, layout US); acentos dependem do layout escolhido em Configurações. Rumble do controle físico não é repassado.
- Requer Android 7.0+ (API 24) e um WebView recente (Chrome/WebView ≥ 100) com WebRTC e H.264.
- Mudar o idioma/layout do teclado é feito em *Configurações*.

## Licença

MIT (ver `LICENSE`; troque o titular pelo seu nome). Contém ideias/constantes de protocolo do OpenNOW (MIT, © 2025 Zortos), ver `LICENSE-OpenNOW` e `NOTICE.md`.
