# Fechamento do Dia — Central Estoque

Programa separado, de uma tarefa só: **todo dia às 18h, sem ninguém clicar,
salva numa pasta do computador a planilha do dia** — vendas, estoque, movimento,
transferências, baixas pendentes, os fornecedores e clientes cadastrados e a
conferência de saldo. E **a cada 7 dias salva também o backup completo do
sistema**, sozinho, para ninguém esquecer de baixar a cópia de segurança.

Fica escondido na bandeja do Windows (perto do relógio). Não edita estoque e
não tem abas: entra com a mesma conta que a pessoa usa no sistema, lê, grava e
volta a esperar o dia seguinte.

## O que ele salva

Uma pasta por dia, com a data no nome
(padrão: `Documentos\Central Estoque\Fechamentos\2026-12-17\`):

| Arquivo | Para quê |
|---|---|
| `Fechamento <loja> <data>.xlsx` | A planilha para ler. Abre direto no Excel. |
| `backup\fechamento-<loja>-<data>.json` | A cópia do dia que **restaura o estoque**: é o formato que a tela *Restaurar Backup* do sistema lê, agora também com `suppliers`/`customers` (contatos) e a lista do que faltou baixar. |
| `LEIA-ME.txt` | O que é cada arquivo da pasta, com o dia, o escopo e quem gerou. |
| `backup-completo\<AAAA-MM>\backup-completo-<loja>-<data>.json` | O **backup completo do sistema** (a cada 7 dias, automático): fica FORA da pasta do dia, em `backup-completo`, porque não é do dia — é a cópia que reconstruiria o sistema inteiro. Mesmo formato do backup completo da web (v2.3) — estoque com custo, empresas, acessos, movimentos dos últimos 35 dias, transferências, baixas, sugestões, fornecedores/clientes e processos de garantia. |

Abas da planilha:

| Aba | O que tem |
|---|---|
| **Resumo** | Uma linha por loja (vendas, outras saídas, entradas, transferências, estoque, reservado, livre, baixas pendentes, divergências). Abaixo, as **medidas vendidas no dia** e as **saídas que não são venda, por motivo e por quem fez** — exclusão de cadastro sai destacada. |
| **Vendas** | Cada venda do dia: hora, loja, cliente, CPF/CNPJ, placa, documento, medida, pneu, quantidade, valor, quem pediu e quem aprovou. |
| **Saídas por medida** | Tudo que saiu no dia agrupado por medida e loja: vendidas, outras saídas e enviadas para outra loja. As mais vendidas primeiro — é a lista de reposição. |
| **Estoque *loja*** | Uma aba por empresa, com o estoque dela no fechamento (físico, reservado, livre, preços), ordenado por medida. Loja que terminou o dia zerada também ganha a aba, dizendo isso. |
| **Movimentações** | Tudo que se moveu no dia. |
| **Transferências** | Os pedidos entre lojas que andaram no dia. |
| **Baixas pendentes** | Pneus presos esperando aprovação na hora do fechamento. |
| **Conferência** | Pneus cujo saldo no cadastro **não bate** com o último movimento registrado. Vazia é o resultado bom. |
| **Fornecedores** | Todos os fornecedores cadastrados da loja no fechamento (nome, CPF/CNPJ, contato, telefone/WhatsApp, e-mail, endereço, cidade/UF, observações, situação). Inativo aparece como inativo — a planilha é o retrato, não a lista filtrada. |
| **Clientes** | Todos os clientes cadastrados, nas mesmas colunas. No **Resumo**, as duas contagens e o aviso de contatos baixados — ou o motivo, quando a leitura falhou. |
| **Estoque geral** | Todas as lojas numa aba só: medida, marca, modelo, código, uma coluna por filial, total, preços e valor à vista. Responde "onde tem esse pneu?" sem abrir cinco abas. |
| **Vendas do mês** | Cada venda do mês até o dia do fechamento (o dia já está na aba Vendas): dia, hora, loja, cliente, documento, pneu, quantidade, valor e vendedor. |
| **Resumo de vendas** | As vendas do mês por dia e por loja (quantidade de vendas, pneus e valor), com o total. |
| **Clientes que compraram** | Quem efetivamente comprou no mês: compras, pneus, total, última compra e lojas. Diferente da aba Clientes, que é o cadastro. |

Se a leitura do mês falhar (cota do Firebase, permissão), o fechamento do dia é salvo mesmo assim e as abas do mês dizem o motivo em vez de mostrar zero.

O Resumo também avisa quando o **backup completo da semana** foi salvo junto.

**Quem vê o quê:** o administrador recebe **todas as lojas** numa planilha só;
o dono da loja recebe a dele. Vendedor não usa este programa.

## Como instalar (para enviar a quem vai usar)

1. Baixe `Fechamento-Central-Estoque-Setup-2.5.0.exe` e abra.
2. O Windows vai mostrar **"O Windows protegeu o computador"**. É porque o
   programa não tem assinatura digital paga — não é vírus. Clique em
   **Mais informações** → **Executar assim mesmo**.
3. Instale (Avançar → Instalar). No fim, o programa abre sozinho.
4. **Conta com Google** (é o caso de quem entra no sistema pelo Google):
   clique em **Entrar com Google**. Vai abrir o navegador — escolha a mesma
   conta Google do sistema, espere aparecer "Pronto", volte ao programa e
   digite **usuário e senha do sistema**.
   **Conta sem Google:** usuário e senha direto na tela.
5. Pronto. Pode fechar a janela: o programa fica na bandeja e salva sozinho às
   18h, todo dia. O login fica guardado — não precisa entrar de novo.

## Como funciona o automático

- **Às 18h** o programa lê o banco e grava a planilha do dia na pasta com a
  data (`2026-12-17`, por exemplo): estoque em geral, vendas do dia e do mês,
  resumo do mês, clientes que compraram e os cadastros. Aparece uma
  notificação do Windows com o total de vendas do dia e do mês; tocar nela
  abre a pasta.
- **Abre junto com o Windows**, escondido. Vem ligado (dá para desligar na
  tela do programa) e é **regravado a cada abertura**, apontando para o
  executável que está rodando. Assim, instalar uma versão nova ou mudar o
  programa de pasta não deixa o Windows tentando abrir um arquivo que sumiu.
- **Computador desligado às 18h?** Na próxima vez que ligar, o programa
  recupera os dias perdidos (até 7). Esses arquivos são marcados: as vendas e o
  movimento são daquele dia, mas o **estoque é o do momento da recuperação**.
  Domingo e feriado sem movimento não geram arquivo.
- **Sem internet às 18h?** Tenta de novo a cada 15 minutos.
- **Sem login?** Avisa com uma notificação e abre a janela.
- Tem também o botão **Salvar o fechamento de hoje agora**, para quando a loja
  fechar mais cedo. Salvar de novo no mesmo dia substitui o arquivo do dia.
- **Todo fechamento baixa os contatos**: as abas **Fornecedores** e **Clientes**
  são o retrato do cadastro (Cadastros e Ajustes do sistema) naquele momento —
  num dia recuperado, são os contatos da recuperação, como o estoque. Se a
  leitura falhar (por exemplo, regra do Firestore ainda não publicada com os
  blocos `suppliers`/`customers`), o Resumo e as abas dizem isso na cara em vez
  de mostrar lista vazia, e o JSON sai com `faltou: ["suppliers", "customers"]`.
- **Backup completo a cada 7 dias, automático**: logo após o primeiro
  fechamento salvo desde a última cópia, o programa baixa o backup completo
  do sistema (movimentos dos últimos 35 dias, como o automático da web) para
  `backup-completo\<AAAA-MM>\` e avisa na notificação do fechamento. A marca
  só anda quando o arquivo foi gravado de verdade; se falhar, vem o aviso e a
  tentativa se repete no próximo fechamento. O botão **Baixar o backup
  completo agora** (e o item igual na bandeja) força na hora.
- O escopo do backup completo é o de quem está logado: administrador recebe
  tudo; dono da loja recebe a loja dele (estoque, movimentos, transferências,
  baixas, sugestões e contatos dela; credenciais só dos vendedores dela).
  Usuários e pedidos de assinatura do motorista só entram no backup do
  administrador — e isso fica escrito em `conteudo.detalhes` do arquivo.

## IA local do assistente

O assistente do **Estoque Unificado** (aba Assistente IA) responde vendas,
estoque, clientes e planilhas sozinho, sem IA nenhuma. Para a **conversa
livre**, ele usa um modelo de linguagem que roda no próprio computador, e
este programa deixa essa IA pronta:

- Na primeira abertura depois de instalar, ele confere se o [Ollama](https://ollama.com)
  está no ar; se não estiver, baixa o instalador oficial, instala em silêncio
  (instalação por usuário, sem senha de administrador), baixa o modelo
  `llama3.2:1b` (cerca de 1,3 GB) e libera a origem do sistema no Ollama
  (`OLLAMA_ORIGINS`) para o navegador não recusar a conversa. É uma vez só.
- A tela tem o cartão **IA local do assistente** com o progresso, o botão para
  instalar/verificar de novo, o cancelar e a opção de desligar a instalação
  automática.
- O modelo é grande para baixar: acontece com o computador ligado e com
  internet. Sem internet, ele tenta de novo no máximo uma vez por dia.
- Nada sai do computador: o modelo roda na máquina e o sistema fala com ele
  em `localhost:11434`.
- Quem já tem Ollama (ou quer outro modelo) pode usar o dele: no assistente,
  em **Modelo local**, informe o endereço e o modelo.

## Segurança

- **Nenhuma senha fica guardada no computador.** A versão 1 guardava usuário e
  senha em texto puro para entrar sozinha. Agora o login fica com o próprio
  Firebase, como no navegador, e o papel e a loja são relidos do servidor a
  cada abertura.
- O login Google acontece no **navegador de verdade**, não dentro do programa
  (o Google recusa login em janelas de programa). O navegador devolve ao
  programa só o comprovante do Google, amarrado a um código de uso único.
- O programa escuta só em `localhost`, e só entrega os arquivos da própria
  tela.
- **O backup completo contém senhas de operadores** (é o mesmo arquivo que o
  sistema gera em Operadores e Senhas → Backup completo). Guarde a pasta
  `backup-completo` em lugar seguro e não compartilhe o arquivo — quem tiver
  ele tem as credenciais do sistema.

## Desenvolvimento

```bash
npm install
node node_modules/electron/install.js   # se o npm bloquear o download do Electron
npm start      # abre em modo desenvolvimento
npm run dist   # gera o instalador em release/
```

> Rodando de dentro do VS Code, o terminal herda `ELECTRON_RUN_AS_NODE=1` e o
> Electron vira Node puro ("bad option: --hidden"). Use `env -u
> ELECTRON_RUN_AS_NODE npm start`.

- `electron/main.js` — janela, bandeja, agendamento das 18h, recuperação de
  dias perdidos, servidor local e retorno do login Google. **Só ele grava no
  disco.** Vai embutido (esbuild) em `main.bundle.js`, junto com o exceljs.
- `electron/dailyBackup.js` — monta a planilha e grava os arquivos. Node puro,
  testável com `node` sem o Electron.
- `renderer/app.js` — login e leitura do Firestore. Embutido em `bundle.js`.
- `renderer/google.js` — a página de login Google que abre no navegador.
- `build/make-icon.js` — gera o ícone sem dependência nenhuma.

O instalador fica em ~92 MB: o Firebase e o exceljs vão embutidos no código (e
não como `node_modules`), e só os idiomas português e inglês do Chromium
entram. Abaixo de 100 MB o Google Drive consegue verificar vírus no arquivo —
acima disso, mostra um aviso para quem baixa.

O programa usa o mesmo projeto Firebase do sistema (`central-autocar`) e
obedece às mesmas regras do Firestore. A única escrita que faz é o próprio
perfil da sessão em `users/{uid}`, no login.
