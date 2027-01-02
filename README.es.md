<!-- translated-from: README.md sha256:11652c709e1c -->
# Belegbaum

<!-- languages:start -->
[English](README.md) · [Deutsch](README.de.md) · **Español** · [Português (BR)](README.pt-BR.md)
<!-- languages:end -->

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/logo/belegbaum-logo-dark.svg">
    <img src="docs/media/logo/belegbaum-logo-light.svg" alt="Belegbaum" width="360">
  </picture>
  <br>
  <strong>Todos tus documentos en un solo árbol.</strong>
  <br>
  <a href="https://datlippi.github.io/belegbaum/en/">Página del proyecto (en inglés)</a> · <a href="https://datlippi.github.io/belegbaum/anleitungen/">Guías (en alemán)</a> · <a href="#inicio-rápido-con-docker">Inicio rápido</a>
</p>

<p align="center">
  <a href="https://github.com/DatLippi/belegbaum/releases"><img src="https://img.shields.io/github/v/release/DatLippi/belegbaum?style=flat-square&label=versi%C3%B3n" alt="Última versión"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/DatLippi/belegbaum?style=flat-square&label=licencia" alt="Licencia: MIT"></a>
  <a href="https://github.com/DatLippi/belegbaum/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/DatLippi/belegbaum/ci.yml?branch=main&style=flat-square&label=pruebas" alt="Estado de las pruebas"></a>
</p>

Belegbaum es un programa de facturación autoalojado para pequeñas empresas en Alemania. Crea presupuestos y facturas, envía
y recibe facturas electrónicas (XRechnung, ZUGFeRD/Factur-X), concilia pagos y envía recordatorios. Cada cambio en un
documento queda en un archivo de escritura única con una cadena de hashes. Funciona con Docker en tu propio ordenador o
servidor, sin suscripción, con licencia MIT.

<p align="center">
  <a href="docs/media/belegbaum-film.mp4"><img src="docs/media/belegbaum-film.gif" alt="Belegbaum: escribir una factura, enviarla como factura electrónica, conciliar el pago bancario; cada cambio queda en una cadena de hashes" width="800"></a>
</p>

**Beta.** Belegbaum no se ha probado en uso productivo continuado. **No** es un sistema de contabilidad completo y
no ofrece garantías legales ni fiscales. La interfaz está en alemán e inglés; la documentación de `docs/`, en alemán.

<p align="center">
  <img src="docs/media/dashboard.png" alt="Panel con ingresos, facturas abiertas y próximos pasos" width="49%">
  <img src="docs/media/invoice.png" alt="Factura con líneas, IVA y estado del pago" width="49%">
</p>

## Qué puede hacer Belegbaum

- **Presupuestos y facturas**: descuentos, modos de impuestos, notas de crédito, facturas de anticipo y finales, documentos
  recurrentes, aceptación en línea de presupuestos con firma, confirmaciones de pedido, albaranes sin precios, PDF con
  **GiroCode** (código QR que rellena la transferencia en la aplicación bancaria del cliente).
- **Facturas electrónicas**: salientes en XRechnung 3.0 y ZUGFeRD/Factur-X (PDF/A-3b, EN 16931), entrantes por subida de
  archivo o desde un buzón IMAP. El archivo original se archiva sin cambios.
- **Pagos**: manuales, parciales, a partir de extractos bancarios (CAMT.053 o CSV, con
  sugerencias de conciliación que indican su motivo) y en línea mediante
  Stripe o PayPal (**experimental**).
- **Cambio desde otro programa**: las facturas ya enviadas se importan por CSV con su número original y lo que ya se ha pagado.
  Las pendientes se pueden cobrar y reclamar, y los ingresos anteriores no se cuentan dos veces.
- **Reclamación de impagos** con niveles, cargos e intereses de demora.
- **Gastos y proveedores**, también recurrentes. Fotografía los recibos con el móvil o recógelos de un buzón; una lista muestra
  cuáles faltan. **Proyectos, tareas y registro de tiempo**, facturables.
- **Herramientas GoBD**: cadena de hashes, archivo de documentos de escritura única, bloqueo de períodos, comprobación de
  integridad, exportación de auditoría y una plantilla para la documentación del procedimiento.
- **Pequeñas empresas (§ 19 UStG)**, **descuento por pronto pago (Skonto)** con la corrección del IVA, **cifras para la declaración previa del IVA**
  (Umsatzsteuer-Voranmeldung), **resumen de ingresos y gastos por fecha de pago (EÜR)** según las líneas de los formularios
  oficiales, **registro de activos con amortización**, **libro de caja (Kassenbuch)** que recoge por sí solo los pagos en efectivo (no es una caja registradora, sin TSE) y **exportación DATEV** (todo en versión preliminar, no revisado por un asesor fiscal),
  CSV, generador de informes.
- **Tus datos son tuyos**: un botón reúne todo lo de una empresa en un archivo ZIP, con los documentos originales, todos los registros,
  sumas de comprobación y una página de resumen que se abre sin Belegbaum.
- **Portal de clientes**, varias empresas por instancia, roles y permisos por módulo, 2FA opcional, inicio de sesión con passkeys.
- **API REST** con especificación OpenAPI (`/docs`), tokens de API y webhooks.
- **Operación**: copia de seguridad y restauración desde la interfaz, registro de errores, métricas de Prometheus y un correo al administrador cuando falla una copia de seguridad, se detiene una tarea en segundo plano o se llena el disco.

## Qué no es Belegbaum

- **No es contabilidad financiera.** No hay contabilidad por partida doble, ni EÜR terminada (cuenta de resultados por
  criterio de caja), ni cuentas anuales, y no se envía nada a Hacienda. Las cifras de la declaración previa del IVA las introduces
  tú en ELSTER. Del resto se encarga un programa de contabilidad o la asesoría fiscal.
- **Sin PEPPOL**: las facturas electrónicas circulan por archivo, correo o buzón.
- **Ningún procedimiento certificado ni auditado**, véase [Aviso legal](#aviso-legal).

## Inicio rápido con Docker

Requisito: Docker con Compose.

```bash
git clone https://github.com/datlippi/belegbaum.git
cd belegbaum

# Pon tus propios valores. Sin un secreto fuerte el contenedor no arranca.
cat > .env <<EOF
BELEGBAUM_SECRET=$(openssl rand -hex 32)
PGPASSWORD=$(openssl rand -hex 24)
PGPASSWORD_APP=$(openssl rand -hex 24)
BELEGBAUM_SANDBOX_ONLY=1
EOF

docker compose up -d
```

Abre <http://127.0.0.1:3000> en el mismo equipo. La primera cuenta registrada pasa a ser la administradora de la instancia.

- **Desde otros dispositivos, iniciar sesión requiere HTTPS**: pon delante un proxy inverso con TLS o usa la configuración
  para un servidor que se describe más abajo.
- Si el puerto 3000 está ocupado, escribe `BELEGBAUM_HOST_PORT=3001` en el `.env`.
- `docker compose up -d --build` construye la imagen desde la carpeta en lugar de descargar la publicada.

## En tu propio servidor

Un solo comando configura el programa, HTTPS (Caddy) y una instancia vacía con tu propia dirección. Después creas la primera
cuenta en el navegador con el código de configuración que se muestra.

```bash
deploy/belegbaum-host setup rechnungen.example.org admin@example.org
```

La instancia no abre conexiones hacia el exterior. Para enviar facturas por correo desde Belegbaum, añade `--online`.

Requisitos, varias instancias y resolución de problemas: [`docs/selbst-hosten.md`](docs/selbst-hosten.md).

Synology, Unraid o Coolify: hay [plantillas con una guía en alemán](docs/nas-coolify.md). Están probadas con Docker
normal, no en los propios dispositivos.

## Sin Docker

Requisitos: Node.js 22.2 o superior, PostgreSQL 14 o superior.

```bash
npm install
cp .env.example .env          # rellena PGPASSWORD y BELEGBAUM_SECRET (openssl rand -hex 32)
# como administrador de PostgreSQL (p. ej. sudo -u postgres): crea el rol (pide el valor de PGPASSWORD) y la base de datos
createuser -P belegbaum && createdb -O belegbaum belegbaum
npm run seed                  # opcional: datos de demostración, acceso demo@example.org / demo1234
npm start                     # http://localhost:3000
```

La cuenta de demostración solo sirve para probar en local.

## Configuración, copias de seguridad, actualizaciones

Todos los ajustes son variables de entorno: [`.env.example`](.env.example) es la plantilla y la lista completa está en
[`docs/betrieb.md`](docs/betrieb.md#umgebungsvariablen). No cambies `BELEGBAUM_SECRET` después: cifra los datos de acceso
guardados. Establece `BELEGBAUM_REGISTRATION=closed` cuando ya existan todas las cuentas.

Las copias de seguridad se hacen de forma automática en Compose (cada 24 horas) o en *Settings → Backups*. Guarda una copia
cifrada en otro lugar: en tu propio servidor, `deploy/belegbaum-host offsite setup <lugar>` lo hace cada noche y prueba la restauración cada
semana.

```bash
git pull && docker compose pull belegbaum && docker compose up -d     # Docker Compose
git pull && deploy/belegbaum-host update                              # servidor propio
git pull && npm ci --omit=dev && npm run db:update                    # sin Docker: detén antes el servidor y arráncalo después
```

Una actualización comprueba la cadena, crea una copia de seguridad, migra y demuestra que todos los eslabones anteriores no
han cambiado. Si falla la comprobación previa, la base de datos queda como estaba. Detalles y vuelta atrás:
[`docs/betrieb.md`](docs/betrieb.md#updates).

## Estado del proyecto

- Belegbaum lo desarrolla una sola persona con ayuda de herramientas de IA. Se agradecen los comentarios del uso real:
  [abre una incidencia](https://github.com/DatLippi/belegbaum/issues).
- Las pruebas unitarias, de base de datos, HTTP y de interfaz se ejecutan en CI. Allí las facturas electrónicas se validan con
  las reglas oficiales y la instalación se prueba en un sistema vacío.
- **Stripe y PayPal son experimentales**: probados con respuestas simuladas de los proveedores, no validados con cuentas
  reales. Lee antes [`docs/zahlungen.md`](docs/zahlungen.md) y mantén `BELEGBAUM_SANDBOX_ONLY=1`.
- El tratamiento fiscal de las facturas de anticipo no ha sido aprobado por una asesoría fiscal.

Cambios: [`CHANGELOG.md`](CHANGELOG.md). Puntos abiertos: [`ROADMAP.md`](ROADMAP.md).

## Aviso legal

Belegbaum es software, no asesoramiento fiscal ni jurídico.

- **No existe ningún certificado, ninguna certificación ni ninguna auditoría** por parte de asesores fiscales,
  auditores o la administración tributaria. Nadie garantiza que los documentos, las facturas electrónicas, las
  exportaciones DATEV o el archivo cumplan la GoBD, la UStG u otras normas.
- Las obligaciones derivadas de GoBD, AO, HGB y UStG corresponden a quien opera y utiliza Belegbaum. Entre ellas figuran
  una **documentación propia del procedimiento**, un sistema de control interno, la conservación y el acceso a los datos
  en las inspecciones. [`docs/GoBD-Verfahrensdokumentation.md`](docs/GoBD-Verfahrensdokumentation.md) es solo una
  plantilla para rellenar.
- La cadena de hashes y los disparadores WORM dificultan la manipulación, pero no la excluyen: quien tenga derechos de
  administrador sobre la base de datos puede eludirlos.
- Antes del uso productivo, aclara con tu propia asesoría fiscal si el procedimiento es adecuado para tu negocio.
- El software se proporciona sin garantía (véase la licencia).

## Documentación

| Archivo | Contenido |
|---|---|
| [`docs/tutorial.md`](docs/tutorial.md) | Guía de uso en once capítulos con capturas |
| [`docs/anleitungen/`](docs/anleitungen/README.md) | Guías en alemán: factura electrónica sin suscripción, abrir una XRechnung, pequeñas empresas (§ 19 UStG) y sus límites de facturación, facturas impagadas, cambiar de programa de facturación, comparación con Lexware Office, sevdesk, Papierkram y FastBill, abrir un extracto bancario CAMT.053 |
| [`docs/selbst-hosten.md`](docs/selbst-hosten.md), [`docs/betrieb.md`](docs/betrieb.md) | Configurar un servidor; operación, ajustes, copias de seguridad, actualizaciones, límites |
| [`docs/api.md`](docs/api.md) | API REST |
| [`docs/architektur.md`](docs/architektur.md), [`docs/adr/`](docs/adr/README.md) | Estructura y decisiones de arquitectura |
| [`CONTRIBUTING.md`](CONTRIBUTING.md), [`AGENTS.md`](AGENTS.md) | Contribuir: proceso, pruebas, reglas |
| [`SECURITY.md`](SECURITY.md) | Notificar vulnerabilidades de seguridad |

## Licencia

[MIT](LICENSE), © The Belegbaum Authors. Componentes de terceros incluidos: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
