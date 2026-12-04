import PDFDocument from "pdfkit";

const money = n => "RD$ " + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function quotePdf(q, { store, contact, taxRate = 0, note = "" }) {
  return new Promise(resolve => {
    const d = new PDFDocument({ margin: 50, size: "LETTER" });
    const bufs = [];
    d.on("data", b => bufs.push(b));
    d.on("end", () => resolve(Buffer.concat(bufs)));

    d.fontSize(20).text(store);
    d.fontSize(9).fillColor("#555").text(contact || "").fillColor("#000");
    d.moveDown().fontSize(16).text("COTIZACION " + q.id);
    d.fontSize(10).text("Fecha: " + new Date().toLocaleDateString("es-DO"));
    d.text("Cliente: " + q.customer);
    if (q.rnc) d.text("RNC: " + q.rnc);
    if (q.phone) d.text("Telefono: " + q.phone);
    if (q.location) d.text("Ubicacion: " + q.location);
    d.moveDown();

    const x = [50, 105, 325, 390, 468];
    let y = d.y;
    d.font("Helvetica-Bold").fontSize(9);
    [["SKU", 50], ["Descripcion", 215], ["Cant.", 62], ["Precio", 74], ["Subtotal", 94]].forEach(([h, w], i) => d.text(h, x[i], y, { width: w }));
    d.moveTo(50, y + 14).lineTo(562, y + 14).stroke();
    d.font("Helvetica");
    y += 20;
    for (const l of q.lines) {
      if (y > 690) { d.addPage(); y = 50; }
      const desc = l.spec ? `${l.name} - ${l.spec}` : l.name;
      const h = d.heightOfString(desc, { width: 215 });
      d.text(l.sku, x[0], y, { width: 52 });
      d.text(desc, x[1], y, { width: 215 });
      d.text(`${l.qty} ${l.unit || ""}`.trim(), x[2], y, { width: 62 });
      d.text(money(l.unit_price), x[3], y, { width: 74 });
      d.text(money(l.subtotal), x[4], y, { width: 94 });
      y += Math.max(h, 12) + 6;
    }
    d.moveTo(50, y).lineTo(562, y).stroke();
    y += 8;
    const tax = q.total * taxRate;
    d.text("Subtotal:", 390, y, { width: 75 }).text(money(q.total), 468, y, { width: 94 });
    if (taxRate > 0) { y += 14; d.text(`Impuesto (${taxRate * 100}%):`, 390, y, { width: 78 }).text(money(tax), 468, y, { width: 94 }); }
    y += 16;
    d.font("Helvetica-Bold").fontSize(11).text("TOTAL:", 390, y, { width: 75 }).text(money(q.total + tax), 468, y, { width: 94 });
    d.font("Helvetica").fontSize(8).fillColor("#555")
      .text((note ? note + " " : "") + "Cotizacion valida por 7 dias.", 50, 740, { width: 512 });
    d.end();
  });
}
