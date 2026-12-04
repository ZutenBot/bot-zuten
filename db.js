import { DatabaseSync } from "node:sqlite"; // SQLite incluido en Node (sin instalar nada extra)

export const db = new DatabaseSync(process.env.DB_PATH || "bot.db");
db.exec("PRAGMA journal_mode = WAL");

// Ejecuta fn dentro de una transaccion (todo o nada)
export function tx(fn) {
  db.exec("BEGIN");
  try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
}
db.exec(`
CREATE TABLE IF NOT EXISTS products (
  sku TEXT PRIMARY KEY, name TEXT NOT NULL, brand TEXT, category TEXT, spec TEXT, unit TEXT,
  description TEXT, price REAL NOT NULL, stock INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS customers (
  wa_from TEXT PRIMARY KEY, name TEXT, city TEXT, province TEXT, address TEXT, lat REAL, lng REAL,
  source TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS reps (
  phone TEXT PRIMARY KEY, name TEXT, zones TEXT, is_default INTEGER DEFAULT 0, active INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS quotes (
  id TEXT PRIMARY KEY, created_at TEXT DEFAULT CURRENT_TIMESTAMP, wa_from TEXT,
  customer TEXT, rnc TEXT, phone TEXT, location TEXT, total REAL, items TEXT
);
CREATE TABLE IF NOT EXISTS handoffs (
  wa_from TEXT PRIMARY KEY, rep TEXT, active INTEGER DEFAULT 1, summary TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, wa_from TEXT, role TEXT, content TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
`);

export const norm = s => String(s ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
export function normalizePhone(p) {
  const d = String(p ?? "").replace(/\D/g, "");
  return d.length === 10 ? "1" + d : d; // numeros dominicanos/US de 10 digitos
}

// ---------- Productos ----------
const squash = s => norm(s).replace(/galvaniz\w*/g, "galv").replace(/\s*x\s*/g, "x");
export function searchProducts(query, limit = 6) {
  const words = squash(query).split(/[^a-z0-9./"]+/).filter(w => w && !["de", "del", "para", "con", "y", "el", "la", "un", "una", "por"].includes(w));
  if (!words.length) return [];
  return db.prepare("SELECT * FROM products WHERE active = 1").all()
    .map(p => {
      const hay = squash(`${p.sku} ${p.name} ${p.brand} ${p.category} ${p.spec} ${p.description}`);
      return { p, score: words.filter(w => hay.includes(w)).length };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score || b.p.stock - a.p.stock)
    .slice(0, limit)
    .map(({ p }) => ({ sku: p.sku, name: p.name, spec: p.spec, unit: p.unit, brand: p.brand, price: p.price > 0 ? p.price : null, price_on_request: !(p.price > 0), in_stock: p.stock > 0 }));
}
export const getProduct = sku => db.prepare("SELECT * FROM products WHERE sku = ? AND active = 1").get(String(sku));
export const upsertProduct = db.prepare(`
INSERT INTO products (sku,name,brand,category,spec,unit,description,price,stock)
VALUES (@sku,@name,@brand,@category,@spec,@unit,@description,@price,@stock)
ON CONFLICT(sku) DO UPDATE SET name=@name,brand=@brand,category=@category,spec=@spec,unit=@unit,description=@description,price=@price,stock=@stock,active=1`);

// ---------- Clientes ----------
export const getCustomer = wa => db.prepare("SELECT * FROM customers WHERE wa_from = ?").get(wa);
export function saveCustomer(wa, f) {
  db.prepare(`INSERT INTO customers (wa_from,name,city,province,address,lat,lng,source)
    VALUES (@wa_from,@name,@city,@province,@address,@lat,@lng,@source)
    ON CONFLICT(wa_from) DO UPDATE SET name=COALESCE(@name,name), city=COALESCE(@city,city), province=COALESCE(@province,province),
      address=COALESCE(@address,address), lat=COALESCE(@lat,lat), lng=COALESCE(@lng,lng), source=COALESCE(source,@source)`)
    .run({ wa_from: wa, name: null, city: null, province: null, address: null, lat: null, lng: null, source: null, ...f });
}
export const locationText = c => c ? [c.address, c.city, c.province].filter(Boolean).join(", ") : "";

// ---------- Vendedores por zona ----------
export const upsertRep = db.prepare(`INSERT INTO reps (phone,name,zones,is_default,active) VALUES (@phone,@name,@zones,@is_default,1)
  ON CONFLICT(phone) DO UPDATE SET name=@name,zones=@zones,is_default=@is_default,active=1`);
export const repPhones = () => db.prepare("SELECT phone FROM reps WHERE active = 1").all().map(r => r.phone);

let turn = 0;
export function pickRep(customer) {
  const reps = db.prepare("SELECT * FROM reps WHERE active = 1").all();
  if (!reps.length) return null;
  const place = [customer?.city, customer?.province, customer?.address].map(norm).filter(Boolean);
  const matches = place.length ? reps.filter(r =>
    String(r.zones ?? "").split(/[,;/]/).map(norm).filter(Boolean).some(z => place.some(p => p.includes(z) || z.includes(p)))) : [];
  if (matches.length) return matches[turn++ % matches.length];
  return reps.find(r => r.is_default) || reps[0]; // sin zona conocida: vendedor principal
}
