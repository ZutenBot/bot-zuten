// Conector con Directus (productos sincronizados con Dynamics NAV 2016).
// Solo LECTURA. Trae precio y existencia; nunca descarga costos.
import { db, norm, tx, upsertProduct } from "./db.js";

const env = () => process.env;
export const directusEnabled = () => !!(env().DIRECTUS_URL && env().DIRECTUS_TOKEN);

// ---- Nombres de campo: se detectan solos (NAV en ingles/espanol) o se fijan con DIRECTUS_FIELDS ----
const key = s => norm(s).replace(/[^a-z0-9]/g, "");
const ALIAS = {
  sku: ["no", "n", "sku", "codigo", "code", "itemno", "numero", "id"],
  name: ["description", "descripcion", "name", "nombre", "producto", "item"],
  unit: ["baseunitofmeasure", "unidadmedidabase", "unidadmedida", "unit", "unidad", "um", "unitofmeasure"],
  price: ["unitprice", "precioventa", "preciodeventa", "pvp", "price", "precio", "preciounitario"],
  stock: ["inventory", "inventario", "stock", "existencia", "qtyoninventory", "quantity", "cantidad"],
  category: ["itemcategorycode", "codcategoriaproducto", "codcategoriaprod", "category", "categoria", "categoryid"],
  group: ["productgroupcode", "codgrupoproducto", "grupo", "group"],
  blocked: ["blocked", "bloqueado", "inactive", "inactivo"],
  kind: ["type", "tipo"],
};

export function detectMapping(sampleRow) {
  let forced = {};
  try { forced = env().DIRECTUS_FIELDS ? JSON.parse(env().DIRECTUS_FIELDS) : {}; } catch { throw new Error("DIRECTUS_FIELDS no es un JSON valido"); }
  const keys = Object.keys(sampleRow || {});
  const map = {};
  for (const [field, aliases] of Object.entries(ALIAS)) {
    if (forced[field]) { map[field] = forced[field]; continue; }
    for (const a of aliases) { const k = keys.find(x => key(x) === a); if (k) { map[field] = k; break; } }
  }
  return map;
}

// ---- HTTP ----
async function api(path, params = {}) {
  const url = new URL(env().DIRECTUS_URL.replace(/\/+$/, "") + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${env().DIRECTUS_TOKEN}` }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Directus ${res.status} en ${path}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).data;
}
const collection = () => env().DIRECTUS_COLLECTION || "productos";
const baseFilter = () => { try { return env().DIRECTUS_FILTER ? JSON.parse(env().DIRECTUS_FILTER) : null; } catch { throw new Error("DIRECTUS_FILTER no es un JSON valido"); } };
const andFilter = extra => { const b = baseFilter(); return JSON.stringify(b ? { _and: [b, extra] } : extra); };

// ---- Conversion fila -> producto del bot ----
const truthy = v => v === true || v === 1 || /^(1|true|yes|si|y|s)$/.test(norm(v));
const isService = v => v === 1 || /servicio|service/.test(norm(v));
const num = v => Number(String(v ?? "").replace(/[^0-9.\-]/g, "")) || 0;

export function toProduct(row, m) {
  const sku = String(row[m.sku] ?? "").trim();
  const name = String(row[m.name] ?? "").replace(/\s+/g, " ").trim();
  if (!sku || !name) return null;
  if (m.blocked && truthy(row[m.blocked])) return null;
  if (m.kind && isService(row[m.kind])) return null;
  const hasStock = m.stock && row[m.stock] !== null && row[m.stock] !== undefined;
  return {
    sku, name, brand: null, category: m.category ? String(row[m.category] ?? "") || null : null, spec: null,
    unit: m.unit ? String(row[m.unit] ?? "").trim() || "unidad" : "unidad",
    description: m.group ? String(row[m.group] ?? "") || null : null,
    price: Math.max(0, num(row[m.price])),
    stock: hasStock ? Math.max(0, Math.floor(num(row[m.stock]))) : 999999,
  };
}

let mapping = null;
const PAGE = 100;
export const status = { last: null, ok: null, count: 0, error: null };

async function ensureMapping() {
  if (mapping) return mapping;
  const sample = await api(`/items/${collection()}`, { limit: 1, fields: "*", filter: baseFilter() ? JSON.stringify(baseFilter()) : "" });
  if (!sample?.length) throw new Error(`La coleccion "${collection()}" no devolvio filas (revisa el nombre y los permisos del token)`);
  const m = detectMapping(sample[0]);
  const missing = ["sku", "name", "price"].filter(f => !m[f]);
  if (missing.length) throw new Error(`No pude detectar los campos: ${missing.join(", ")}. Campos disponibles: ${Object.keys(sample[0]).join(", ")}. Defininelos con DIRECTUS_FIELDS.`);
  mapping = m; return m;
}

// Sincroniza TODO el catalogo (cache local para respuestas rapidas)
export async function syncAll() {
  try {
    const m = await ensureMapping();
    const fields = [...new Set(Object.values(m))].join(","); // solo lo necesario: nunca costos
    const items = [];
    for (let offset = 0; offset < 50000; offset += PAGE) {
      const rows = await api(`/items/${collection()}`, { limit: PAGE, offset, fields, filter: baseFilter() ? JSON.stringify(baseFilter()) : "", sort: m.sku });
      for (const r of rows) { const p = toProduct(r, m); if (p) items.push(p); }
      if (rows.length < PAGE) break;
    }
    if (!items.length) throw new Error("Directus devolvio 0 productos validos; no se toca el catalogo actual");
    tx(() => { db.exec("UPDATE products SET active = 0"); for (const p of items) upsertProduct.run(p); });
    Object.assign(status, { last: new Date().toISOString(), ok: true, count: items.length, error: null, withPrice: items.filter(p => p.price > 0).length });
  } catch (e) {
    Object.assign(status, { last: new Date().toISOString(), ok: false, error: String(e.message) });
  }
  return { ...status };
}

// Precio y existencia en vivo de un SKU (antes de cotizar). Si falla, se usa la cache.
export async function refreshSku(sku) {
  if (!directusEnabled()) return null;
  try {
    const m = await ensureMapping();
    const fields = [...new Set(Object.values(m))].join(",");
    const rows = await api(`/items/${collection()}`, { limit: 1, fields, filter: andFilter({ [m.sku]: { _eq: sku } }) });
    const p = rows?.[0] && toProduct(rows[0], m);
    if (p) { upsertProduct.run(p); return p; }
    db.prepare("UPDATE products SET active = 0 WHERE sku = ?").run(String(sku)); // bloqueado o eliminado en NAV
    return null;
  } catch (e) { console.error("refreshSku:", e.message); return null; }
}

// Diagnostico para TI: node directus-check.js
export async function diagnose() {
  const out = [];
  out.push(`URL: ${env().DIRECTUS_URL}   Coleccion: ${collection()}`);
  try { out.push("Colecciones visibles con este token: " + (await api("/collections")).map(c => c.collection).filter(c => !c.startsWith("directus_")).join(", ")); }
  catch (e) { out.push("(El token no puede listar colecciones: normal si es de solo lectura. " + e.message.slice(0, 80) + ")"); }
  const sample = await api(`/items/${collection()}`, { limit: 3, fields: "*" });
  if (!sample.length) { out.push("SIN FILAS: revisa nombre de coleccion y permisos."); return out.join("\n"); }
  out.push("Campos de la coleccion: " + Object.keys(sample[0]).join(", "));
  const m = detectMapping(sample[0]);
  out.push("Campos detectados: " + JSON.stringify(m));
  const falta = ["sku", "name", "price", "stock", "unit"].filter(f => !m[f]);
  if (falta.length) out.push("NO detectados: " + falta.join(", ") + "  -> definelos con DIRECTUS_FIELDS");
  out.push("Ejemplo de productos como los vera el bot:");
  for (const r of sample) out.push("  " + JSON.stringify(toProduct(r, m)));
  return out.join("\n");
}
