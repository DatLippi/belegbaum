<!-- translated-from: README.md sha256:11652c709e1c -->
# Belegbaum

<!-- languages:start -->
[English](README.md) · [Deutsch](README.de.md) · [Español](README.es.md) · **Português (BR)**
<!-- languages:end -->

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/logo/belegbaum-logo-dark.svg">
    <img src="docs/media/logo/belegbaum-logo-light.svg" alt="Belegbaum" width="360">
  </picture>
  <br>
  <strong>Todos os seus documentos em uma só árvore.</strong>
  <br>
  <a href="https://datlippi.github.io/belegbaum/en/">Página do projeto (em inglês)</a> · <a href="https://datlippi.github.io/belegbaum/anleitungen/">Guias (em alemão)</a> · <a href="#início-rápido-com-docker">Início rápido</a>
</p>

<p align="center">
  <a href="https://github.com/DatLippi/belegbaum/releases"><img src="https://img.shields.io/github/v/release/DatLippi/belegbaum?style=flat-square&label=vers%C3%A3o" alt="Versão mais recente"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/DatLippi/belegbaum?style=flat-square&label=licen%C3%A7a" alt="Licença: MIT"></a>
  <a href="https://github.com/DatLippi/belegbaum/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/DatLippi/belegbaum/ci.yml?branch=main&style=flat-square&label=testes" alt="Situação dos testes"></a>
</p>

O Belegbaum é um programa de faturamento auto-hospedado para pequenas empresas na Alemanha. Ele cria orçamentos e faturas,
envia e recebe faturas eletrônicas (XRechnung, ZUGFeRD/Factur-X), concilia pagamentos e envia lembretes. Cada alteração em um
documento vai para um arquivo de gravação única com uma cadeia de hashes. Roda com Docker no seu próprio computador ou
servidor, sem assinatura, com licença MIT.

<p align="center">
  <a href="docs/media/belegbaum-film.mp4"><img src="docs/media/belegbaum-film.gif" alt="Belegbaum: escrever uma fatura, enviá-la como fatura eletrônica, conciliar o pagamento bancário; cada alteração entra em uma cadeia de hashes" width="800"></a>
</p>

**Beta.** O Belegbaum não foi comprovado em uso produtivo contínuo. **Não** é um sistema de contabilidade completo e
não oferece garantias jurídicas nem fiscais. A interface está em alemão e inglês; a documentação em `docs/`, em alemão.

<p align="center">
  <img src="docs/media/dashboard.png" alt="Painel com receita, faturas em aberto e próximos passos" width="49%">
  <img src="docs/media/invoice.png" alt="Fatura com itens, IVA e situação do pagamento" width="49%">
</p>

## O que o Belegbaum faz

- **Orçamentos e faturas**: descontos, modos de imposto, notas de crédito, faturas de adiantamento e finais, documentos
  recorrentes, aceitação on-line de orçamentos com assinatura, confirmações de pedido, guias de entrega sem preços, PDF com
  **GiroCode** (código QR que preenche a transferência no aplicativo bancário do cliente).
- **Faturas eletrônicas**: de saída em XRechnung 3.0 e ZUGFeRD/Factur-X (PDF/A-3b, EN 16931), de entrada por upload ou de uma
  caixa de correio IMAP. O arquivo original é arquivado sem alterações.
- **Pagamentos**: manuais, parciais, a partir de extratos bancários (CAMT.053 ou CSV, com
  sugestões de conciliação que indicam o motivo) e on-line por
  Stripe ou PayPal (**experimental**).
- **Mudança de outro programa**: as faturas já enviadas entram por CSV com o número original e o que já foi pago.
  As que estão em aberto podem ser pagas e cobradas, e a receita antiga não é contada duas vezes.
- **Cobrança de inadimplência** com níveis, taxas e juros de mora.
- **Despesas e fornecedores**, também recorrentes. Fotografe os recibos com o celular ou receba-os de uma caixa de correio; uma
  lista mostra quais ainda faltam. **Projetos, tarefas e registro de horas**, faturáveis.
- **Ferramentas GoBD**: cadeia de hashes, arquivo de documentos de gravação única, bloqueio de período, verificação de
  integridade, exportação de auditoria e um modelo para a documentação do procedimento.
- **Pequenas empresas (§ 19 UStG)**, **desconto por pagamento antecipado (Skonto)** com a correção do IVA, **valores para a declaração prévia do IVA**
  (Umsatzsteuer-Voranmeldung), **resumo de receitas e despesas por data de pagamento (EÜR)** nas linhas dos formulários
  oficiais, **registro de bens com depreciação**, **livro-caixa (Kassenbuch)** que registra sozinho os pagamentos em dinheiro (não é uma caixa registradora, sem TSE) e **exportação DATEV** (tudo em versão preliminar, não revisado por consultor fiscal),
  CSV, construtor de relatórios.
- **Seus dados são seus**: um botão reúne tudo de uma empresa em um arquivo ZIP, com os documentos originais, todos os registros,
  somas de verificação e uma página de visão geral que abre sem o Belegbaum.
- **Portal do cliente**, várias empresas por instância, papéis e permissões por módulo, 2FA opcional, login com passkeys.
- **API REST** com especificação OpenAPI (`/docs`), tokens de API e webhooks.
- **Operação**: backup e restauração pela interface, registro de erros, métricas do Prometheus e um e-mail ao administrador quando um backup falha, uma tarefa em segundo plano para ou o disco enche.

## O que o Belegbaum não é

- **Não é contabilidade financeira.** Não há contabilidade por partidas dobradas, EÜR pronta (demonstração de resultado pelo
  regime de caixa) nem demonstrações financeiras anuais, e nada é enviado ao fisco. Os valores da declaração prévia do IVA você
  mesmo digita no ELSTER. O resto fica com um programa de contabilidade ou com a assessoria fiscal.
- **Sem PEPPOL**: as faturas eletrônicas circulam por arquivo, e-mail ou caixa de correio.
- **Nenhum procedimento certificado ou auditado**, veja [Aviso legal](#aviso-legal).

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

docker compose up -d
```

Abra <http://127.0.0.1:3000> no mesmo computador. A primeira conta registrada se torna a administradora da instância.

- **De outros dispositivos, o login exige HTTPS**: coloque um proxy reverso com TLS na frente ou use a configuração para um
  servidor descrita abaixo.
- Se a porta 3000 estiver ocupada, escreva `BELEGBAUM_HOST_PORT=3001` no `.env`.
- `docker compose up -d --build` constrói a imagem a partir da pasta em vez de baixar a publicada.

## No seu próprio servidor

Um único comando configura o programa, HTTPS (Caddy) e uma instância vazia no seu próprio endereço. Depois você cria a primeira
conta no navegador com o código de configuração exibido.

```bash
deploy/belegbaum-host setup rechnungen.example.org admin@example.org
```

A instância não abre conexões externas. Para enviar faturas por e-mail pelo Belegbaum, adicione `--online`.

Requisitos, várias instâncias e solução de problemas: [`docs/selbst-hosten.md`](docs/selbst-hosten.md).

Synology, Unraid ou Coolify: há [modelos com um guia em alemão](docs/nas-coolify.md). Eles foram testados com o Docker
comum, não nos próprios dispositivos.

## Sem Docker

Requisitos: Node.js 22.2 ou superior, PostgreSQL 14 ou superior.

```bash
npm install
cp .env.example .env          # preencha PGPASSWORD e BELEGBAUM_SECRET (openssl rand -hex 32)
# como administrador do PostgreSQL (ex.: sudo -u postgres): crie o papel (pede o valor de PGPASSWORD) e o banco de dados
createuser -P belegbaum && createdb -O belegbaum belegbaum
npm run seed                  # opcional: dados de demonstração, login demo@example.org / demo1234
npm start                     # http://localhost:3000
```

A conta de demonstração serve apenas para testar localmente.

## Configuração, backup, atualizações

Todas as configurações são variáveis de ambiente: [`.env.example`](.env.example) é o modelo, e a lista completa está em
[`docs/betrieb.md`](docs/betrieb.md#umgebungsvariablen). Não altere `BELEGBAUM_SECRET` depois: ele criptografa os dados de
acesso armazenados. Defina `BELEGBAUM_REGISTRATION=closed` quando todas as contas já existirem.

Os backups são feitos automaticamente no Compose (a cada 24 horas) ou em *Settings → Backups*. Guarde uma cópia criptografada
em outro local: no seu próprio servidor, `deploy/belegbaum-host offsite setup <local>` faz isso todas as noites e testa a restauração toda
semana.

```bash
git pull && docker compose pull belegbaum && docker compose up -d     # Docker Compose
git pull && deploy/belegbaum-host update                              # servidor próprio
git pull && npm ci --omit=dev && npm run db:update                    # sem Docker: pare o servidor antes e inicie-o depois
```

Uma atualização verifica a cadeia, cria um backup, migra e comprova que todos os elos anteriores permanecem inalterados. Se a
verificação prévia falhar, o banco de dados fica como estava. Detalhes e o caminho de volta:
[`docs/betrieb.md`](docs/betrieb.md#updates).

## Status do projeto

- O Belegbaum é desenvolvido por uma pessoa com apoio de ferramentas de IA. Retornos do uso real são bem-vindos:
  [abra uma issue](https://github.com/DatLippi/belegbaum/issues).
- Testes unitários, de banco de dados, HTTP e de interface rodam na CI. Lá, as faturas eletrônicas são validadas com as regras
  oficiais e a instalação é testada em um sistema vazio.
- **Stripe e PayPal são experimentais**: testados com respostas simuladas dos provedores, não homologados com contas reais.
  Leia antes [`docs/zahlungen.md`](docs/zahlungen.md) e mantenha `BELEGBAUM_SANDBOX_ONLY=1`.
- O tratamento fiscal das faturas de adiantamento não foi aprovado por uma assessoria fiscal.

Mudanças: [`CHANGELOG.md`](CHANGELOG.md). Pontos em aberto: [`ROADMAP.md`](ROADMAP.md).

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
| [`docs/tutorial.md`](docs/tutorial.md) | Guia de uso em onze capítulos com capturas |
| [`docs/anleitungen/`](docs/anleitungen/README.md) | Guias em alemão: fatura eletrônica sem assinatura, abrir uma XRechnung, pequenas empresas (§ 19 UStG) e seus limites de faturamento, faturas não pagas, trocar de programa de faturamento, comparação com Lexware Office, sevdesk, Papierkram e FastBill, abrir um extrato bancário CAMT.053 |
| [`docs/selbst-hosten.md`](docs/selbst-hosten.md), [`docs/betrieb.md`](docs/betrieb.md) | Configurar um servidor; operação, configurações, backup, atualizações, limites |
| [`docs/api.md`](docs/api.md) | API REST |
| [`docs/architektur.md`](docs/architektur.md), [`docs/adr/`](docs/adr/README.md) | Estrutura e decisões de arquitetura |
| [`CONTRIBUTING.md`](CONTRIBUTING.md), [`AGENTS.md`](AGENTS.md) | Contribuir: processo, testes, regras |
| [`SECURITY.md`](SECURITY.md) | Relatar vulnerabilidades de segurança |

## Licença

[MIT](LICENSE), © The Belegbaum Authors. Componentes de terceiros incluídos: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
