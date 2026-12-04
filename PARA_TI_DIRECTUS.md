# Para TI: conectar el bot de WhatsApp con Directus (Dynamics NAV 2016)

El bot lee el catalogo desde Directus en **modo solo lectura**. No escribe nada y no necesita costos.

## 1. Crear acceso de solo lectura
1. Directus > Settings > **Access Policies / Roles**: crea un rol `bot-lectura`.
2. Permisos: **solo Read** sobre la coleccion de productos. En "Field Permissions" deja unicamente:
   numero/codigo, descripcion, unidad de medida base, precio de venta, inventario, bloqueado, tipo, categoria, grupo.
   **No incluyas costo unitario, costo ajustado ni proveedores.**
3. Crea un usuario `bot` con ese rol y genera su **Static Token** (User > Token).

## 2. Datos que necesitamos (entregalos directo en Railway, no por chat ni correo)
- URL: `https://api.zutenindustrial.com`
- Nombre **exacto** de la coleccion de productos
- El token estatico
- Si los nombres de campo son raros, dinos cuales son SKU, descripcion, precio, inventario y unidad

## 3. Prueba rapida (desde cualquier terminal)
```
curl -H "Authorization: Bearer TOKEN" "https://api.zutenindustrial.com/items/COLECCION?limit=2"
```
Debe devolver 2 productos en JSON. Si da 401/403: token o permisos. Si no conecta: el servidor debe ser accesible por HTTPS desde internet (el bot corre en Railway, fuera de la red de la empresa).

## 4. Como usa el bot el servicio
- Sincroniza todo el catalogo cada 15 minutos (paginas de 100 filas) y lo guarda en su cache.
- Antes de cotizar consulta 1 producto por su codigo para tener precio y existencia exactos.
- Omite productos bloqueados y servicios. Precio 0 = el bot no cotiza y lo pasa al representante.
- Existencia negativa se toma como 0.
- Uso bajo: unas 400 filas cada 15 min y consultas puntuales.

## 5. Verificar
`npm run directus:check` muestra los campos detectados y 3 productos de ejemplo tal como los vera el bot.
