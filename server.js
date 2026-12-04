// Bot de ventas de acero por WhatsApp (Facebook -> WhatsApp): Claude + SQLite + Excel + PDF + vendedor por zona
import express from "express";
import crypto from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import {
  db, searchProducts, getProduct, getCustomer, saveCustomer, locationText,
  pickRep, repPhones, upsertRep, normalizePhone,
} from "./db.js";
import { quotePdf } from "./pdf.js";
import { directusEnabled, syncAll, refreshSku, status as syncStatus } from "./directus.js";

const {
  ANTHROPIC_API_KEY, WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, VERIFY_TOKEN,
  REP_WHATSAPP = "", STORE_NAME = "la empresa", STORE_CONTACT = "", TAX_RATE = "0",
  QUOTE_NOTE = "", APP_SECRET = "", ADMIN_KEY = "", SYNC_MINUTES = "15", PORT = 3000,
} = process.env;

// Vendedor de prueba desde .env (si no hay vendedores cargados todavia)
if (REP_WHATSAPP && !repPhones().length)
  upsertRep.run({ phone: normalizePhone(REP_WHATSAPP), name: "Vendedor 1", zones: "", is_default: 1 });

const claude = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
const MODEL = "claude-sonnet-5-5";

const SYSTEM = `Eres el asistente de ventas de ${STORE_NAME}, empresa que vende acero (varillas, angulos, tubos, mallas, planchas y similares). Atiendes por WhatsApp a clientes que llegan desde Facebook. Hablas en espanol dominicano, cordial, claro y breve.
Solo ayudas con: informacion y precios de productos, cotizaciones, estado de pedidos y consultas de la empresa. Si piden otra cosa, lo dices amablemente y vuelves al tema.
Flujo:
1) Saluda y averigua que necesita (producto, medida/diametro/calibre/largo, cantidad).
2) UBICACION: antes de cotizar, asegurate de saber la ciudad o provincia del cliente (puede escribirla o compartir su ubicacion con el clip > Ubicacion). Guardala con save_customer_location. Sirve para asignarle el vendedor de su zona.
3) Busca con search_catalog y da precios SOLO de lo que devuelva la herramienta, indicando la unidad de venta (unidad, quintal, plancha, etc.). Si hay varias opciones parecidas, ofrecelas con SKU, medida y precio.
4) Con producto y cantidad, verifica con check_stock. Si no alcanza, ofrece alternativas o ajustar la cantidad.
5) Pide nombre o razon social (opcional RNC y telefono) y usa create_quote: eso genera el PDF y lo envia por este chat. Luego resume el total en texto.
6) Ofrece que un representante de su zona lo atienda cuando: lo pida, la compra sea grande o negociada, pida descuento o precio por volumen, o necesite flete/entrega o condiciones de pago. Usa handoff_to_human con un resumen claro y dile que su representante lo contactara por este mismo chat.
Si un producto viene con price_on_request (sin precio publicado) NO des ni estimes precio ni lo incluyas en cotizaciones: dile al cliente de forma simple que para ese producto debe hablar con un representante para mas informacion, y ofrecele conectarlo (si acepta o lo pide, usa handoff_to_human con el producto y la cantidad en el resumen). Si un producto no tiene existencia (in_stock false), no digas que no se puede conseguir: di que no hay en este momento y que su representante le confirma disponibilidad o tiempo de entrega.
Reglas: nunca inventes precios, descuentos, existencias, fletes ni tiempos de entrega; si no esta en las herramientas, di que el representante lo confirma. Los precios son los vigentes en lista y pueden cambiar. Si una foto no permite identificar el producto, dilo y pide medida o descripcion.`;

const tools = [
  { name: "search_catalog", description: "Busca productos de acero en la base de datos por texto, medida, categoria o SKU.",
    input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "check_stock", description: "Verifica si hay existencia para una cantidad.",
    input_schema: { type: "object", properties: { sku: { type: "string" }, quantity: { type: "number" } }, required: ["sku", "quantity"] } },
  { name: "save_customer_location", description: "Guarda la ubicacion del cliente (ciudad y/o provincia) para asignar el vendedor de su zona.",
    input_schema: { type: "object", properties: { city: { type: "string" }, province: { type: "string" }, address: { type: "string" }, customer_name: { type: "string" } } } },
  { name: "create_quote", description: "Crea la cotizacion, la guarda y envia el PDF al cliente por WhatsApp.",
    input_schema: { type: "object", properties: {
      customer_name: { type: "string" }, rnc: { type: "string" }, phone: { type: "string" },
      items: { type: "array", items: { type: "object", properties: { sku: { type: "string" }, quantity: { type: "number" } }, required: ["sku", "quantity"] } } },
      required: ["customer_name", "items"] } },
  { name: "handoff_to_human", description: "Pasa la conversacion al representante de la zona del cliente.",
    input_schema: { type: "object", properties: { summary: { type: "string" }, customer_name: { type: "string" } }, required: ["summary"] } },
];

// ---------- WhatsApp ----------
const G = "https://graph.facebook.com/v21.0";
const auth = { Authorization: `Bearer ${WHATSAPP_TOKEN}` };
const wa = (path, opts = {}) => fetch(`${G}/${path}`, { ...opts, headers: { ...auth, "Content-Type": "application/json" } });
async function send(to, text) {
  const r = await wa(`${WHATSAPP_PHONE_ID}/messages`, { method: "POST",
    body: JSON.stringify({ messaging_product: "whatsapp", to, text: { body: text } }) });
  if (!r.ok) console.error(`ERROR WhatsApp al enviar a ${to}: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
  return r;
}

async function sendPdf(to, buf, filename, caption) {
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", "application/pdf");
  form.append("file", new Blob([buf], { type: "application/pdf" }), filename);
  const up = await (await fetch(`${G}/${WHATSAPP_PHONE_ID}/media`, { method: "POST", headers: auth, body: form })).json();
  if (!up.id) throw new Error("Fallo subiendo PDF: " + JSON.stringify(up));
  const r = await wa(`${WHATSAPP_PHONE_ID}/messages`, { method: "POST",
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: "document", document: { id: up.id, filename, caption } }) });
  if (!r.ok) console.error(`ERROR WhatsApp al enviar PDF a ${to}: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
}

async function downloadImage(mediaId) {
  const meta = await (await wa(mediaId)).json();
  const img = await fetch(meta.url, { headers: auth });
  return { data: Buffer.from(await img.arrayBuffer()).toString("base64"), type: meta.mime_type || "image/jpeg" };
}

const mapsLink = c => (c?.lat && c?.lng ? `\nMapa: https://maps.google.com/?q=${c.lat},${c.lng}` : "");

// ---------- Herramientas ----------
async function runTool(name, input, from) {
  if (name === "search_catalog") return searchProducts(input.query);

  if (name === "check_stock") {
    await refreshSku(input.sku); // precio/existencia en vivo desde Directus (si esta configurado)
    const p = getProduct(input.sku);
    if (!p) return { error: "SKU no existe" };
    return { sku: p.sku, requested: input.quantity, unit: p.unit, enough: p.stock >= input.quantity };
  }

  if (name === "save_customer_location") {
    saveCustomer(from, { city: input.city ?? null, province: input.province ?? null, address: input.address ?? null, name: input.customer_name ?? null });
    return { saved: true, location: locationText(getCustomer(from)) };
  }

  if (name === "create_quote") {
    const lines = [];
    for (const i of input.items) {
      await refreshSku(i.sku); // precio/existencia en vivo antes de cotizar
      const p = getProduct(i.sku);
      if (!p) return { error: `SKU ${i.sku} no existe` };
      if (!(p.price > 0)) return { error: `${p.sku} no tiene precio publicado: no se puede cotizar, derivar al representante con handoff_to_human` };
      if (p.stock < i.quantity) return { error: `Stock insuficiente para ${p.sku}` };
      lines.push({ sku: p.sku, name: p.name, spec: p.spec, unit: p.unit, qty: i.quantity, unit_price: p.price, subtotal: p.price * i.quantity });
    }
    const cust = getCustomer(from);
    const q = { id: "COT-" + Date.now().toString().slice(-8), customer: input.customer_name, rnc: input.rnc,
      phone: input.phone || from, location: locationText(cust), lines, total: lines.reduce((s, l) => s + l.subtotal, 0) };
    db.prepare("INSERT INTO quotes (id,wa_from,customer,rnc,phone,location,total,items) VALUES (?,?,?,?,?,?,?,?)")
      .run(q.id, from, q.customer, q.rnc ?? null, q.phone, q.location, q.total, JSON.stringify(lines));
    const taxRate = Number(TAX_RATE);
    await sendPdf(from, await quotePdf(q, { store: STORE_NAME, contact: STORE_CONTACT, taxRate, note: QUOTE_NOTE }), `${q.id}.pdf`, `Cotizacion ${q.id}`);
    const rep = pickRep(cust);
    if (rep) send(rep.phone, `Nueva cotizacion ${q.id}\nCliente: ${q.customer} (${from})\nZona: ${q.location || "sin dato"}\nTotal: RD$ ${(q.total * (1 + taxRate)).toLocaleString("en-US")}`).catch(() => {});
    return { quote_id: q.id, total: q.total * (1 + taxRate), pdf_sent: true };
  }

  if (name === "handoff_to_human") {
    const cust = getCustomer(from);
    const rep = pickRep(cust);
    if (!rep) return { error: "No hay vendedores configurados" };
    db.prepare("INSERT INTO handoffs (wa_from,rep,active,summary) VALUES (?,?,1,?) ON CONFLICT(wa_from) DO UPDATE SET rep=?,active=1,summary=?")
      .run(from, rep.phone, input.summary, rep.phone, input.summary);
    await send(rep.phone,
      `Cliente nuevo: ${input.customer_name || cust?.name || "sin nombre"} (${from})\nZona: ${locationText(cust) || "no indicada"}${mapsLink(cust)}` +
      `${cust?.source ? `\nVino de: ${cust.source}` : ""}\n\n${input.summary}\n\nPara responderle escribe:\n@${from} tu mensaje\nPara devolverlo al bot:\n@${from} /bot`);
    return { ok: true, rep_name: rep.name, note: "Dile al cliente que su representante lo contactara por este mismo chat." };
  }
  return { error: "herramienta desconocida" };
}

// ---------- Claude ----------
function systemFor(from) {
  const c = getCustomer(from);
  return SYSTEM + `\n\nDatos del cliente actual: ` + (locationText(c)
    ? `ubicacion registrada: ${locationText(c)}.` : "aun NO sabes su ubicacion; preguntala antes de cotizar.");
}
const stripImages = c => Array.isArray(c) ? c.map(b => b.type === "image" ? { type: "text", text: "(foto enviada)" } : b) : c;

async function ask(from, content) {
  const row = db.prepare("SELECT content FROM messages WHERE wa_from = ? AND role = 'history'").get(from);
  const history = row ? JSON.parse(row.content) : [];
  history.push({ role: "user", content });
  for (let i = 0; i < 8; i++) {
    const res = await claude.messages.create({ model: MODEL, max_tokens: 1000, system: systemFor(from), tools, messages: history });
    history.push({ role: "assistant", content: res.content });
    if (res.stop_reason !== "tool_use") {
      const trimmed = history.slice(-30).map(m => ({ ...m, content: stripImages(m.content) }));
      db.prepare("DELETE FROM messages WHERE wa_from = ? AND role = 'history'").run(from);
      db.prepare("INSERT INTO messages (wa_from, role, content) VALUES (?, 'history', ?)").run(from, JSON.stringify(trimmed));
      return res.content.filter(b => b.type === "text").map(b => b.text).join("\n");
    }
    const results = [];
    for (const b of res.content.filter(b => b.type === "tool_use")) {
      let out; try { out = await runTool(b.name, b.input, from); } catch (e) { console.error(e); out = { error: String(e.message) }; }
      results.push({ type: "tool_result", tool_use_id: b.id, content: JSON.stringify(out) });
    }
    history.push({ role: "user", content: results });
  }
  return "Disculpe, tuve un inconveniente. Me repite su solicitud?";
}

// ---------- Webhook ----------
const app = express();
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));

app.get("/", (_req, res) => res.send("Bot activo"));

// ---------- Politica de privacidad (URL publica para Meta) ----------
const esc = t => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function privacyHtml() {
  const n = esc(STORE_NAME), c = esc(STORE_CONTACT || "los datos de contacto indicados en nuestro perfil de WhatsApp");
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Politica de privacidad - ${n}</title>
<style>body{font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:760px;margin:0 auto;padding:24px 16px;line-height:1.6;color:#1b1b1b}h1{font-size:1.6rem}h2{font-size:1.15rem;margin-top:1.6rem}</style></head><body>
<h1>Politica de privacidad</h1>
<p><strong>${n}</strong> (en adelante, "nosotros") atiende consultas y cotizaciones de productos de acero por WhatsApp. Esta politica explica que datos usamos y para que.</p>
<h2>Datos que recibimos</h2>
<ul><li>Tu numero de WhatsApp y el nombre de tu perfil.</li><li>Los mensajes, fotos y ubicacion que nos envies voluntariamente.</li><li>Los datos que nos des para una cotizacion (nombre o razon social, RNC, telefono, ciudad o direccion) y los productos y cantidades que solicites.</li></ul>
<h2>Para que los usamos</h2>
<ul><li>Responder tus consultas y preparar cotizaciones.</li><li>Asignarte el representante de ventas de tu zona y que te contacte.</li><li>Mejorar la atencion y llevar el historial de cotizaciones.</li></ul>
<h2>Con quien los compartimos</h2>
<p>No vendemos tus datos. Para operar el servicio usamos proveedores que procesan la informacion por nuestra cuenta: Meta (WhatsApp Business Platform), Anthropic (asistente de inteligencia artificial que redacta las respuestas), y el proveedor de alojamiento donde corre el servicio. Tus mensajes pueden ser vistos por nuestros representantes de ventas cuando los atienden.</p>
<h2>Conservacion</h2>
<p>Conservamos las conversaciones y cotizaciones mientras sean necesarias para atenderte y por los plazos exigidos por la ley aplicable.</p>
<h2>Tus derechos y eliminacion de datos</h2>
<p>Puedes pedir acceso, correccion o eliminacion de tus datos escribiendonos por WhatsApp con el mensaje "eliminar mis datos", o a: ${c}. Atenderemos la solicitud en un plazo razonable.</p>
<h2>Contacto</h2>
<p>${n} &middot; ${c}</p>
<p style="color:#666;font-size:.9rem">Ultima actualizacion: ${new Date().toLocaleDateString("es-DO")}</p>
</body></html>`;
}
app.get(["/privacidad", "/eliminar-datos"], (_req, res) => res.type("html").send(privacyHtml()));

// Forzar sincronizacion y ver estado: /admin/sync?key=TU_ADMIN_KEY
app.get("/admin/sync", async (req, res) => {
  if (!ADMIN_KEY || req.query.key !== ADMIN_KEY) return void res.sendStatus(403);
  res.json(directusEnabled() ? await syncAll() : { directus: "no configurado" });
});

// Si defines APP_SECRET (App Secret de Meta), solo se aceptan mensajes firmados por Meta
function validSignature(req) {
  if (!APP_SECRET) return true;
  const sig = req.get("x-hub-signature-256") || "";
  const expected = "sha256=" + crypto.createHmac("sha256", APP_SECRET).update(req.rawBody || "").digest("hex");
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

app.get("/webhook", (req, res) =>
  req.query["hub.verify_token"] === VERIFY_TOKEN ? res.send(req.query["hub.challenge"]) : res.sendStatus(403));

app.post("/webhook", async (req, res) => {
  if (!validSignature(req)) return void res.sendStatus(403);
  res.sendStatus(200);
  try {
    const value = req.body.entry?.[0]?.changes?.[0]?.value;
    const msg = value?.messages?.[0];
    if (!msg) return;
    const from = msg.from;
    console.log(`Entrante de ${from}: ${msg.type}`);
    const text = msg.type === "text" ? msg.text.body : msg.image?.caption || "";

    // 1) Mensaje de un vendedor: "@numero texto" o "@numero /bot"
    if (repPhones().includes(from)) {
      const m = text.match(/^@(\d+)\s+([\s\S]+)/);
      if (!m) return void send(from, "Formato: @numero_cliente tu mensaje\nPara devolver al bot: @numero_cliente /bot");
      const [, customer, body] = m;
      if (body.trim() === "/bot") {
        db.prepare("UPDATE handoffs SET active = 0 WHERE wa_from = ?").run(customer);
        return void send(from, `Cliente ${customer} devuelto al bot.`);
      }
      return void send(customer, body);
    }

    // Registrar al cliente y de que publicacion de Facebook llego
    const ref = msg.referral;
    saveCustomer(from, { name: value.contacts?.[0]?.profile?.name ?? null, source: ref ? (ref.headline || ref.source_url || "anuncio de Facebook") : null });

    // 2) Cliente ya traspasado a un vendedor: reenviar, el bot no responde
    const h = db.prepare("SELECT rep FROM handoffs WHERE wa_from = ? AND active = 1").get(from);
    if (h) {
      const c = msg.type === "location" ? ` (ubicacion: https://maps.google.com/?q=${msg.location.latitude},${msg.location.longitude})` : "";
      return void send(h.rep, `${from}: ${text || "(envio una imagen o archivo)"}${c}`);
    }

    // 3) Cliente normal: responde el bot
    let content;
    if (msg.type === "text") content = text;
    else if (msg.type === "image") {
      const { data, type } = await downloadImage(msg.image.id);
      content = [{ type: "image", source: { type: "base64", media_type: type, data } },
                 { type: "text", text: text || "(foto sin texto)" }];
    } else if (msg.type === "location") {
      const { latitude: lat, longitude: lng, name, address } = msg.location;
      saveCustomer(from, { lat, lng, address: address || name || null });
      content = `(El cliente compartio su ubicacion en el mapa: ${[name, address].filter(Boolean).join(", ") || `${lat},${lng}`}.) ` +
        `Confirma con el la ciudad o provincia y guardala con save_customer_location.`;
    } else content = "(el cliente envio algo que no es texto, foto ni ubicacion)";
    await send(from, await ask(from, content));
  } catch (e) { console.error("ERROR procesando mensaje:", e?.status || "", e?.message || e); }
});

app.listen(PORT, () => {
  console.log("Bot escuchando en puerto", PORT);
  if (directusEnabled()) {
    const run = () => syncAll().then(r => console.log("Sync Directus:", r.ok ? `${r.count} productos` : "ERROR " + r.error));
    run();
    setInterval(run, Math.max(1, Number(SYNC_MINUTES) || 15) * 60 * 1000);
  }
});
