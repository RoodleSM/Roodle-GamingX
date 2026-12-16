import { createMobileApi } from "../src/mobile/api.js";

// O "nativo" falso é injetado pelo teste (e2e/mobile.e2e.mjs); todo o resto é o código real do app.
window.gfn = createMobileApi((window as any).__native);
