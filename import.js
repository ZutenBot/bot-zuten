// Uso: node import.js productos.xlsx [--replace]
//  Hoja 1 (o "Productos"): SKU, Producto, Categoria, Medida, Unidad, Precio, Stock, Marca
//  Hoja "Vendedores" (opcional): Nombre, Telefono, Zonas (ciudades/provincias separadas por coma)
//  --replace: desactiva los productos que no esten en el archivo
import XLSX from "xlsx";
import { db, tx, norm, normalizePhone, upsertProduct, upsertRep } from "./db.js";

const file = process.argv[2] || "productos.xlsx";
const replace = process.argv.includes("--replace");
const wb = XLSX.readFile(file);

const ALIAS = {
  sku: ["sku", "codigo", "cod", "ref", "nº", "no", "n°", "numero"],
  name: ["producto", "nombre", "descripcion", "articulo", "item", "name"],
  category: ["categoria", "familia", "linea", "cod. categoria producto"],
  spec: ["medida", "especificacion", "diametro", "calibre", "dimension", "medidas"],
  unit: ["unidad", "um", "unit", "unidad de venta", "unidad medida base"],
  price: ["precio", "precio unidad", "precio rd", "precio rd$", "price", "precio venta"],
  stock: ["stock", "existencia", "inventario", "disponible", "cantidad"],
  brand: ["marca", "brand"],
  description: ["notas", "detalle", "observaciones"],
  group: ["cod. grupo producto", "grupo"],
  blocked: ["bloqueado"],
  kind: ["tipo"],
};
const num = v => Number(String(v).replace(/[^0-9.]/g, "")) || 0;
function rows(ws) {
  return XLSX.utils.sheet_to_json(ws, { defval: "" }).map(r => {
    const m = Object.fromEntries(Object.entries(r).map(([k, v]) => [norm(k), v]));
    const pick = f => { for (const a of ALIAS[f] ?? [f]) if (m[a] !== undefined && String(m[a]).trim() !== "") return String(m[a]).trim(); return ""; };
    return { m, pick };
  });
}

const repSheet = wb.SheetNames.find(n => /vendedor|represent/i.test(n));
const prodSheet = wb.SheetNames.find(n => n !== repSheet && !/instruc|leeme|ayuda/i.test(n)) || wb.SheetNames[0];

const skipProducts = !!process.env.DIRECTUS_URL; // con Directus, el catalogo viene de ahi
// Productos
const seen = [];
let n = 0, skipped = 0, skippedErp = 0, noPrice = 0;
tx(() => {
  for (const { m, pick } of skipProducts ? [] : rows(wb.Sheets[prodSheet])) {
    const name = pick("name");
    if (!name) { skipped++; continue; }
    // Exportacion de sistema: omitir bloqueados y servicios (los costos NUNCA se leen)
    if (norm(pick("blocked")) === "si" || /servicio/.test(norm(pick("kind")))) { skippedErp++; continue; }
    const sku = pick("sku") || norm(name).replace(/[^a-z0-9]+/g, "-").slice(0, 40);
    const hasStockCol = ALIAS.stock.some(a => a in m);
    upsertProduct.run({
      sku, name, brand: pick("brand") || null, category: pick("category") || null, spec: pick("spec") || null,
      unit: pick("unit") || "unidad", description: pick("group") || pick("description") || null, price: num(pick("price")),
      stock: hasStockCol && pick("stock") !== "" ? Math.max(0, Math.floor(Number(pick("stock")) || 0)) : 999999, // sin columna de stock = siempre disponible
    });
    if (!num(pick("price"))) noPrice++;
    seen.push(sku); n++;
  }
  if (replace && seen.length) {
    const ph = seen.map(() => "?").join(",");
    db.prepare(`UPDATE products SET active = 0 WHERE sku NOT IN (${ph})`).run(...seen);
  }
});
if (skippedErp) console.log(`Omitidos por estar bloqueados o ser servicios: ${skippedErp}`);
if (noPrice) console.log(`ATENCION: ${noPrice} productos sin precio (el bot los derivara al vendedor en vez de cotizar)`);
if (skipProducts) console.log("Directus activo: productos NO se importan del Excel (solo vendedores)");
else console.log(`Productos importados/actualizados: ${n}${skipped ? ` (filas sin nombre omitidas: ${skipped})` : ""}${replace ? " [modo --replace]" : ""}`);

// Vendedores
if (repSheet) {
  let r = 0;
  const hadDefault = db.prepare("SELECT 1 FROM reps WHERE is_default = 1 AND active = 1").get();
  tx(() => {
    for (const { pick } of rows(wb.Sheets[repSheet])) {
      const phone = normalizePhone(pick("telefono") || pick("whatsapp") || pick("celular"));
      if (!phone) continue;
      upsertRep.run({ phone, name: pick("nombre") || "Vendedor", zones: pick("zonas") || pick("zona") || "", is_default: !hadDefault && r === 0 ? 1 : 0 });
      r++;
    }
  });
  console.log(`Vendedores cargados: ${r}`);
}
