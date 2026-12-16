import { createMobileApi } from "../mobile/api.js";
import { GfnNative } from "../mobile/native.js";

// Módulo próprio: imports ESM são avaliados na ordem, então isto roda antes do renderer.
window.gfn = createMobileApi(GfnNative);
