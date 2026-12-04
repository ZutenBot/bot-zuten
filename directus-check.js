// Uso: npm run directus:check   (verifica conexion, campos y mapeo)
import { diagnose } from "./directus.js";
diagnose().then(console.log).catch(e => { console.error("ERROR:", e.message); process.exit(1); });
