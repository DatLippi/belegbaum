<!-- translated-from: README.md sha256:04b89950a2a0 -->
# Belegbaum

<!-- languages:start -->
[English](README.md) · [Deutsch](README.de.md) · [Español](README.es.md) · **Português (BR)**
<!-- languages:end -->

<p align="center">
  <a href="docs/media/belegbaum-film.mp4"><img src="docs/media/belegbaum-film.gif" alt="Belegbaum: escrever uma fatura, enviá-la como fatura eletrônica, conciliar o pagamento bancário; cada alteração entra em uma cadeia de hashes" width="800"></a>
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

O Belegbaum é um aplicativo de faturamento auto-hospedado para pequenas empresas na Alemanha. Ele cobre orçamentos,
faturas, pagamentos, despesas, cobrança de inadimplência, um portal do cliente, uma API REST e várias empresas
(tenants) por instância, e envia e recebe faturas eletrônicas (XRechnung, ZUGFeRD/Factur-X). Cada alteração em um
documento é arquivada em um arquivo de gravação única com uma cadeia de hashes no PostgreSQL. O Belegbaum **não** é um
sistema de contabilidade completo e não oferece garantias jurídicas nem fiscais. A documentação em `docs/` está escrita
em alemão. Licença: MIT.

---

O Belegbaum é um **programa de faturamento** auto-hospedado para pequenas empresas na Alemanha: Node.js e Express no
backend, PostgreSQL como banco de dados e uma interface web sem etapa de build.

## O que o Belegbaum faz

- **Orçamentos e faturas**: itens, descontos, modos de imposto, notas de crédito, faturas pro forma, faturas de
  adiantamento e finais, documentos recorrentes, aceitação on-line de orçamentos com assinatura, saída em PDF.
- **Pagamentos**: manuais, pagamentos parciais, lançamentos bancários (importação de CSV com conciliação) e on-line por
  Stripe ou PayPal (**experimental**, veja [Status do projeto](#status-do-projeto)).
- **Despesas**, incluindo despesas recorrentes e fornecedores.
- **Cobrança de inadimplência** com níveis, taxas e juros de mora calculados.
- **Projetos, tarefas e registro de horas**, faturáveis nas faturas.
- **Faturas eletrônicas**:
  - de saída em XRechnung 3.0 (UBL) e, sob demanda, ZUGFeRD/Factur-X como PDF/A-3b no perfil EN 16931,
  - de entrada por upload ou de uma caixa de correio IMAP; o arquivo original é arquivado sem alterações.
- **Pequenas empresas (§ 19 UStG)**: uma opção por empresa para documentos sem IVA, com a nota de isenção no PDF e na fatura
  eletrônica (versão preliminar, não revisada por consultor fiscal).
- **Ferramentas GoBD**: cadeia de hashes sobre todas as operações registradas, arquivo de documentos WORM com um PDF
  por versão, bloqueio de período, verificação de integridade, exportação de auditoria e um modelo para a documentação
  do procedimento.
- **Exportações**: lote de lançamentos DATEV, CSV, análises com um construtor de relatórios.
- **Portal do cliente** com login próprio (2FA opcional) e links públicos para os documentos.
- **Várias empresas por instância** com equipe, papéis e permissões por módulo.
- **API REST** com especificação OpenAPI (`/api/openapi.json`, visualização em `/docs`), tokens de API com permissões
  restritas e webhooks.
- **Operação**: backups com restauração pela interface, registro de erros, métricas do Prometheus.
- Interface, documentos e portal em **alemão e inglês**; dois visuais por usuário: **Leitsystem** (o padrão, cada área
  com sua própria cor) e **Klassisch** (clássico).

## O que o Belegbaum não é

- **Não é contabilidade financeira.** Não há contabilidade por partidas dobradas, plano de contas, EÜR (demonstração de
  resultado pelo regime de caixa), declaração prévia do IVA nem demonstrações financeiras anuais. Esse trabalho é feito
  por um programa de contabilidade ou pela assessoria fiscal, por exemplo com a exportação DATEV.
- **Sem PEPPOL**: as faturas eletrônicas circulam por arquivo, e-mail ou caixa de correio.
- **Nenhum procedimento certificado ou auditado**, veja [Aviso legal](#aviso-legal).

## No seu próprio servidor

Para operar na internet com um endereço próprio e HTTPS, um único comando configura tudo: o programa, uma entrada HTTPS
(Caddy) e uma instância vazia. Depois você cria a primeira conta no navegador com o código de configuração exibido.

```bash
deploy/belegbaum-host setup rechnungen.example.org admin@example.org
```

Várias instâncias separadas em um servidor, backup, atualização e solução de problemas:
[`docs/selbst-hosten.md`](docs/selbst-hosten.md).

## Início rápido com Docker

Requisito: Docker com Compose.

```bash
git clone https://github.com/datlippi/belegbaum.git
cd belegbaum

# Defina seus próprios valores. Sem um segredo forte o contêiner não inicia.
cat > .env <<EOF
BELEGBAUM_SECRET=$(openssl rand -hex 32)
PGPASSWORD=$(openssl rand -hex 24)
PGPASSWORD_APP=$(openssl rand -hex 24)
BELEGBAUM_SANDBOX_ONLY=1
EOF

docker compose up -d --build
```

Depois disso, o Belegbaum fica disponível em <http://127.0.0.1:3000>. A primeira conta registrada se torna a
administradora da instância.

- O banco de dados (`postgres:16-alpine`) não tem porta para o exterior; o aplicativo escuta apenas em `127.0.0.1`. Se
  a porta 3000 estiver ocupada, escreva `BELEGBAUM_HOST_PORT=3001` no `.env`.
- Anexos e backups ficam no volume `<projeto>_belegbaum-data`, o banco de dados em `<projeto>_belegbaum-pgdata`.
  `<projeto>` é o nome do projeto do Compose, por padrão o nome da pasta (aqui `belegbaum`).
- O aplicativo se conecta ao banco de dados com um papel próprio, `belegbaum_app`, sem direitos de superusuário. Ele é
  criado na primeira inicialização (`PGPASSWORD_APP`); `PGPASSWORD` fica com quem administra o banco de dados. Uma
  instalação anterior a 2026-12 faz a migração como descrito em [`docs/betrieb.md`](docs/betrieb.md#datenbank).
- Para operar na internet, é preciso colocar na frente um proxy reverso com TLS. Lista de verificação:
  [`docs/betrieb.md`](docs/betrieb.md).

## Início rápido sem Docker

Requisitos: Node.js 22 ou superior, PostgreSQL 14 ou superior.

```bash
npm install
cp .env.example .env          # preencha PGPASSWORD e BELEGBAUM_SECRET
# como administrador do PostgreSQL (ex.: sudo -u postgres): crie o papel (pede a senha de PGPASSWORD) e o banco de dados
createuser -P belegbaum && createdb -O belegbaum belegbaum
npm run seed                  # opcional: dados de demonstração (--force redefine um banco só com a demo)
npm start                     # http://localhost:3000
```

Ao iniciar, o Belegbaum cria o esquema. As migrações pendentes de um banco de dados existente são aplicadas na
inicialização pelo procedimento de atualização (verificação, backup, prova da cadeia, veja abaixo). Com dados de
demonstração, o login é `demo@example.org` / `demo1234`; essa conta serve apenas para testar localmente, e
`npm run seed` se recusa a rodar com `NODE_ENV=production`.

`BELEGBAUM_SECRET` está vazio em `.env.example`; defina um valor próprio (`openssl rand -hex 32`). Com
`NODE_ENV=production`, o servidor só inicia com um valor aleatório de pelo menos 32 caracteres.

## Configuração

Todas as configurações vêm de variáveis de ambiente. [`.env.example`](.env.example) é o modelo comentado; a lista
completa com os valores padrão está em [`docs/betrieb.md`](docs/betrieb.md#umgebungsvariablen). Importantes para a
operação:

| Variável | Finalidade |
|---|---|
| `BELEGBAUM_SECRET` | Assina as sessões e criptografa os dados de acesso armazenados. Valor aleatório longo; não o altere depois |
| `NODE_ENV=production` | Exige o segredo, cookies seguros e HSTS (já definido na imagem Docker) |
| `BELEGBAUM_PUBLIC_URL` | Endereço HTTPS público para links em e-mails e para os provedores de pagamento |
| `BELEGBAUM_TRUST_PROXY=1` | Defina apenas atrás de um proxy reverso |
| `BELEGBAUM_REGISTRATION=closed` | Fecha o autocadastro quando todas as contas já tiverem sido criadas |
| `BELEGBAUM_ADMIN_EMAILS` | Quem pode gerenciar backups e monitoramento. Inclua o seu próprio endereço; caso contrário, a primeira conta perde os direitos de administrador |
| `BELEGBAUM_SMTP_HOST` e `_PORT`, `_USER`, `_PASS`, `_FROM` | Servidor de e-mail da instância para e-mails do sistema: confirmação do endereço de e-mail, convites para a equipe que o e-mail da empresa não conseguiu entregar, esqueci a senha. Funciona também com `BELEGBAUM_OFFLINE=1`; sem ele, esqueci a senha fica desativado |
| `BELEGBAUM_SANDBOX_ONLY=1` | Permite apenas acessos de teste no Stripe e no PayPal |
| `BELEGBAUM_BIND`, `BELEGBAUM_HOST_PORT` | Somente Docker Compose: endereço e porta no host (padrão `127.0.0.1:3000`) |

## Testes

```bash
npm run check                 # verificação TypeScript (checkJs), ESLint e verificação de idioma
npm test                      # testes unitários
npm run test:integration      # com PostgreSQL local: testes de banco de dados e HTTP
npm run smoke                 # teste rápido da API contra um servidor em execução com dados de demonstração
npm run test:ui               # teste rápido da interface em jsdom
npm run validate:einvoice     # faturas eletrônicas contra XSD, Schematron, PDF/A-3 (Java 11+)
```

Mais em [`AGENTS.md`](AGENTS.md) e [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Backups e atualizações

- Os **backups** são criados em *Settings → Backups* ou automaticamente (`BELEGBAUM_BACKUP_INTERVAL_H`, a cada
  24 horas no Compose). Um backup é um `tar.gz` composto por `pg_dump`, anexos e um manifesto. Ele contém todas as
  empresas da instância e deve ser guardado também, criptografado, em outro local.
- A **restauração** sempre substitui a instância inteira e cria antes um backup de segurança.
- **Atualização**: um único comando. No próprio servidor: `git pull && deploy/belegbaum-host update`. Com Docker
  Compose: `git pull && BELEGBAUM_BUILD=$(git rev-parse --short HEAD) docker compose up -d --build` (o procedimento roda
  na inicialização; saída com `docker compose logs belegbaum`; o identificador de build registra a versão do programa no
  log de atualização). Caso contrário: pare o servidor, `git pull && npm ci --omit=dev && npm run db:update` e inicie-o
  novamente. O procedimento verifica a cadeia e o arquivo de documentos de cada empresa, cria um backup, migra,
  comprova que todos os elos anteriores da cadeia permanecem inalterados e registra a atualização na cadeia. Ele mostra
  que usuários, empresas e documentos foram preservados («Bestand erhalten: 3 Benutzer, 1 Firma, …», saída própria do
  programa). Se a verificação prévia falhar, o banco de dados permanece inalterado.
- **Manutenção**: `npm run db:check` ou `deploy/belegbaum-host check` verifica o banco de dados, a proteção contra
  gravação e a cadeia de provas sem alterar nada; `seal` registra o último hash da cadeia de cada empresa para
  armazenamento externo.

Detalhes: [`docs/betrieb.md`](docs/betrieb.md).

## Status do projeto

- **Versão 0.9 (beta):** o conjunto de funções é amplo, mas ainda falta a prova na prática. Retornos do uso real são
  bem-vindos.
- O Belegbaum é desenvolvido por uma pessoa com apoio de ferramentas de IA.
- Testes unitários, de banco de dados, HTTP e de interface rodam na CI; lá, as faturas eletrônicas são validadas com as
  regras oficiais.
- O Belegbaum **não foi comprovado em uso produtivo contínuo**.
- A integração com **Stripe e PayPal é experimental**: está testada com respostas simuladas dos provedores, mas não
  homologada com contas reais. Antes de testar, leia [`docs/zahlungen.md`](docs/zahlungen.md) e mantenha
  `BELEGBAUM_SANDBOX_ONLY=1` definido.
- O tratamento fiscal das faturas de adiantamento não foi aprovado por uma assessoria fiscal.

Pontos em aberto: [`ROADMAP.md`](ROADMAP.md). Um aplicativo complementar para dispositivos móveis está em
desenvolvimento; ele não faz parte deste repositório.

## Aviso legal

O Belegbaum é software, não aconselhamento fiscal nem jurídico.

- **Não existe certificado, certificação nem auditoria** por parte de assessores fiscais, auditores ou da administração
  tributária. Ninguém garante que documentos, faturas eletrônicas, exportações DATEV ou o arquivo cumpram a GoBD, a
  UStG ou outras normas.
- As obrigações segundo GoBD, AO, HGB e UStG cabem a quem opera e usa o Belegbaum. Entre elas estão uma **documentação
  própria do procedimento**, um sistema de controle interno, a guarda dos documentos e o acesso aos dados em
  fiscalizações. [`docs/GoBD-Verfahrensdokumentation.md`](docs/GoBD-Verfahrensdokumentation.md) é apenas um modelo a
  ser preenchido.
- A cadeia de hashes e os gatilhos WORM dificultam a manipulação, mas não a excluem: quem tem direitos de administrador
  no banco de dados pode contorná-los.
- Antes do uso produtivo, esclareça com a sua própria assessoria fiscal se o procedimento é adequado ao seu negócio.
- O software é fornecido sem garantia (veja a licença).

## Documentação

| Arquivo | Conteúdo |
|---|---|
| [`docs/tutorial.md`](docs/tutorial.md) | Guia passo a passo em onze capítulos com capturas, o mesmo caminho do tutorial do aplicativo (em alemão) |
| [`docs/architektur.md`](docs/architektur.md) | Estrutura, caminho das requisições, mecanismos, banco de dados, solução de problemas |
| [`docs/api.md`](docs/api.md) | API REST: login, tokens, permissões, rotas, convenções |
| [`docs/selbst-hosten.md`](docs/selbst-hosten.md) | Servidor próprio com `deploy/belegbaum-host`: configuração, instâncias, backup, atualização |
| [`docs/betrieb.md`](docs/betrieb.md) | Operação produtiva: lista de verificação, proxy, papel do banco de dados, segredo, backup, atualizações, limites |
| [`docs/zahlungen.md`](docs/zahlungen.md) | Stripe e PayPal em modo de teste (experimental) |
| [`docs/GoBD-Verfahrensdokumentation.md`](docs/GoBD-Verfahrensdokumentation.md) | Modelo da documentação do procedimento |
| [`docs/adr/`](docs/adr/README.md) | Decisões de arquitetura |
| [`ROADMAP.md`](ROADMAP.md) | Pontos em aberto |
| [`CHANGELOG.md`](CHANGELOG.md) | Mudanças relevantes |
| [`AGENTS.md`](AGENTS.md) | Regras para colaboradores e agentes de IA |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Contribuir: processo, testes, estilo |
| [`SECURITY.md`](SECURITY.md) | Relatar vulnerabilidades de segurança |

## Status

Status: 2026-12-09 · ativo (versão 0.9, beta)

Executar: `docker compose up -d --build` (antes, configure o `.env` como no [início rápido](#início-rápido-com-docker))

Verificado: 2026-12-09 – `npm run check && npm test`

Mudanças: [`CHANGELOG.md`](CHANGELOG.md).

Em aberto: [`ROADMAP.md`](ROADMAP.md) e o rastreador de issues (lista dos mantenedores: `offen liste --projekt belegbaum`)

## Licença

[MIT](LICENSE), © The Belegbaum Authors. Notas sobre os componentes de terceiros incluídos:
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## Estrutura do projeto

<!-- readme-ai:struktur:start -->
<details><summary>Estrutura do projeto</summary>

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
