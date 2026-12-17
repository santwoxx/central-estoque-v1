import type { ProductLine } from "./utils/productLine";
import type { TruckPosition, TubeType } from "./utils/tireSpec";
import type { LineScope } from "./utils/lineScope";

export type UserRole = "user" | "vendedor" | "alimentador" | "admin";

export interface Company {
  id: string;
  name: string;
  description?: string;
  createdAt?: any;
}

// ─────────────────────────────────────────────────────────────────
// Fornecedor / Cliente cadastrado (Cadastros e Ajustes)
//
// Antes o nome do fornecedor (entrada) e do cliente (venda) viviam só soltos
// no texto da operação — digitado na hora, sem cadastro. Sem cadastro não há
// como corrigir um nome, completar um telefone ou saber quem é quem daqui a
// seis meses. O cadastro mora em `suppliers/{id}` ou `customers/{id}`, sempre
// preso a UMA loja (`companyId`) — cliente de uma filial não aparece na
// outra. Ver utils/parties.ts e components/PartiesManager.tsx.
//
// Inativar NÃO apaga: `active: false` tira da lista e dos autocompletes, mas
// o documento fica — é ele que prova quem era o fornecedor daquela compra e
// o cliente daquela venda. Excluir de verdade só o administrador, direto no
// banco (a tela não oferece excluir).
// ─────────────────────────────────────────────────────────────────
export type PartyKind = "FORNECEDOR" | "CLIENTE";

export interface Party {
  id: string;
  kind: PartyKind;
  name: string;              // nome / razão social
  document?: string;         // CPF/CNPJ formatado; "" = não informado
  contactName?: string;      // pessoa de contato
  phone?: string;            // telefone/WhatsApp formatado; "" = não informado
  email?: string;
  address?: string;          // rua, número e bairro
  city?: string;
  state?: string;            // UF
  notes?: string;
  companyId: string;
  companyName: string;
  active: boolean;           // false = inativo (some da lista, nunca é apagado)
  createdByUid?: string;
  createdByName?: string;
  createdAt?: any;
  updatedByUid?: string;
  updatedByName?: string;
  updatedAt?: any;
}

// O que o formulário manda gravar (sem auditoria: o hook carimba).
export interface PartyInput {
  kind: PartyKind;
  name: string;
  document: string;
  contactName: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  state: string;
  notes: string;
  companyId: string;
  companyName: string;
  active: boolean;
}

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  createdAt?: any;
  companyId?: string;
  companyName?: string;
}

export interface UserCredential {
  id: string;
  username: string;
  password: string;
  displayName: string;
  role: UserRole;
  associatedEmail: string;
  companyId?: string;
  companyName?: string;
  // Linha de atuação (utils/lineScope.ts): "" = todas; "CARGA" = só a linha de
  // carga e seus acessórios; "PASSEIO" = tudo menos carga. Ausente = todas.
  lineScope?: LineScope;
  createdAt: any;
}

export interface StockItem {
  id: string; // Document ID
  sku: string; // Custom Product ID / SKU
  brand: string;
  model: string;
  size: string;
  quantity: number;
  // Quantidade presa por reservas de transferencia (pedidos aprovados que ainda
  // nao sairam fisicamente). Nunca sai daqui por venda/baixa: o saldo LIVRE do
  // pneu e `quantity - reservedQuantity` (ver `availableQuantity` em utils.ts).
  // Ausente nos documentos antigos — sempre leia com `?? 0`.
  reservedQuantity?: number;
  price: number; // Legacy or base price
  priceCash?: number;
  priceInstallment?: number;
  // Quanto a loja PAGOU no pneu — nao e preco de venda e nunca aparece no
  // catalogo publico nem para o vendedor. Quem preenche e quem responde pela
  // loja (o alimentador dono da empresa, ou o admin), na tela de Cadastros e
  // Ajustes: e o numero que transforma "capital imobilizado" e margem em conta
  // de verdade, em vez de repetir o preco de venda.
  // Ausente em todo o estoque cadastrado antes deste campo — sempre leia com
  // `?? 0` e trate 0 como "custo nao informado", nunca como custo zero.
  costPrice?: number;
  // ── Promoção (preço promocional DESTA loja) ──
  // Mora AO LADO do preço normal, sem substituí-lo: enquanto vale, as telas
  // mostram e vendem pelo promocional; quando vence, o normal volta sozinho —
  // sem rotina agendada, porque nada foi sobrescrito. E a sincronização com o
  // ERP, que reescreve o preço normal, não apaga a promoção. A regra de quando
  // ela vale está em `activePromo` (utils.ts) — leia sempre por lá.
  promoPrice?: number;             // à vista na promoção (0/ausente = sem promoção)
  promoPriceInstallment?: number;  // a prazo na promoção (0/ausente = o a prazo normal)
  promoUntil?: string | null;      // último dia, inclusive ("2026-10-31"); null = sem prazo
  promoSetAt?: string;             // quando foi criada ou alterada (ISO, informativo)
  promoSetBy?: string;             // quem criou ou alterou
  notes: string;
  description?: string; // Product description
  // Imagem ANTIGA, por link (o formulário colava uma URL ou escolhia uma
  // ilustração genérica). Continua sendo lida para não sumir de quem já tinha;
  // a foto de verdade do pneu é a de baixo.
  imageUrl?: string;
  // ── Fotos do pneu (tiradas pelo dono da loja) ──
  // As fotos moram em `stock_photos/{id deste documento}` — ver
  // utils/productPhotos.ts. Aqui fica só o que a LISTA precisa: quantas são e a
  // capa em miniatura (JPEG de poucos KB). Ausentes nos documentos antigos.
  photoCount?: number;
  photoThumb?: string;
  // ── Linha e estoque mínimo ──
  // Linha escolhida na ficha (Passeio, Carga, Agrícola/Industrial, Acessórios).
  // Vazio = descobrir pela medida e descrição — ver utils/productLine.ts. Os
  // documentos antigos não têm o campo, e é assim que eles devem ficar.
  line?: ProductLine | "";
  // Saldo em que o produto entra no alerta de reposição. 0/ausente = o padrão
  // (DEFAULT_MIN_STOCK em utils.ts): pneu de caminhão, protetor e pneu de carro
  // não têm o mesmo ponto de compra.
  minStock?: number;
  // ── Ficha técnica (pneu de carga) e DOT ──
  // Vazio/0 = o sistema lê da descrição ("DIR", "16PR", "149/146L"). O que o
  // dono preenche na ficha sempre vence — ver utils/tireSpec.ts.
  truckPosition?: TruckPosition | "";
  plyRating?: number;
  loadIndex?: string;
  tubeType?: TubeType | "";
  // DOTs (semana+ano, "2125") dos lotes deste produto, do mais antigo para o
  // mais novo. Vale para qualquer pneu, não só de carga.
  dot?: string[];
  // ── Dados da compra ──
  // Pedido ou nota fiscal, fornecedor e observação da compra que trouxe o pneu
  // para a loja — pedido da loja de carga (Itabuna Pneus, 01/12/2026), pedidos
  // no cadastro de pneu de carga e preenchidos sozinhos na importação da NF-e.
  // A mesma informação vai para a entrada no histórico (docNumber, partyName e
  // observation do movimento). Vazios nos produtos antigos.
  purchaseDoc?: string;
  supplier?: string;
  purchaseNote?: string;
  userId: string;
  userEmail: string;
  companyId?: string;
  companyName?: string;
  createdAt: any;
  updatedAt: any;
}

// Uma foto de pneu, já reduzida e comprimida no aparelho de quem tirou.
export interface ProductPhoto {
  id: string;
  dataUrl: string;      // JPEG em base64 ("data:image/jpeg;base64,...")
  width: number;
  height: number;
  addedAt: string;      // ISO
  addedByUid: string;
  addedByName: string;
}

// Documento `stock_photos/{stockItemId}`: todas as fotos de UM documento de
// estoque. A primeira é a capa.
export interface ProductPhotosDoc {
  stockItemId: string;
  companyId: string;
  sku: string;
  photos: ProductPhoto[];
  updatedAt?: any;
  updatedByUid?: string;
  updatedByName?: string;
}

export interface MovementLog {
  id: string;
  sku: string;
  brand: string;
  model: string;
  size: string;
  type: "ENTRADA" | "SAIDA" | "IMPORTACAO" | "AJUSTE" | "TRANSFERENCIA_SAIDA" | "TRANSFERENCIA_ENTRADA";
  quantity: number; // positive or negative
  balanceAfter: number;
  userId: string;
  userEmail: string;
  companyId?: string;
  companyName?: string;
  timestamp: any;
  reason: string;
  transferId?: string; // Cross-reference to the transfers/{id} doc that generated this entry

  // ── Campos gravados pelo módulo de Entrada e Saída (StockFlow) ──
  // Todos os itens de uma mesma operação compartilham o mesmo operationId,
  // o que permite reagrupar a operação inteira no histórico (e estorná-la).
  stockItemId?: string;   // id do documento em stock/{id} que foi movimentado
  operationId?: string;
  operationReason?: string; // Motivo escolhido (Compra, Venda, Garantia, Perda...)
  docNumber?: string;       // Nota fiscal / OS / pedido
  partyName?: string;       // Fornecedor (entrada) ou cliente (saída)
  partyDoc?: string;        // CPF/CNPJ do fornecedor/cliente
  vehiclePlate?: string;    // Placa do veículo (saída)
  observation?: string;     // Observação livre da operação
  unitPrice?: number;       // Custo/preço unitário praticado na operação
  totalAmount?: number;     // unitPrice * quantidade do item
  reversalOf?: string;      // operationId estornado por este registro
  // Formas de pagamento da venda (saída "Venda"), operação inteira. Ausente =
  // venda sem forma de pagamento informada (antes deste campo existir).
  payments?: PaymentSplit[];
  // ── Avaria / garantia (operação inteira, como payments) ──
  // Só preenchidos no lançamento de avaria/garantia (utils/occurrences.ts).
  // Ausentes nas operações comuns e em tudo que foi gravado antes do campo.
  damageType?: string;          // "Corte / rasgo", "Bolha na lateral"...
  damageDisposition?: string;   // destino do pneu avariado ("Descartado", "Recupagem"...)
  damageResponsible?: string;   // quem/pelo que foi danificado (texto livre)
  warrantyProtocol?: string;    // nº do processo/protocolo no fornecedor
  warrantySupplier?: string;    // fornecedor da garantia (separado do cliente)
  warrantyStatus?: string;      // status NO LANÇAMENTO (o que anda é warranty_cases)
  warrantyOutcome?: string;     // retorno de garantia: como voltou ao estoque
  // Quem pediu e quem aprovou uma baixa (fila de aprovação); gravado junto.
  requestedByUid?: string;
  requestedByName?: string;
  approvedByUid?: string;
  approvedByName?: string;

  // Registro recriado depois dos fatos pela regularização de transferências
  // (o pneu já tinha sido movimentado; só a linha do histórico faltava). O
  // saldo gravado é o do momento da regularização, não o da assinatura.
  rebuilt?: boolean;

  // Gravado pela sincronização com o relatório do ERP (produto novo ou acerto
  // de saldo). Não é compra nem venda feita na loja.
  erpSyncId?: string;
}

// ─────────────────────────────────────────────────────────────────
// Módulo de Entrada e Saída de Pneus (StockFlow)
// ─────────────────────────────────────────────────────────────────
export type StockFlowType = "ENTRADA" | "SAIDA";

export interface StockFlowItemInput {
  stockItemId: string;
  quantity: number;  // sempre positivo — o sinal é definido pelo tipo da operação
  unitPrice?: number;
}

// ─────────────────────────────────────────────────────────────────
// Forma de pagamento da venda
//
// O sistema não sabia COMO a venda foi paga — sem isso, as Premissas de
// cálculo (imposto + taxa por forma de pagamento, média ponderada em vendas
// com mais de uma forma) não tinham o que calcular. Uma venda pode ser
// dividida em várias formas: cada PaymentSplit diz a forma e o valor pago
// nela; a soma dos valores deve fechar o total da venda. O conjunto vale
// para a operação inteira (não por pneu).
// Vendas antigas não têm o campo: `payments` ausente = forma não informada.
// ─────────────────────────────────────────────────────────────────
export type PaymentMethod =
  | "PIX_DINHEIRO"         // Pix / Dinheiro
  | "CARTAO_CREDITO"       // Cartão de crédito
  | "CARTAO_DEBITO"        // Cartão de débito
  | "BOLETO_1X"
  | "BOLETO_2X"
  | "BOLETO_3X"
  | "BOLETO_4X"
  | "BOLETO_5X"
  | "BOLETO_6X"
  | "BOLETO_7X"
  | "BOLETO_8X"
  | "DUPLICATA_PROMISSORIA";

export interface PaymentSplit {
  method: PaymentMethod;
  amount: number; // valor pago nesta forma (R$); somando as formas = total da venda
}

// Premissas de cálculo dos relatórios (imposto s/ venda + taxa por forma de
// pagamento, em %). Valem para qualquer mês; valores padrão em
// utils/calculationAssumptions.ts; padrão restaurado com "Restaurar padrão".
export interface CalculationAssumptions {
  impostoSobreVenda: number;
  boleto1x: number;
  boleto2x: number;
  boleto3x: number;
  boleto4x: number;
  boleto5x: number;
  boleto6x: number;
  boleto7x: number;
  boleto8x: number;
  duplicataPromissoria: number;
  cartaoCredito: number;
  cartaoDebito: number;
  pixDinheiro: number;
}

export interface StockFlowPayload {
  type: StockFlowType;
  items: StockFlowItemInput[];
  reason: string;          // motivo/categoria da operação
  docNumber?: string;
  partyName?: string;
  partyDoc?: string;
  vehiclePlate?: string;
  observation?: string;
  // Formas de pagamento da venda (só saída "Venda"). Ver PaymentSplit.
  payments?: PaymentSplit[];
  // Avaria/garantia — os mesmos campos do MovementLog, operação inteira.
  // Só um dos grupos vem preenchido, conforme o motivo (utils/occurrences.ts).
  damageType?: string;
  damageDisposition?: string;
  damageResponsible?: string;
  warrantyProtocol?: string;
  warrantySupplier?: string;
  warrantyStatus?: string;
  warrantyOutcome?: string;
}

export interface StockFlowResultItem {
  sku: string;
  brand: string;
  model: string;
  size: string;
  quantity: number;       // quantidade movimentada (positiva)
  balanceBefore: number;
  balanceAfter: number;
  unitPrice: number;
  totalAmount: number;
  companyName: string;
}

// Retorno da gravação — alimenta a tela de sucesso e o comprovante impresso.
export interface StockFlowResult {
  operationId: string;
  type: StockFlowType;
  // true quando a operacao virou um PEDIDO e nada saiu do estoque ainda. Toda
  // saida nasce assim: a tela tem que mostrar "aguardando aprovacao" em vez de
  // imprimir um comprovante de baixa que ainda nao aconteceu.
  pendingApproval?: boolean;
  items: StockFlowResultItem[];
  totalUnits: number;
  totalAmount: number;
  reason: string;
  docNumber: string;
  partyName: string;
  partyDoc: string;
  vehiclePlate: string;
  observation: string;
  companyName: string;
  userName: string;
  date: string;
  // Avaria/garantia do lançamento, para o comprovante impresso contar a
  // mesma história do histórico. "" fora de avaria/garantia.
  damageType?: string;
  damageDisposition?: string;
  damageResponsible?: string;
  warrantyProtocol?: string;
  warrantySupplier?: string;
  warrantyStatus?: string;
  warrantyOutcome?: string;
}

// Resultado da regularização do histórico: recria em `movements` as linhas de
// transferência que faltam, sem tocar em saldo (o estoque já foi movimentado
// quando o pedido foi assinado).
export interface TransferSyncResult {
  scanned: number;     // pedidos verificados no servidor
  alreadyOk: number;   // pedidos que já tinham o registro completo
  repaired: number;    // pedidos que ganharam registros de volta
  created: number;     // linhas de movimento recriadas
  blocked: number;     // pedidos de outra empresa (sem permissão para gravar)
}

// ─────────────────────────────────────────────────────────────────
// Inter-company Stock Transfer (dual signature + scheduling)
// ─────────────────────────────────────────────────────────────────
// SOLICITADO/RECUSADO pertencem ao fluxo de PEDIDO (pull): a empresa que PRECISA
// dos pneus abre a solicitacao e a empresa que os TEM decide. Os demais status
// pertencem ao fluxo de ENVIO (push), em que a origem ja despacha por conta propria.
export type TransferStatus =
  | "SOLICITADO"
  | "RECUSADO"
  | "AGENDADO"
  | "PENDENTE"
  | "EM_TRANSITO"
  | "CONCLUIDO"
  | "CANCELADO";

// Como o pedido nasceu:
//  ENVIO       — a ORIGEM decidiu mandar (fluxo historico, ja vira PENDENTE/AGENDADO).
//  SOLICITACAO — o DESTINO pediu; nasce SOLICITADO e depende do aval da origem.
export type TransferRequestKind = "ENVIO" | "SOLICITACAO";

// ─────────────────────────────────────────────────────────────────
// Reserva de cliente
//
// Destino sentinela usado quando um VENDEDOR separa um pneu do estoque de uma
// loja para um cliente final — e nao para outra filial. Nao existe documento em
// `companies` com este id, e nenhum usuario pertence a ele: por isso um pedido
// com este destino NUNCA entra no fluxo de assinatura/recebimento (ninguem
// poderia assinar a chegada). Ele nasce SOLICITADO e JA PRENDE O PNEU: a mesma
// transacao que grava o pedido soma `reservedQuantity` no documento de estoque,
// entao o pneu aparece como reservado para todo mundo desde o primeiro segundo.
// O que a confirmacao faz nao e prender — e dar a BAIXA.
//
// EXCECAO — vendedor de outra filial:
// se quem abriu a reserva pertence a uma loja DIFERENTE da dona do pneu
// (`requestedByCompanyId != sourceCompanyId`), o pneu esta numa loja e o cliente
// esta em outra: encerrar a venda na origem nao entregaria nada a ninguem. Nesse
// caso, depois dos DOIS avais (dono da origem + administrador), o destino troca
// de 'CLIENTE' para a loja do vendedor e o pedido deixa de ser reserva de
// cliente para virar uma transferencia comum — quatro assinaturas, saldo
// reservado na origem ate o despacho. O `customerName` permanece no documento
// como registro de para quem o pneu esta indo, e e ele que a tela usa para
// continuar mostrando "reserva de cliente" depois da conversao (ver
// `isReservationOrder` abaixo).
//
// `isCustomerReservation` continua respondendo pelo ESTADO ATUAL do pedido:
// depois da conversao ela e falsa, que e exatamente o que libera as assinaturas.
// ─────────────────────────────────────────────────────────────────
export const CLIENTE_COMPANY_ID = "CLIENTE";

export function isCustomerReservation(
  t: { destinationCompanyId?: string } | null | undefined
): boolean {
  return t?.destinationCompanyId === CLIENTE_COMPANY_ID;
}

// ─────────────────────────────────────────────────────────────────
// Reserva de cliente: os DOIS caminhos
//
// O que separa um caso do outro e uma unica pergunta: o pneu ja esta na loja
// onde o vendedor atende?
//
//  • MESMA LOJA (`requestedByCompanyId` == `sourceCompanyId`, ou vendedor sem
//    loja vinculada) — o pneu esta na prateleira do lado. Ele e PRESO no
//    instante do pedido (reserva ativa + `reservedQuantity` somado no estoque),
//    fica marcado como reservado para todo mundo, e UMA confirmacao — do dono
//    da loja ou do administrador — da a BAIXA definitiva e registra a venda.
//
//  • OUTRA LOJA (`requestedByCompanyId` != `sourceCompanyId`) — o pneu esta numa
//    filial e o cliente esta em outra, entao a reserva so serve se o pneu
//    viajar. Ele tambem e preso no instante do pedido, mas o pedido depende de
//    DUAS confirmacoes obrigatorias: a do DONO da loja que tem o pneu e a do
//    ADMINISTRADOR. Quando as duas existem, o destino deixa de ser o balcao e
//    passa a ser a loja do vendedor: dali em diante e uma transferencia comum,
//    com as quatro assinaturas, e a baixa acontece no despacho.
// ─────────────────────────────────────────────────────────────────

// Uma reserva cujo pneu pertence a OUTRA loja — a que exige dupla aprovacao.
// Responde pelo pedido AINDA EM ANALISE: depois de convertido o destino ja nao
// e mais 'CLIENTE' e a resposta vira falsa (use `isReservationOrder` para
// reconhecer o pedido em qualquer fase da vida dele).
export function isCrossStoreReservation(
  t: { destinationCompanyId?: string; sourceCompanyId?: string; requestedByCompanyId?: string } | null | undefined
): boolean {
  return (
    isCustomerReservation(t) &&
    !!t?.requestedByCompanyId &&
    t.requestedByCompanyId !== t.sourceCompanyId
  );
}

// Reserva de cliente em QUALQUER fase — inclusive depois de virar transferencia.
// O `customerName` e o que denuncia a origem do pedido: transferencia comum
// nenhuma carrega nome de cliente.
export function isReservationOrder(
  t: { destinationCompanyId?: string; customerName?: string } | null | undefined
): boolean {
  return isCustomerReservation(t) || !!(t?.customerName || "").trim();
}

// Quais avais uma reserva ainda precisa para sair do lugar.
export function reservationApprovalState(t: TransferOrder | null | undefined): {
  needsDual: boolean;
  hasSource: boolean;
  hasAdmin: boolean;
  complete: boolean;
} {
  const needsDual = isCrossStoreReservation(t);
  const hasSource = !!t?.sourceApprovedByUid;
  const hasAdmin = !!t?.adminApprovedByUid;
  return {
    needsDual,
    hasSource,
    hasAdmin,
    complete: needsDual ? hasSource && hasAdmin : hasSource || hasAdmin
  };
}

// Reserva de estoque presa por um pedido de transferencia.
//
// Enquanto `active` for true, a quantidade de cada item esta somada em
// `reservedQuantity` no documento de estoque da ORIGEM, e portanto indisponivel
// para venda/baixa.
//
// Ela NASCE em tres pontos, sempre na mesma transacao que grava o pedido:
//   • na CRIACAO de um ENVIO aberto pela propria loja de origem — o pneu ja sai
//     do saldo vendavel no instante em que o pedido existe, sem assinatura nenhuma;
//   • na CRIACAO de uma RESERVA DE CLIENTE por um vendedor — de qualquer loja,
//     inclusive de outra filial. E o que faz "o vendedor reservou" ser visivel
//     para todos na hora, sem depender de ninguem confirmar nada;
//   • na APROVACAO de uma SOLICITACAO entre filiais aberta pelo DESTINO, que nao
//     escreve no estoque alheio na hora de pedir.
//
// E e liberada no despacho (o pneu sai de verdade), no cancelamento, na
// liberacao manual pela origem e na exclusao do pedido por um administrador.
export interface TransferReservation {
  active: boolean;
  reservedByUid: string;
  reservedByName: string;
  reservedAt: any;
  releasedAt?: any;
  releasedReason?: string;
}

export interface SignatureRecord {
  signedByUid: string;
  signedByEmail: string;
  signedByName: string;
  signedAt: any; // serverTimestamp()
  signatureDataUrl: string; // PNG base64 drawn via react-signature-canvas
  // Como a assinatura foi coletada. Fica no comprovante impresso: uma via
  // assinada em papel e fotografada tem valor diferente de uma assinada na tela.
  method?: SignatureMethod;
}

export type SignatureMethod = "DESENHO" | "LINK" | "FOTO";

// ─────────────────────────────────────────────────────────────────
// Assinatura do motorista por link publico
//
// O motorista nao tem login. Quem opera gera um destes documentos, manda o
// link por WhatsApp, e o motorista assina numa pagina publica. O token e o
// proprio id do documento — aleatorio e longo. O documento carrega uma copia
// do que o motorista precisa ver, para a colecao `transfers` continuar
// fechada para quem nao esta autenticado.
// ─────────────────────────────────────────────────────────────────
export type SignatureRequestStatus = "PENDENTE" | "ASSINADO" | "APLICADO" | "CANCELADO";

export interface SignatureRequestItem {
  sku: string;
  brand: string;
  model: string;
  size: string;
  quantity: number;
}

export interface SignatureRequest {
  id: string; // = token
  transferId: string;
  stage: "DISPATCH" | "ARRIVAL"; // retirada na origem ou entrega no destino
  sourceCompanyName: string;
  destinationCompanyName: string;
  items: SignatureRequestItem[];
  totalUnits: number;
  driverName: string;         // informado por quem gerou o link
  signedDriverName: string;   // confirmado pelo proprio motorista
  requestedByName: string;
  status: SignatureRequestStatus;
  signatureDataUrl: string;
  createdAt: any;
  expiresAt: any;
  signedAt?: any;
  appliedAt?: any;
  cancelledAt?: any;
}

export interface TransferOrderItem {
  sourceStockItemId: string;
  destinationStockItemId?: string | null; // resolved only when receipt is signed
  sku: string;
  brand: string;
  model: string;
  size: string;
  quantity: number; // immutable after creation
}

// Dados conferidos na CONFIRMACAO da venda de uma reserva de cliente.
//
// Quem reserva e o vendedor, no balcao, quase sempre com o cliente na frente e
// sem a OS aberta ainda. Quem confirma e da a baixa e o dono da loja, depois —
// e e nesse momento que existe numero de OS, placa do carro e o nome do cliente
// como ele vai sair na nota. Antes, tudo isso ficava travado no que o vendedor
// digitou: o historico de saidas nascia com "Cliente: Jo" e sem documento
// nenhum, e nao havia onde corrigir.
//
// `unitPrices` e por item (chave = sourceStockItemId). Vazio ou ausente = usa o
// preco a vista do cadastro do pneu, que e o que o sistema sempre fez.
export interface SaleDetails {
  customerName?: string;
  customerDoc?: string;    // CPF / CNPJ
  docNumber?: string;      // OS, pedido ou nota
  vehiclePlate?: string;
  observation?: string;
  unitPrices?: Record<string, number>;
  // Forma(s) de pagamento da venda (opcional), como em Entradas e Saídas.
  // Vai para os movimentos da venda — é de lá que o relatório de Vendas tira a
  // taxa de cada forma. Sem ela, a venda sai como "forma não informada".
  payments?: PaymentSplit[];
}

export interface TransferOrder {
  id: string;

  // Companies involved
  sourceCompanyId: string;
  sourceCompanyName: string;
  destinationCompanyId: string;
  destinationCompanyName: string;
  
  items: TransferOrderItem[];

  reason: string;
  status: TransferStatus;
  scheduledFor: any | null; // Timestamp, or null for immediate transfers

  // Ausente nos pedidos criados antes do fluxo de solicitacao: trate como "ENVIO".
  requestKind?: TransferRequestKind;

  // Reserva de estoque na origem. null/ausente = nada preso.
  reservation?: TransferReservation | null;

  // Quem deu o aval na solicitacao (fluxo SOLICITACAO -> PENDENTE/AGENDADO).
  // Numa reserva de dupla aprovacao, e quem deu o SEGUNDO aval — o que
  // efetivamente destravou o pedido.
  approvedByUid?: string;
  approvedByName?: string;
  approvedAt?: any;

  // ── Avais de uma reserva aberta por VENDEDOR ──────────────────────
  // Guardados separados porque a reserva de pneu de OUTRA loja exige os DOIS
  // (ver isCrossStoreReservation): o dono da loja que tem o pneu confirma que
  // abre mao dele, e o administrador confirma a transferencia entre filiais.
  // Enquanto faltar um, o pedido fica em SOLICITADO com o pneu preso.
  sourceApprovedByUid?: string;   // dono (alimentador) da loja de ORIGEM
  sourceApprovedByName?: string;
  sourceApprovedAt?: any;
  adminApprovedByUid?: string;    // administrador do sistema
  adminApprovedByName?: string;
  adminApprovedAt?: any;

  // Reserva de cliente (destino CLIENTE_COMPANY_ID): nome do cliente informado
  // pelo vendedor. Vira o `partyName` do movimento de saida quando a venda fecha.
  customerName?: string;

  // O que quem confirmou a venda conferiu/corrigiu na hora da baixa. O vendedor
  // reserva no meio do atendimento e nem sempre tem a OS, a placa ou o nome
  // completo do cliente; quem fecha, tem. Fica gravado no pedido para a nota
  // bater com o historico depois.
  sale?: SaleDetails | null;

  // Loja a que o vendedor esta vinculado no momento do pedido. Guardado no
  // documento porque a loja que recebe a solicitacao precisa saber se quem pediu
  // e da casa ou de outra filial — e o perfil do vendedor pode mudar depois.
  // Vazio quando o vendedor nao tem empresa vinculada ("Todas as Empresas").
  requestedByCompanyId?: string;
  requestedByCompanyName?: string;

  // Quem fechou a venda de uma reserva de cliente (a loja de origem).
  saleCompletedByUid?: string;
  saleCompletedByName?: string;
  saleCompletedAt?: any;

  // Quem recusou a solicitacao
  rejectedByUid?: string;
  rejectedByName?: string;
  rejectedAt?: any;
  rejectReason?: string;

  // Who requested it
  requestedByUid: string;
  requestedByEmail: string;
  requestedByName: string;
  requestedAt: any;

  // Legacy dual signatures (for backwards compatibility)
  delivery?: SignatureRecord | null; // Signed by someone from the source company
  receipt?: SignatureRecord | null; // Signed by someone from the destination company

  // New 4-signature process
  // A via do motorista chega DEPOIS da via interna (por link publico ou foto do
  // papel assinado), entao ela e opcional enquanto a coleta esta em andamento.
  dispatch?: {
    sender: SignatureRecord;
    driver?: SignatureRecord | null;
  } | null;

  arrival?: {
    receiver: SignatureRecord;
    driver?: SignatureRecord | null;
  } | null;

  // Cancellation / admin reversal
  cancelledByUid?: string;
  cancelledByName?: string;
  cancelledAt?: any;
  cancelReason?: string;

  createdAt: any;
  updatedAt: any;
}

// ─────────────────────────────────────────────────────────────────
// Notification Center (bell icon): in-app events derived from
// real-time transfer/stock changes, persisted per-user in localStorage.
// ─────────────────────────────────────────────────────────────────
export type NotificationType =
  | "TRANSFER_ACTION_REQUIRED"
  | "TRANSFER_UPDATE"
  | "TRANSFER_COMPLETED"
  | "TRANSFER_CANCELLED"
  | "STOCK_LOW"
  | "STOCK_OUT"
  // Fila de baixa. Sem estes dois, a fila so aparecia para quem ja estava com o
  // sistema aberto e olhava para o menu — e cada pedido parado e um pneu preso
  // que a loja nao pode vender.
  | "EXIT_PENDING"      // chegou um pedido que VOCE pode decidir
  | "EXIT_DECIDED";     // o SEU pedido foi aprovado ou recusado

export interface AppNotification {
  id: string; // stable, e.g. `transfer:{id}:{status}` — dedupes re-fires of the same event
  type: NotificationType;
  title: string;
  message: string;
  createdAt: number; // epoch millis
  read: boolean;
  refId?: string; // transferId or stockItemId, for click-through context
  targetTab?: "transfers" | "reservations" | "unified" | "inventory" | "exit-approvals";
}

// ─────────────────────────────────────────────────────────────────
// Sugestões de compra (o que o cliente procurou e a loja não tinha)
//
// O vendedor é a única pessoa que ouve o pedido que o estoque não
// atendeu — e essa informação morria no balcão. Aqui ela vira um
// documento endereçado ao DONO DA LOJA (`companyId`), que é quem
// decide o que comprar. Não mexe em estoque nem em saldo: é um
// recado com fila e desfecho, não uma reserva.
// ─────────────────────────────────────────────────────────────────
export type SuggestionStatus = "ABERTA" | "ATENDIDA" | "ARQUIVADA";

export interface Suggestion {
  id: string;

  // Loja que RECEBE o recado. É o dono dela que vê a aba Sugestões —
  // normalmente a loja do vendedor, mas ele pode endereçar a outra
  // filial (ou ser um vendedor sem loja fixa, e aí precisa escolher).
  companyId: string;
  companyName: string;

  // O pneu procurado. Só a medida é obrigatória: é o que o cliente
  // sempre sabe dizer, e o mínimo para o dono cotar com o fornecedor.
  size: string;
  brand?: string;
  model?: string;
  quantity: number;

  // O cliente, para a loja conseguir retornar quando o pneu chegar.
  customerName?: string;
  customerContact?: string;
  note?: string;

  // Quem mandou
  requestedByUid: string;
  requestedByName: string;
  requestedByEmail?: string;
  requestedByRole?: UserRole;
  requestedByCompanyId?: string;   // a loja de origem do vendedor
  requestedByCompanyName?: string;
  createdAt: any;

  // Desfecho, dado pelo dono da loja
  status: SuggestionStatus;
  resolvedAt?: any;
  resolvedByUid?: string;
  resolvedByName?: string;
  resolutionNote?: string;
}

// ─────────────────────────────────────────────────────────────────
// Pedido de baixa (fila de aprovação)
//
// NENHUMA saída reduz estoque direto. Quem opera o balcão abre um PEDIDO; o
// pneu é PRESO no mesmo instante (`reservedQuantity`), e a baixa só acontece
// num segundo passo, deliberado, feito pelo dono da loja ou por um administrador.
//
// QUEM ABRE PEDIDO DE BAIXA: o dono da loja e o administrador. O VENDEDOR NÃO —
// ele não dá baixa em nada, ele RESERVA (ver TransferOrder com destino
// CLIENTE_COMPANY_ID, mais acima). A baixa da reserva dele é fechada pelo dono,
// e é lá que mora a conferência de duas pessoas no fluxo do vendedor.
//
// Por que prender o pneu já no pedido, antes de qualquer aprovação: entre o
// pedido e a decisão podem passar horas, e nesse intervalo o mesmo pneu não
// pode ser prometido duas vezes. É a mesma mecânica da reserva de cliente —
// e é ela que as regras do Firestore usam como PROVA de que a baixa passou
// pela fila: uma saída só pode descontar `quantity` na mesma escrita em que
// desconta `reservedQuantity`. Baixa direta, sem pedido, o banco recusa.
// ─────────────────────────────────────────────────────────────────
export type StockExitStatus = "PENDENTE" | "APROVADO" | "RECUSADO" | "CANCELADO";

// De onde o pedido nasceu. Muda só o texto que aparece na fila e no histórico —
// o efeito no estoque é o mesmo em todos.
export type StockExitOrigin =
  | "BALCAO"        // venda/saída pelo módulo de Entrada e Saída ou pelo caixa
  | "RAPIDA"        // botão −1 na listagem do celular
  | "CONTAGEM"      // edição do cadastro ou célula da planilha que reduziu o saldo
  | "EXCLUSAO";     // zerar um produto para poder excluí-lo

export interface StockExitItem {
  stockItemId: string;
  sku: string;
  brand: string;
  model: string;
  size: string;
  quantity: number;      // sempre positiva
  unitPrice: number;
  // Saldo do documento no instante do PEDIDO. Não é usado para gravar nada —
  // a baixa relê o saldo na aprovação. Serve para quem aprova enxergar se o
  // estoque mudou desde que o pedido foi aberto.
  balanceAtRequest: number;
}

export interface StockExitRequest {
  id: string;

  companyId: string;
  companyName: string;

  origin: StockExitOrigin;
  items: StockExitItem[];
  totalUnits: number;
  totalAmount: number;

  // Mesmos campos da operação de saída, para o movimento sair completo quando
  // a baixa for aplicada.
  reason: string;
  docNumber: string;
  partyName: string;
  partyDoc: string;
  vehiclePlate: string;
  observation: string;
  // Formas de pagamento da venda (operação inteira). Ver PaymentSplit.
  payments?: PaymentSplit[];
  // Avaria/garantia declarados na abertura do pedido: acompanham o pedido
  // até a aprovação e só então vão para o movimento (utils/occurrences.ts).
  damageType?: string;
  damageDisposition?: string;
  damageResponsible?: string;
  warrantyProtocol?: string;
  warrantySupplier?: string;
  warrantyStatus?: string;
  warrantyOutcome?: string;

  status: StockExitStatus;

  requestedByUid: string;
  requestedByEmail: string;
  requestedByName: string;
  requestedByRole: UserRole;
  requestedAt: any;

  // Quem decidiu. Nunca é a mesma pessoa que pediu — conferido no cliente e
  // repetido nas regras do Firestore.
  reviewedByUid?: string;
  reviewedByName?: string;
  reviewedAt?: any;
  reviewNote?: string;

  // `operationId` gerado quando a baixa foi de fato aplicada. É o que amarra
  // este pedido às linhas gravadas em `movements` e o que permite estorná-lo.
  operationId?: string;

  createdAt: any;
  updatedAt: any;
}

// O que as telas mandam para abrir um pedido.
export interface StockExitPayload {
  origin: StockExitOrigin;
  items: { stockItemId: string; quantity: number; unitPrice?: number }[];
  reason: string;
  docNumber?: string;
  partyName?: string;
  partyDoc?: string;
  vehiclePlate?: string;
  observation?: string;
  // Formas de pagamento da venda (saída "Venda"). Ver PaymentSplit.
  payments?: PaymentSplit[];
  // Avaria/garantia declarados na abertura (ver StockExitRequest).
  damageType?: string;
  damageDisposition?: string;
  damageResponsible?: string;
  warrantyProtocol?: string;
  warrantySupplier?: string;
  warrantyStatus?: string;
  warrantyOutcome?: string;
}

// Retorno da abertura do pedido — alimenta a tela de "pedido enviado".
export interface StockExitResult {
  id: string;
  totalUnits: number;
  totalAmount: number;
  companyName: string;
  items: StockExitItem[];
  reason: string;
  requestedByName: string;
  date: string;
}

// ─────────────────────────────────────────────────────────────────
// Processo de garantia (acompanhamento)
// ─────────────────────────────────────────────────────────────────
// Um documento por (loja, protocolo) em `warranty_cases/{companyId__protocolKey}`
// (utils/occurrences.ts). O movimento guarda a fotografia do lançamento —
// imutável, como toda auditoria; quem anda depois (enviado, aprovado,
// negado, creditado) é este documento. A saída de garantia abre o caso na
// aprovação da baixa; o retorno de garantia atualiza o mesmo caso em vez
// de abrir outro para o mesmo protocolo.
// ─────────────────────────────────────────────────────────────────
export type WarrantyCaseStatus = "ABERTO" | "ENVIADO" | "APROVADO" | "NEGADO" | "CREDITADO" | "ENCERRADO";

export interface WarrantyCase {
  id: string;
  protocol: string;
  protocolKey: string;
  status: WarrantyCaseStatus;
  supplierName?: string;
  customerName?: string;
  tireLabel?: string;
  notes?: string;
  companyId: string;
  companyName: string;
  openedAt?: any;
  createdAt?: any;
  updatedAt?: any;
  updatedByUid?: string;
  updatedByName?: string;
}

// Quem pode decidir sobre um pedido: o DONO da loja a que o pedido pertence, ou
// um administrador (qualquer loja).
//
// ── Por que o dono confirma o PRÓPRIO pedido ──────────────────────
// A primeira versão exigia que quem aprova fosse outra pessoa. Na prática isso
// travou a operação: o dono é quem mais atende, e na maioria das lojas ele é o
// único com acesso ao sistema — cada venda dele ficava parada esperando o
// administrador, inclusive no fim de semana.
//
// O dono responde pelo estoque da loja dele. Não existe "segunda pessoa" acima
// dele dentro da própria loja, então exigir uma era inventar um degrau que a
// operação não tem. O que a fila continua garantindo para ele é real: a baixa é
// um passo deliberado e separado, o pneu fica preso entre o pedido e a
// confirmação (ninguém vende o mesmo pneu duas vezes), e o histórico grava quem
// pediu e quem aprovou — quando são a mesma pessoa, isso aparece.
//
// A conferência por outra pessoa continua existindo onde ela de fato protege:
// um pedido aberto por alguém que NÃO é o dono daquela loja só sai com o aval
// do dono ou do administrador.
//
// Esta função é a definição única da regra; as regras do Firestore repetem a
// mesma condição do lado do servidor.
export function canReviewStockExit(
  exit: { companyId?: string; requestedByUid?: string; status?: StockExitStatus } | null | undefined,
  user: { uid: string; role: UserRole; companyId?: string } | null | undefined
): boolean {
  if (!exit || !user) return false;
  if (exit.status !== "PENDENTE") return false;
  if (user.role === "admin") return true;
  return (
    (user.role === "alimentador" || user.role === "user") &&
    !!user.companyId &&
    exit.companyId === user.companyId
  );
}

// ─────────────────────────────────────────────────────────────────
// Resultado da restauração de backup
//
// A restauração é uma operação de emergência, feita sob estresse — depois de
// alguém apagar algo por engano. Devolver um "pronto!" mudo é o pior momento
// possível para esconder o que aconteceu: quem restaura precisa ver, ANTES de
// confirmar e DEPOIS de aplicar, quantos itens foram criados, quantos
// atualizados e quantos ficaram de fora.
// ─────────────────────────────────────────────────────────────────
export interface RestorePreviewItem {
  sku: string;
  companyName: string;
  currentQuantity: number | null;  // null = não existe no estoque hoje
  backupQuantity: number;
  action: "CRIAR" | "ATUALIZAR" | "IGNORAR";
  note?: string;
}

export interface RestoreResult {
  created: number;
  updated: number;
  skipped: number;
  items: RestorePreviewItem[];
}

// ─────────────────────────────────────────────────────────────────
// Sincronização do estoque de uma loja com o relatório do ERP
//
// O arquivo é gerado por tools/estoque-time-sistemas.py a partir do PDF do ERP.
// O formato novo traz, além dos produtos, o cabeçalho do relatório — e é ele
// que transforma a antiga "injeção" (só cadastrava o que faltava) numa
// sincronização de verdade. Ver src/utils/erpSync.ts.
// ─────────────────────────────────────────────────────────────────
export interface ErpStockFileItem {
  sku: string;
  brand: string;
  model: string;
  size: string;
  quantity: number;
  price?: number;
  priceCash?: number;
  priceInstallment?: number;
  costPrice?: number;
  notes?: string;
  description?: string;
}

export interface ErpStockReport {
  system: string;        // "Time Sistemas" | "Listagem de Produtos"
  issuedAt: string;      // como sai impresso: "14/10/2026 08:17"
  issuedAtISO: string;   // com segundos e fuso: "2026-10-14T08:17:54-03:00"
  store: string;
  prefix: string;        // todo sku do arquivo é `${prefix}-${código no ERP}`
  sourceFile?: string;
  products: number;
  units: number;
  totalRetail?: number;
  totalWholesale?: number;
  filters?: Record<string, string>;
  // Relatório da loja INTEIRA (Grupo: Todos, Marca: Todas). Só com ele um
  // produto que não veio na lista pode ser zerado: um relatório tirado com
  // filtro de grupo zeraria tudo o que ficou fora do filtro.
  complete: boolean;
  // O relatório foi gerado com --substituir-custo: o custo de cada produto do
  // arquivo SUBSTITUI o custo que a loja já tem. Sem esta marca vale a regra
  // padrão, mais conservadora: só preenche quem está sem custo.
  replaceCost?: boolean;
  footerVerified?: boolean;
  generatedAt?: string;
}

export interface ErpStockFile {
  report: ErpStockReport | null; // null = arquivo antigo (só a lista de produtos)
  items: ErpStockFileItem[];
}

// SINCRONIZAR: o arquivo traz a hora do relatório — saldo e preço do ERP passam
//   a valer, produto novo é cadastrado e (relatório completo) o que sumiu zera.
// SO_CADASTRAR: arquivo antigo, sem a hora — o saldo não é mexido; só entra o
//   que falta e, do que já existe, atualiza custo (se vazio) e preço.
export type ErpSyncMode = "SINCRONIZAR" | "SO_CADASTRAR";

export type ErpSyncAction =
  | "CRIAR"        // não existe na loja
  | "ATUALIZAR"    // saldo, preço e/ou custo (por padrão só quando estava sem custo) mudam
  | "ZERAR"        // estava na loja, não está mais no relatório
  | "SEM_MUDANCA"
  | "CONFERIR"     // o sistema não decide sozinho: fica como está e vai para a lista
  | "IGNORAR";     // código duplicado — resolver antes

export interface ErpSyncPreviewItem {
  sku: string;
  label: string;
  action: ErpSyncAction;
  currentQuantity: number | null;  // null = não existe na loja
  reportQuantity: number | null;   // null = não está no relatório
  movedAfterReport: number;        // movimentado no sistema depois da emissão
  targetQuantity: number | null;   // saldo que fica (null = não mexe)
  priceBefore?: { cash: number; installment: number };
  priceAfter?: { cash: number; installment: number };
  // Custo do produto (0 = "não informado", ver costPrice em StockItem). Por
  // padrão o arquivo do ERP só PREENCHE quem está sem custo; com
  // report.replaceCost ele substitui o custo que já existe.
  costBefore?: number;
  costAfter?: number;
  quantityChanged: boolean;
  priceChanged: boolean;
  costChanged?: boolean;
  notes: string[];
}

export interface ErpSyncResult {
  mode: ErpSyncMode;
  applied: boolean;              // false = prévia, nada gravado
  syncId: string;
  companyName: string;
  report: ErpStockReport | null;
  created: number;
  updated: number;               // saldo, preço e/ou custo
  zeroed: number;
  unchanged: number;
  review: number;                // CONFERIR
  skipped: number;               // IGNORAR
  priceChanges: number;
  costChanges: number;           // produtos que estavam sem custo e receberam o do ERP
  movedAfterReport: number;      // produtos com movimentação depois do relatório
  productsBefore: number;
  unitsBefore: number;
  unitsAfter: number;
  conflicts: string[];           // gravação: sku cujo saldo mudou no meio (ficou de fora)
  items: ErpSyncPreviewItem[];
}

// ─────────────────────────────────────────────────────────────────
// Clientes do ERP (relatório de clientes do Time Sistemas)
//
// O relatório em PDF vira este JSON com tools/clientes-time-sistemas.py e é
// importado pela aba Cadastros e Ajustes → Fornecedores e Clientes, pelo
// botão "Importar clientes do ERP" (só administrador). Cada linha é um
// cliente da loja indicada em `source.store`.
// ─────────────────────────────────────────────────────────────────
export interface ErpCustomerRow {
  code?: string;      // código no ERP (vai para as observações)
  name: string;
  document?: string;  // CPF/CNPJ só com dígitos; a tela formata
  phone?: string;     // só dígitos; a tela formata
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  notes?: string;     // bairro, fantasia, RG/IE, telefone fixo…
}

export interface ErpCustomerFile {
  source: {
    system: string;
    store: string;
    issuedAt: string;
    total: number;    // clientes lidos do PDF (antes de juntar repetidos)
    unique: number;   // clientes únicos gravados no arquivo
    sourceFile?: string;
    generatedAt?: string;
  };
  customers: ErpCustomerRow[];
}
