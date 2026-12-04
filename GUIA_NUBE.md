# Bot de Zuten Industrial en la nube (GitHub + Railway)

Resultado: el bot funciona 24 horas sin tu PC y otras personas pueden entrar a configurarlo con su propio acceso.

## A. Subir los archivos a GitHub (sin terminal)
1. Crea una cuenta en github.com (gratis).
2. Arriba a la derecha: **+ > New repository**. Nombre: `bot-zuten`. Marca **Private**. Presiona **Create repository**.
3. En la pagina del repositorio presiona **uploading an existing file**.
4. Arrastra TODOS los archivos de la carpeta descomprimida (server.js, db.js, import.js, pdf.js, package.json, catalogo_bot.xlsx, etc.). NO subas ningun archivo `.env`.
5. Abajo presiona **Commit changes**.

## B. Crear el servicio en Railway
1. Entra a railway.com e inicia sesion con **GitHub**.
2. **New Project > Deploy from GitHub repo** y elige `bot-zuten`.
3. Railway tiene costo mensual bajo; revisa el precio actual en railway.com/pricing y agrega un metodo de pago si te lo pide.

## C. Variables
1. Abre el servicio > pestana **Variables**.
2. Agrega cada variable de `variables.txt` (usa **Raw Editor** para pegarlas todas juntas).
3. Por ahora, en WHATSAPP_TOKEN pon el token temporal; lo cambias en el paso F.

## D. Disco persistente (para no perder clientes ni cotizaciones)
1. En el proyecto: clic derecho en el lienzo > **Volume** (o servicio > Settings > Volumes).
2. Conectalo al servicio con **Mount path** = `/data`.

## E. Direccion publica y webhook
1. Servicio > **Settings > Networking > Generate Domain**. Te da `https://algo.up.railway.app`.
2. Abrela en el navegador: debe decir **Bot activo**.
3. Meta > tu app > WhatsApp > Configuracion: **URL de devolucion de llamada** = esa direccion + `/webhook`; **Token de verificacion** = `Zuten.2026`. **Verificar y guardar**. Suscribete a **messages**.

## F. Token permanente de WhatsApp (obligatorio; el temporal dura 24 h)
1. business.facebook.com/settings > **Usuarios > Usuarios del sistema > Agregar** (rol Administrador).
2. **Asignar activos**: la app Zutencorp (control total) y la cuenta de WhatsApp (control total).
3. **Generar token**: elige la app y marca `whatsapp_business_messaging` y `whatsapp_business_management`, sin vencimiento.
4. Copialo en la variable WHATSAPP_TOKEN de Railway (el servicio se reinicia solo).

## G. Firma de Meta (seguridad)
Meta > tu app > Configuracion de la app > Basica > **Clave secreta** (Mostrar). Pegala en la variable APP_SECRET.

## H. Dar acceso a otras personas
- **Codigo:** GitHub > repositorio > Settings > Collaborators > Add people.
- **Servidor/variables:** Railway > Project Settings > Members > Invite. Ven las claves: invita solo gente de confianza.
- **WhatsApp/Meta:** business.facebook.com/settings > Usuarios > Personas > Agregar.
- Nunca compartas claves por chat o correo.

## I. Actualizar el catalogo
En GitHub: repositorio > **Add file > Upload files**, sube el nuevo `catalogo_bot.xlsx` con el mismo nombre y confirma. Railway redespliega solo y recarga productos y vendedores.

## J. Probar
1. Roalbis escribe "hola" al numero de prueba +1 (555) 150-6416.
2. Tu escribes desde tu telefono: producto con precio, ciudad, cotizacion en PDF, y pedir un agente.
3. Si algo falla: Railway > Deployments > View logs.

## K. Productos desde Directus / Dynamics NAV (api.zutenindustrial.com)
Cuando TI entregue el token de solo lectura (ver `PARA_TI_DIRECTUS.md`):
1. Railway > Variables: agrega DIRECTUS_URL, DIRECTUS_TOKEN, DIRECTUS_COLLECTION, SYNC_MINUTES y ADMIN_KEY.
2. El bot deja de usar el Excel para productos (el Excel solo se sigue usando para la hoja Vendedores) y sincroniza el catalogo cada 15 minutos.
3. Antes de cotizar, el bot consulta en vivo el precio y la existencia de ese producto.
4. Comprueba en Railway > Deployments > View logs: debe decir `Sync Directus: N productos`. Si dice ERROR, el mensaje indica la causa.
5. Para forzar una sincronizacion: abre `https://TU-DOMINIO/admin/sync?key=TU_ADMIN_KEY`.
