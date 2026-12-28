<!-- translated-from: README.md sha256:04b89950a2a0 -->
# Belegbaum

<!-- languages:start -->
[English](README.md) · [Deutsch](README.de.md) · **Español** · [Português (BR)](README.pt-BR.md)
<!-- languages:end -->

<p align="center">
  <a href="docs/media/belegbaum-film.mp4"><img src="docs/media/belegbaum-film.gif" alt="Belegbaum: escribir una factura, enviarla como factura electrónica, conciliar el pago bancario; cada cambio queda en una cadena de hashes" width="800"></a>
</p>

<!-- readme-ai:badges:start -->
<img src="https://img.shields.io/badge/Express-000000.svg?style=flat-square&logo=Express&logoColor=white" alt="Express">
<img src="https://img.shields.io/badge/JSON-000000.svg?style=flat-square&logo=JSON&logoColor=white" alt="JSON">
<img src="https://img.shields.io/badge/npm-CB3837.svg?style=flat-square&logo=npm&logoColor=white" alt="npm">
<img src="https://img.shields.io/badge/.ENV-ECD53F.svg?style=flat-square&logo=dotenv&logoColor=black" alt=".ENV">
<img src="https://img.shields.io/badge/JavaScript-F7DF1E.svg?style=flat-square&logo=JavaScript&logoColor=black" alt="JavaScript">
<img src="https://img.shields.io/badge/GNU%20Bash-4EAA25.svg?style=flat-square&logo=GNU-Bash&logoColor=white" alt="GNU%20Bash">
<img src="https://img.shields.io/badge/Docker-2496ED.svg?style=flat-square&logo=Docker&logoColor=white" alt="Docker">
<!-- readme-ai:badges:end -->

Belegbaum es una aplicación de facturación autoalojada para pequeñas empresas en Alemania. Cubre presupuestos,
facturas, pagos, gastos, reclamación de impagos, un portal de clientes, una API REST y varias empresas (inquilinos) por
instancia, y envía y recibe facturas electrónicas (XRechnung, ZUGFeRD/Factur-X). Cada cambio en un documento se archiva
en un archivo de escritura única con una cadena de hashes en PostgreSQL. Belegbaum **no** es un sistema de contabilidad
completo y no ofrece garantías legales ni fiscales. La documentación de `docs/` está escrita en alemán. Licencia: MIT.

---

Belegbaum es un **programa de facturación** autoalojado para pequeñas empresas en Alemania: Node.js y Express en el
backend, PostgreSQL como base de datos y una interfaz web sin paso de compilación.

## Qué puede hacer Belegbaum

- **Presupuestos y facturas**: líneas, descuentos, modos de impuestos, notas de crédito, facturas proforma, facturas de
  anticipo y finales, documentos recurrentes, aceptación en línea de presupuestos con firma, salida en PDF.
- **Pagos**: manuales, pagos parciales, movimientos bancarios (importación CSV con conciliación) y en línea mediante
  Stripe o PayPal (**experimental**, véase [Estado del proyecto](#estado-del-proyecto)).
- **Gastos**, incluidos los gastos recurrentes y los proveedores.
- **Reclamación de impagos** con niveles, cargos e intereses de demora calculados.
- **Proyectos, tareas y registro de tiempo**, facturables en las facturas.
- **Facturas electrónicas**:
  - salientes en XRechnung 3.0 (UBL) y, bajo petición, ZUGFeRD/Factur-X como PDF/A-3b en el perfil EN 16931,
  - entrantes por subida de archivo o desde un buzón IMAP; el archivo original se archiva sin cambios.
- **Pequeñas empresas (§ 19 UStG)**: un ajuste por empresa para documentos sin IVA, con la nota de exención en el PDF y en
  la factura electrónica (versión preliminar, no revisada por un asesor fiscal).
- **Herramientas GoBD**: cadena de hashes sobre todas las operaciones registradas, archivo de documentos WORM con un
  PDF por versión, bloqueo de períodos, comprobación de integridad, exportación de auditoría y una plantilla para la
  documentación del procedimiento.
- **Exportaciones**: lote de asientos DATEV, CSV, informes con un generador de informes.
- **Portal de clientes** con inicio de sesión propio (2FA opcional) y enlaces públicos a los documentos.
- **Varias empresas por instancia** con equipo, roles y permisos por módulo.
- **API REST** con especificación OpenAPI (`/api/openapi.json`, visible en `/docs`), tokens de API con permisos
  restringidos y webhooks.
- **Operación**: copias de seguridad con restauración desde la interfaz, registro de errores, métricas de Prometheus.
- Interfaz, documentos y portal en **alemán e inglés**; dos aspectos por usuario: **Leitsystem** (el predeterminado,
  cada área con su propio color) y **Klassisch** (clásico).

## Qué no es Belegbaum

- **No es contabilidad financiera.** No hay contabilidad por partida doble, ni plan de cuentas, ni EÜR (cuenta de
  resultados por criterio de caja), ni declaración previa del IVA, ni cuentas anuales. Ese trabajo lo hace un programa
  de contabilidad o la asesoría fiscal, por ejemplo con la exportación DATEV.
- **Sin PEPPOL**: las facturas electrónicas circulan por archivo, correo o buzón.
- **Ningún procedimiento certificado ni auditado**, véase [Aviso legal](#aviso-legal).

## En tu propio servidor

Para operar en internet con una dirección propia y HTTPS, un solo comando lo configura todo: el programa, una entrada
HTTPS (Caddy) y una instancia vacía. Después creas la primera cuenta en el navegador con el código de configuración que
se muestra.

```bash
deploy/belegbaum-host setup rechnungen.example.org admin@example.org
```

Varias instancias separadas en un servidor, copia de seguridad, actualización y resolución de problemas:
[`docs/selbst-hosten.md`](docs/selbst-hosten.md).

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

docker compose up -d --build
```

Después, Belegbaum está disponible en <http://127.0.0.1:3000>. La primera cuenta registrada pasa a ser la
administradora de la instancia.

- La base de datos (`postgres:16-alpine`) no tiene ningún puerto hacia el exterior; la aplicación solo escucha en
  `127.0.0.1`. Si el puerto 3000 está ocupado, escribe `BELEGBAUM_HOST_PORT=3001` en el `.env`.
- Los adjuntos y las copias de seguridad están en el volumen `<proyecto>_belegbaum-data`, la base de datos en
  `<proyecto>_belegbaum-pgdata`. `<proyecto>` es el nombre del proyecto de Compose, por defecto el nombre de la carpeta
  (aquí `belegbaum`).
- La aplicación se conecta a la base de datos con un rol propio, `belegbaum_app`, sin derechos de superusuario. Se crea
  en el primer arranque (`PGPASSWORD_APP`); `PGPASSWORD` queda en manos de quien administra la base de datos. Una
  instalación anterior a 2026-12 se migra como se describe en [`docs/betrieb.md`](docs/betrieb.md#datenbank).
- Para operar en internet hace falta delante un proxy inverso con TLS. Lista de comprobación:
  [`docs/betrieb.md`](docs/betrieb.md).

## Inicio rápido sin Docker

Requisitos: Node.js 22 o superior, PostgreSQL 14 o superior.

```bash
npm install
cp .env.example .env          # rellena PGPASSWORD y BELEGBAUM_SECRET
# como administrador de PostgreSQL (p. ej. sudo -u postgres): crea el rol (pide la contraseña de PGPASSWORD) y la base de datos
createuser -P belegbaum && createdb -O belegbaum belegbaum
npm run seed                  # opcional: datos de demostración (--force restablece una base solo con la demo)
npm start                     # http://localhost:3000
```

Al arrancar, Belegbaum crea el esquema. Las migraciones pendientes de una base de datos existente se aplican al
arrancar mediante el procedimiento de actualización (comprobación, copia de seguridad, prueba de la cadena, véase más
abajo). Con datos de demostración, el acceso es `demo@example.org` / `demo1234`; esta cuenta solo está pensada para
probar en local, y `npm run seed` se niega a ejecutarse con `NODE_ENV=production`.

`BELEGBAUM_SECRET` está vacío en `.env.example`; establece un valor propio (`openssl rand -hex 32`). Con
`NODE_ENV=production`, el servidor solo arranca con un valor aleatorio de al menos 32 caracteres.

## Configuración

Todos los ajustes provienen de variables de entorno. [`.env.example`](.env.example) es la plantilla comentada; la lista
completa con los valores predeterminados está en [`docs/betrieb.md`](docs/betrieb.md#umgebungsvariablen). Importantes
para la operación:

| Variable | Finalidad |
|---|---|
| `BELEGBAUM_SECRET` | Firma las sesiones y cifra los datos de acceso guardados. Valor aleatorio largo; no lo cambies después |
| `NODE_ENV=production` | Exige el secreto, cookies seguras y HSTS (ya establecido en la imagen de Docker) |
| `BELEGBAUM_PUBLIC_URL` | Dirección HTTPS pública para los enlaces en correos y para los proveedores de pago |
| `BELEGBAUM_TRUST_PROXY=1` | Establécelo solo detrás de un proxy inverso |
| `BELEGBAUM_REGISTRATION=closed` | Cierra el autorregistro cuando ya se hayan creado todas las cuentas |
| `BELEGBAUM_ADMIN_EMAILS` | Quién puede gestionar las copias de seguridad y la supervisión. Incluye tu propia dirección; si no, la primera cuenta pierde sus derechos de administración |
| `BELEGBAUM_SMTP_HOST` y `_PORT`, `_USER`, `_PASS`, `_FROM` | Servidor de correo de la instancia para los correos del sistema: confirmación de la dirección de correo, invitaciones al equipo que el correo de la empresa no pudo entregar, contraseña olvidada. Funciona también con `BELEGBAUM_OFFLINE=1`; sin él, la contraseña olvidada está desactivada |
| `BELEGBAUM_SANDBOX_ONLY=1` | Permite solo accesos de prueba en Stripe y PayPal |
| `BELEGBAUM_BIND`, `BELEGBAUM_HOST_PORT` | Solo Docker Compose: dirección y puerto en el host (por defecto `127.0.0.1:3000`) |

## Pruebas

```bash
npm run check                 # comprobación de TypeScript (checkJs), ESLint y control de idioma
npm test                      # pruebas unitarias
npm run test:integration      # con PostgreSQL local: pruebas de base de datos y HTTP
npm run smoke                 # prueba rápida de la API contra un servidor en marcha con datos de demostración
npm run test:ui               # prueba rápida de la interfaz en jsdom
npm run validate:einvoice     # facturas electrónicas contra XSD, Schematron, PDF/A-3 (Java 11+)
```

Más información en [`AGENTS.md`](AGENTS.md) y [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Copias de seguridad y actualizaciones

- Las **copias de seguridad** se crean en *Settings → Backups* o de forma automática
  (`BELEGBAUM_BACKUP_INTERVAL_H`, cada 24 horas en Compose). Una copia de seguridad es un `tar.gz` formado por
  `pg_dump`, adjuntos y un manifiesto. Contiene todas las empresas de la instancia y conviene guardarla además cifrada
  en otro lugar.
- La **restauración** siempre reemplaza toda la instancia y crea antes una copia de seguridad de seguridad.
- **Actualización**: un solo comando. En el propio servidor: `git pull && deploy/belegbaum-host update`. Con Docker
  Compose: `git pull && BELEGBAUM_BUILD=$(git rev-parse --short HEAD) docker compose up -d --build` (el procedimiento se
  ejecuta al arrancar; salida con `docker compose logs belegbaum`; el identificador de compilación registra la versión
  del programa en el registro de actualizaciones). En otro caso: detén el servidor,
  `git pull && npm ci --omit=dev && npm run db:update` y arráncalo. El procedimiento comprueba la cadena y el archivo de
  documentos de cada empresa, crea una copia de seguridad, migra, demuestra que todos los eslabones anteriores de la
  cadena no han cambiado y registra la actualización en la cadena. Demuestra que se conservan usuarios, empresas y
  documentos («Bestand erhalten: 3 Benutzer, 1 Firma, …», salida propia del programa). Si falla la comprobación previa,
  la base de datos queda sin cambios.
- **Mantenimiento**: `npm run db:check` o `deploy/belegbaum-host check` comprueba la base de datos, la protección
  contra escritura y la cadena de pruebas sin cambiar nada; `seal` registra el último hash de la cadena de cada
  empresa para guardarlo externamente.

Detalles: [`docs/betrieb.md`](docs/betrieb.md).

## Estado del proyecto

- **Versión 0.9 (beta):** el abanico de funciones es amplio, pero aún falta la prueba en la práctica. Se agradecen los
  comentarios del uso real.
- Belegbaum lo desarrolla una sola persona con ayuda de herramientas de IA.
- Las pruebas unitarias, de base de datos, HTTP y de interfaz se ejecutan en CI; allí las facturas electrónicas se
  validan con las reglas oficiales.
- Belegbaum **no se ha probado en uso productivo continuado**.
- La conexión con **Stripe y PayPal es experimental**: está probada con respuestas simuladas de los proveedores, pero no
  validada con cuentas reales. Antes de probarla, lee [`docs/zahlungen.md`](docs/zahlungen.md) y mantén establecido
  `BELEGBAUM_SANDBOX_ONLY=1`.
- El tratamiento fiscal de las facturas de anticipo no ha sido aprobado por una asesoría fiscal.

Puntos abiertos: [`ROADMAP.md`](ROADMAP.md). Una aplicación complementaria para dispositivos móviles está en
desarrollo; no forma parte de este repositorio.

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
| [`docs/tutorial.md`](docs/tutorial.md) | Guía paso a paso en once capítulos con capturas, el mismo recorrido que el tutorial de la aplicación (en alemán) |
| [`docs/architektur.md`](docs/architektur.md) | Estructura, ruta de las solicitudes, mecanismos, base de datos, resolución de problemas |
| [`docs/api.md`](docs/api.md) | API REST: inicio de sesión, tokens, permisos, rutas, convenciones |
| [`docs/selbst-hosten.md`](docs/selbst-hosten.md) | Servidor propio con `deploy/belegbaum-host`: configuración, instancias, copia de seguridad, actualización |
| [`docs/betrieb.md`](docs/betrieb.md) | Operación productiva: lista de comprobación, proxy, rol de base de datos, secreto, copia de seguridad, actualizaciones, límites |
| [`docs/zahlungen.md`](docs/zahlungen.md) | Stripe y PayPal en modo de prueba (experimental) |
| [`docs/GoBD-Verfahrensdokumentation.md`](docs/GoBD-Verfahrensdokumentation.md) | Plantilla de la documentación del procedimiento |
| [`docs/adr/`](docs/adr/README.md) | Decisiones de arquitectura |
| [`ROADMAP.md`](ROADMAP.md) | Puntos abiertos |
| [`CHANGELOG.md`](CHANGELOG.md) | Cambios relevantes |
| [`AGENTS.md`](AGENTS.md) | Reglas para colaboradores y agentes de IA |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Contribuir: proceso, pruebas, estilo |
| [`SECURITY.md`](SECURITY.md) | Notificar vulnerabilidades de seguridad |

## Estado

Estado: 2026-12-09 · activo (versión 0.9, beta)

Ejecutar: `docker compose up -d --build` (antes, configura el `.env` como en el [inicio rápido](#inicio-rápido-con-docker))

Comprobado: 2026-12-09 – `npm run check && npm test`

Cambios: [`CHANGELOG.md`](CHANGELOG.md).

Abierto: [`ROADMAP.md`](ROADMAP.md) y el gestor de incidencias (lista de los mantenedores: `offen liste --projekt belegbaum`)

## Licencia

[MIT](LICENSE), © The Belegbaum Authors. Notas sobre los componentes de terceros incluidos:
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## Estructura del proyecto

<!-- readme-ai:struktur:start -->
<details><summary>Estructura del proyecto</summary>

```sh
└── belegbaum/
    ├── .github
    │   ├── ISSUE_TEMPLATE
    │   ├── PULL_REQUEST_TEMPLATE.md
    │   ├── dependabot.yml
    │   └── workflows
    ├── AGENTS.md
    ├── CHANGELOG.md
    ├── CONTRIBUTING.md
    ├── DESIGN.md
    ├── Dockerfile
    ├── LICENSE
    ├── PRODUCT.md
    ├── README.de.md
    ├── README.es.md
    ├── README.md
    ├── README.pt-BR.md
    ├── ROADMAP.md
    ├── SECURITY.md
    ├── THIRD_PARTY_NOTICES.md
    ├── deploy
    │   ├── belegbaum-host
    │   ├── instance.compose.yml
    │   ├── instance.mail.compose.yml
    │   └── proxy.compose.yml
    ├── docker-compose.yml
    ├── docs
    │   ├── GoBD-Verfahrensdokumentation.md
    │   ├── adr
    │   ├── api.md
    │   ├── architektur.md
    │   ├── berichte
    │   ├── betrieb.md
    │   ├── media
    │   ├── onboarding-konzept.md
    │   ├── selbst-hosten.md
    │   ├── tutorial.md
    │   └── zahlungen.md
    ├── eslint.config.js
    ├── floorplan
    │   ├── .gitignore
    │   ├── architecture.json
    │   ├── descriptions
    │   ├── graph.json
    │   ├── index.html
    │   ├── page-safety.mjs
    │   ├── query.mjs
    │   ├── recent-work.json
    │   └── serve.mjs
    ├── package-lock.json
    ├── package.json
    ├── public
    │   ├── css
    │   ├── docs.html
    │   ├── fonts
    │   ├── img
    │   ├── index.html
    │   ├── js
    │   └── vendor
    ├── scripts
    │   ├── clean-map.mjs
    │   ├── create-account.js
    │   ├── db-app-role.sql
    │   ├── docker-db-init.sh
    │   ├── docker-start.sh
    │   ├── einvoice-samples.js
    │   ├── i18n-check.mjs
    │   ├── karte-saeubern.mjs
    │   ├── konto-anlegen.js
    │   ├── language-check
    │   ├── loadtest.mjs
    │   ├── maintenance.js
    │   ├── perf-seed.js
    │   ├── readme-bereiche
    │   ├── readme_bereiche.py
    │   ├── readme_sprachen.py
    │   ├── reset-2fa.js
    │   ├── restart.sh
    │   ├── security-review
    │   ├── smoke.sh
    │   ├── sql-profile.js
    │   ├── test-db.sh
    │   ├── ui-smoke.mjs
    │   ├── validate-einvoice.sh
    │   └── wartung.js
    ├── src
    │   ├── accountVerify.js
    │   ├── appSessions.js
    │   ├── archive.js
    │   ├── auth.js
    │   ├── backup.js
    │   ├── commonPasswords.js
    │   ├── concurrency.js
    │   ├── csv.js
    │   ├── datev.js
    │   ├── db.js
    │   ├── documents.js
    │   ├── dunning.js
    │   ├── einvoiceImport.js
    │   ├── einvoiceInbox.js
    │   ├── envAliases.js
    │   ├── errorHandler.js
    │   ├── errorMessages.js
    │   ├── expenseEinvoice.js
    │   ├── exports.js
    │   ├── feedback.js
    │   ├── fonts
    │   ├── gatewayConfig.js
    │   ├── http.js
    │   ├── i18n.js
    │   ├── importer.js
    │   ├── integrations
    │   ├── locales
    │   ├── mailer.js
    │   ├── maintenance.js
    │   ├── migrations
    │   ├── migrations.js
    │   ├── monitoring.js
    │   ├── netGuard.js
    │   ├── offline.js
    │   ├── onlinePayments.js
    │   ├── openapi.js
    │   ├── ownership.js
    │   ├── pagination.js
    │   ├── passwordReset.js
    │   ├── payments.js
    │   ├── pdf.js
    │   ├── pdfService.js
    │   ├── permissions.js
    │   ├── portalAuth.js
    │   ├── portalLogin.js
    │   ├── pricing.js
    │   ├── push.js
    │   ├── recurring.js
    │   ├── recurringExpenses.js
    │   ├── recurringQuotes.js
    │   ├── redact.js
    │   ├── reportBuilder.js
    │   ├── routes
    │   ├── scheduler.js
    │   ├── secretBox.js
    │   ├── security.js
    │   ├── securityChecks.js
    │   ├── securityHeaders.js
    │   ├── seed.js
    │   ├── sentry.js
    │   ├── server.js
    │   ├── serviceDate.js
    │   ├── sessionCookies.js
    │   ├── sessions.js
    │   ├── signature.js
    │   ├── statements.js
    │   ├── sync.js
    │   ├── taxMode.js
    │   ├── taxReport.js
    │   ├── teamInvites.js
    │   ├── throttleStore.js
    │   ├── totp.js
    │   ├── updateProcedure.js
    │   ├── utils.js
    │   ├── webhooks.js
    │   ├── xml.js
    │   └── zugferd.js
    ├── test
    │   ├── adminI18n.test.js
    │   ├── archive.test.js
    │   ├── auditFixes.test.js
    │   ├── auth.test.js
    │   ├── backup.test.js
    │   ├── csv.test.js
    │   ├── datev.test.js
    │   ├── dockerScripts.test.js
    │   ├── dunning.test.js
    │   ├── einvoiceImport.test.js
    │   ├── einvoiceInbox.test.js
    │   ├── errorHandler.test.js
    │   ├── errorMessages.test.js
    │   ├── exports.test.js
    │   ├── feedback.test.js
    │   ├── fixtures
    │   ├── floorplanPrivacy.test.js
    │   ├── helpers
    │   ├── hostScript.test.js
    │   ├── http.test.js
    │   ├── i18n.test.js
    │   ├── integration
    │   ├── integrations.test.js
    │   ├── invoiceCheck.test.js
    │   ├── languageCheck.test.js
    │   ├── linkBase.test.js
    │   ├── mailer.test.js
    │   ├── maintenance.test.js
    │   ├── migrations.test.js
    │   ├── monitoring.test.js
    │   ├── netGuard.test.js
    │   ├── offline.test.js
    │   ├── oldNames.test.js
    │   ├── onboardTooltip.test.js
    │   ├── onlinePayments.test.js
    │   ├── openapi.test.js
    │   ├── pagination.test.js
    │   ├── pdf.test.js
    │   ├── pdfService.test.js
    │   ├── permissions.test.js
    │   ├── portalAuth.test.js
    │   ├── pricing.test.js
    │   ├── push.test.js
    │   ├── rateLimitCoverage.test.js
    │   ├── recurring.test.js
    │   ├── recurringUi.test.js
    │   ├── reportBuilder.test.js
    │   ├── scheduler.test.js
    │   ├── securityReview.test.js
    │   ├── seed.test.js
    │   ├── sentry.test.js
    │   ├── server-start.test.js
    │   ├── serviceDate.test.js
    │   ├── sessionCookies.test.js
    │   ├── signature.test.js
    │   ├── statements.test.js
    │   ├── stripe.test.js
    │   ├── sync.test.js
    │   ├── systemMail.test.js
    │   ├── taxMode.test.js
    │   ├── taxReport.test.js
    │   ├── totp.test.js
    │   ├── tutorialProgress.test.js
    │   ├── ui.test.js
    │   ├── updateProcedure.test.js
    │   ├── utils.test.js
    │   ├── xml.test.js
    │   └── zugferd.test.js
    ├── tsconfig.json
    └── verify
        ├── history.tsv
        ├── ledger.tsv
        ├── mutation
        └── red
```

</details>
<!-- readme-ai:struktur:end -->
