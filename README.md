# Central Stoque

Este repositório foi dividido em dois subprojetos principais para facilitar o deploy independente:

## Frontend (Deploy na Vercel)
Contém a aplicação React construída com Vite, Tailwind CSS e Firebase.

**Como rodar localmente:**
```bash
cd frontend
npm install
npm run dev
```
Acesse `http://localhost:5173`.

## Backend (Deploy no Render)
Contém a API em Express/Node.js responsável por processar PDFs, XML de NF-e, CSV e fotos de notas — via parsers locais em RegEx, sem IA (a leitura de PDF/XML/CSV/texto colado já roda 100% no navegador; o backend serve como parser de apoio e cobre o caso de imagens).

**Como rodar localmente:**
```bash
cd backend
npm install
npm run dev
```
A API vai escutar na porta `3000` por padrão.

## Estoque das lojas a partir do relatório do ERP

1. No Time Sistemas, tire o **Relatório de estoque** da loja inteira (*Grupo: Todos*, *Marca: Todas*, *Saldo: Positivos*) em PDF e salve na raiz do projeto. PDFs na raiz não vão para o GitHub (ver `.gitignore`).
2. Gere o JSON da loja (requer `pip install pypdf`):
   ```bash
   python tools/estoque-time-sistemas.py "estoque atualizado saj.pdf" SAJ frontend/src/saj_estoque.json "--loja=Saj pneus"
   ```
   O script confere tudo contra o rodapé do relatório (produtos, unidades e totais em R$) e não grava nada se não bater. No fim, lista o que mudou em relação ao arquivo anterior e os produtos cuja marca precisa de conferência.
3. Publique o frontend e, como administrador, use **Sincronizar Estoque &lt;loja&gt;** em Cadastros e Ajustes. Antes de gravar, a tela mostra a prévia: produtos novos, saldo que muda, zerados, preço que muda, custo que será preenchido e o que precisa de conferência.

Regras da sincronização (detalhes em `frontend/src/utils/erpSync.ts`):
- O saldo que fica é o do ERP na hora da emissão **somado ao que o sistema movimentou depois dela** — uma venda registrada no sistema depois do relatório não é desfeita.
- Em produto que já existe, mudam só saldo e preço. Marca, modelo, medida, foto e observações ficam como estão. O **custo** só é preenchido quando o produto está sem custo e o arquivo traz o custo do ERP (relatório *Modelo 3 - Custo, Preço e Margem*); custo já digitado na loja nunca é sobrescrito.
- Produto que sumiu do relatório é zerado (nunca apagado), e só quando o relatório cobre a loja inteira. Reserva nunca é solta.
- Cada alteração vai para a Auditoria como "Ajuste", com o saldo de antes e o de depois. Rodar de novo com o mesmo arquivo não muda nada.

## Linhas de produto (Passeio, Carga, Agrícola e Industrial, Acessórios)

As telas de estoque (Estoque Unificado, Cadastros e Ajustes, Catálogo e o seletor de Entradas e Saídas) têm uma aba por linha, com a contagem de cada uma. A linha é descoberta pela medida e pela descrição (`frontend/src/utils/productLine.ts`):
- **Carga:** aro 17.5/19.5/22.5/24.5, convencional (750-16, 900-20, 1000-20, 1100-22) e carcaça/recapado — pneu de caminhão e ônibus. Pneu tipo C de van fica em Passeio (decisão da loja, 09/12/2026).
- **Agrícola e Industrial:** medidas agrícolas (12.4-24, 18.4-30, 12.5/80-18), empilhadeira, máquina e quadriciclo.
- **Acessórios:** câmara de ar, protetor, roda e válvula.
- **Passeio:** todo o resto, inclusive camionete ("LT").

O dono pode corrigir a linha na ficha do produto (campo `line`). A escolha dele sempre vence, e em branco vale a descoberta automática, por isso nenhum produto antigo precisou ser regravado. A mesma ficha tem o **estoque mínimo** (campo `minStock`, padrão 4), usado em todos os alertas de reposição.

### Ficha do pneu de carga e DOT

Os campos são `truckPosition` (direcional, tração, livre rolagem ou misto), `plyRating` (lonas), `loadIndex` (índice de carga) e `tubeType` (com ou sem câmara), descritos em `frontend/src/utils/tireSpec.ts`. Vazios, valem os dados lidos da descrição do ERP ("DIR", "TRA", "16PR", "149/146L"; aro 22.5 = sem câmara; 1000-20 = com câmara). A aba Carga tem filtro por posição, com "Sem posição" para achar o que falta completar.

O campo `dot` guarda os DOTs dos lotes, em semana e ano ("2125"), e vale para qualquer pneu. A tela mostra a data, a idade e um alerta a partir de 3 e de 5 anos. Enquanto o campo está vazio, o sistema lê o "DOT 2125" escrito nas anotações. O catálogo público não mostra o DOT; ele só aparece para quem está logado.

## Fotos dos pneus

O dono de cada loja coloca até 4 fotos em cada pneu da própria loja (o administrador, em qualquer loja). A câmera ou a galeria abre ao tocar na foto do produto em **Cadastros e Ajustes** ou no **Estoque Unificado**, ou no botão **Fotos do pneu** da ficha do produto. A primeira foto é a capa que aparece na lista. O vendedor e o catálogo público (`/consulta`) só veem as fotos.

Como funciona (detalhes em `frontend/src/utils/productPhotos.ts`):
- A foto é reduzida e comprimida no próprio aparelho (lado maior de 1024 px, cerca de 150 KB) e gravada no Firestore, na coleção `stock_photos`, com um documento por pneu. O Storage do Firebase não é usado porque exige o plano pago.
- O documento de estoque guarda só a contagem (`photoCount`) e a capa em miniatura (`photoThumb`, cerca de 4 KB). A coleção `stock` é baixada inteira por todo mundo, inclusive pelo catálogo público, e por isso as fotos em tamanho de tela só são lidas quando alguém abre o pneu.
- A sincronização com o ERP, a restauração de backup e as transferências não mexem nas fotos. Excluir o pneu apaga as fotos dele.

**As regras do Firestore precisam estar publicadas** com o bloco `match /stock_photos/{itemId}` de `firestore.rules`. Sem ele, o banco recusa a foto e a tela avisa que faltam as regras. Para publicar, abra o Console do Firebase, vá em Firestore Database > Regras, cole o arquivo inteiro e clique em Publicar. Outra opção é rodar `firebase deploy --only firestore:rules` na raiz do projeto.

## Custo fora do catálogo público

A coleção `stock` é pública, porque o catálogo `/consulta` a lê sem login. Por isso o custo (`costPrice`) fica guardado à parte, em `stock_costs/{id do produto}`. Leem essa coleção o administrador e os donos de loja; vendedor e visitante não. Detalhes em `frontend/src/utils/privateCosts.ts`.

- As telas continuam gravando o custo no produto. Logo depois, o navegador do administrador ou do dono da loja guarda esse custo em `stock_costs` e o apaga do produto, numa gravação só: ou as duas coisas acontecem, ou nenhuma.
- Na tela vale o custo recém-digitado, se ainda estiver no produto; senão, o guardado. Custo 0 significa "não informado": um 0 no produto nunca apaga o custo guardado, e por isso restaurar um arquivo sem custo não perde nada.
- O backup completo devolve o custo para dentro de cada produto no arquivo e traz também a coleção `stock_costs`.
- O dono guarda no máximo 12 produtos por gravação. A regra confere a loja de cada produto com um `get()`, e o Firebase aceita 20 consultas por gravação em lote.

**Só começa a valer depois de publicar** `firestore.rules`, com o bloco `match /stock_costs/{itemId}`, do mesmo jeito das fotos. Antes disso, a leitura é recusada e o sistema funciona como sempre funcionou. A situação aparece em **Operadores e Senhas > Backup & Restauração**.

## Fornecedores e clientes cadastrados

Em **Cadastros e Ajustes**, a sub-aba **Fornecedores e Clientes** guarda o cadastro de contato de cada loja: nome/razão social, CPF/CNPJ, contato, telefone/WhatsApp, e-mail, endereço, cidade/UF e observações. Os nomes aparecem como sugestão no campo fornecedor do cadastro do pneu e no cliente da saída (texto livre continua aceito), e os fornecedores que já aparecem digitados nos pneus são oferecidos para virar cadastro com um toque. Detalhes em `frontend/src/utils/parties.ts`, `frontend/src/hooks/useParties.ts` e `frontend/src/components/PartiesManager.tsx`.

### Injeção do relatório de clientes do ERP

O relatório de clientes do Time (PDF) vira JSON com `tools/clientes-time-sistemas.py`:

```bash
python tools/clientes-time-sistemas.py clientes.pdf frontend/src/itabuna_clientes.json "--loja=Itabuna Pneus"
```

O script confere o total contra o rodapé do relatório e se recusa a gravar quando não bate, junta o cliente repetido (mesmo CPF/CNPJ; sem documento, o mesmo nome) e corta o nome no limite de 200 caracteres das regras. Na aba **Clientes** de Fornecedores e Clientes, o administrador usa **Importar clientes do ERP**: a prévia mostra quantos são novos, quantos já existem na loja de destino (pulados, nunca duplicados) e os primeiros nomes. A gravação é em lotes de 300 e rodar de novo depois de uma falha parcial só grava o que faltou. O arquivo é baixado sob demanda (`frontend/src/erpCustomerFiles.ts`), então quem não é administrador nunca o baixa.

Como o cadastro não se perde:

- Mora no Firestore (`suppliers/{id}` e `customers/{id}`), sempre preso a uma loja; o administrador lê/escreve em qualquer loja, o dono só na dele, vendedor e consulta pública não leem. A tela só avisa "salvo" depois que o banco confirma a gravação.
- **Inativar não apaga**: cadastro desligado sai da lista e dos autocompletes, mas o documento fica guardando quem foi o fornecedor da compra / o cliente da venda, e pode ser reativado. A tela não oferece excluir.
- Entra no **backup completo** da web (manual e automático semanal) e no **backup automático do executável** `fechamento-diario` (a cada 7 dias, na pasta `backup-completo`).
- A **restauração é aditiva** para contatos: os que vierem no arquivo são gravados/atualizados por cima, e os que já estão no banco nunca são apagados por um backup antigo — restaurar um arquivo sem `suppliers`/`customers` não mexe neles.

**As regras do Firestore precisam estar publicadas** com os blocos `match /suppliers/{partyId}` e `match /customers/{partyId}` de `firestore.rules` (mesmo aviso das fotos e dos custos). Sem elas, o banco recusa ler e gravar e a tela mostra o aviso — nada é salvo pela metade.

## Avarias e garantias

O lançamento continua sendo a operação de **Entradas e Saídas**, agora com campos conforme o motivo: **Perda / Avaria** pede o tipo da avaria (corte, bolha, furo, impacto…), o destino do pneu (descartado, recapagem, segunda linha…) e o responsável/onde aconteceu; **Garantia / Troca** pede o nº do processo/protocolo, o fornecedor da garantia e o status inicial; **Retorno de garantia** pede o protocolo e como a garantia voltou (crédito, pneu trocado, reembolso…). Os campos vão no movimento (e atravessam a fila de aprovação de baixa), aparecem no histórico e no relatório do executável.

Em **Cadastros e Ajustes → Avarias e Garantias** fica o acompanhamento: avarias lançadas (com filtro de período), processos de garantia com status que anda (aberto → enviado → aprovado/negado → creditado/encerrado) e exportação CSV. O processo mora em `warranty_cases/{loja__protocolo}` — a saída em garantia abre o caso e o retorno atualiza o mesmo documento; o movimento guarda a fotografia do lançamento. Entram no backup completo da web e no do executável, com restauração aditiva como os contatos.

**As regras precisam estar publicadas** também com o bloco `match /warranty_cases/{caseId}` de `firestore.rules`.

## Assistente IA local (Estoque Unificado)

Na aba **Assistente IA** do Estoque Unificado, dá para perguntar em português sobre o que está na tela e pedir planilhas:

- "Quantas vendas fiz hoje?", "Vendas do mês por loja", "Quanto tem em estoque na Itabuna?", "Produtos mais vendidos do mês", "Clientes que mais compraram", "Estoque crítico".
- Entende períodos (hoje, ontem, semana, mês, mês passado, últimos 30 dias, uma data como 17/12) e lojas pelo nome.
- "Gerar planilha de vendas do mês" / "Gerar planilha do estoque" / "Relatório de clientes" baixam um CSV que abre no Excel (com BOM e `;`, como as outras exportações do sistema).

Como funciona (`frontend/src/utils/assistant.ts`): o assistente embutido lê a pergunta, calcula com os dados reais do sistema e responde só o que conseguiu calcular — número inventado é pior que número nenhum. Ele ignora vendas estornadas, separa venda por operação (uma venda com vários pneus é uma venda) e avisa quando o período pedido é mais antigo que o histórico carregado na tela.

**Modelo de linguagem local (opcional)**: em "Modelo local", dá para ligar o [Ollama](https://ollama.com) que roda na própria máquina (`http://localhost:11434`). Ele cobre as perguntas livres; as perguntas de número continuam respondidas pela conta exata do sistema, e o modelo recebe esses números como contexto. Nada sai do computador. Se o navegador recusar a conexão (CORS), abra o Ollama com `OLLAMA_ORIGINS` liberando a origem do sistema (ou `*`). Sem Ollama, a aba funciona inteira, menos a conversa livre.

**O executável `fechamento-diario` instala essa IA sozinho**: na primeira abertura ele baixa o Ollama, instala em silêncio, baixa o modelo `llama3.2:1b` e libera a origem do sistema (detalhes em `fechamento-diario/README.md`). Depois disso, no assistente basta **Testar conexão** que o modelo é preenchido.
