import { MovementLog, StockFlowType, StockItem, Suggestion } from "./types";
import { isProductLine } from "./utils/productLine";
import { isTruckPosition, isTubeType } from "./utils/tireSpec";

// ──────────────────────────────────────────────────────────────
// Motivos sugeridos para movimentação de pneus, por tipo de operação.
//
// Vive aqui porque DUAS telas gravam entrada/saída: o módulo completo (aba
// Entradas e Saídas, operação com vários pneus) e o atalho por linha do
// Estoque Unificado. As duas precisam oferecer exatamente os mesmos motivos,
// senão o histórico fica com rótulos diferentes para a mesma coisa.
// O último item ("Outro") libera o campo de texto livre.
// ──────────────────────────────────────────────────────────────
export const STOCK_FLOW_REASONS: Record<StockFlowType, string[]> = {
  ENTRADA: [
    "Compra / Reposição",
    "Devolução de cliente",
    "Retorno de garantia",
    "Sobra de inventário",
    "Outro"
  ],
  SAIDA: [
    "Venda",
    "Garantia / Troca",
    "Uso interno / Frota",
    "Perda / Avaria",
    "Falta de inventário",
    "Outro"
  ]
};

// Atalhos de quantidade — pneu quase sempre entra/sai em par ou jogo completo.
export const QUICK_QTY = [1, 2, 4];

// Strips everything except digits, so "225/65 R17", "225 65 17" and
// "22565r17" all normalize to the same "2256517" — lets users search tire
// sizes without worrying about slashes, spaces, the "R", or case.
export function normalizeTireSize(value: string): string {
  return (value || "").replace(/[^0-9]/g, "");
}

// Fuzzy tire-size match: true if `query` (in any common format) is a
// substring of `itemSize` once both are reduced to digits only.
export function matchesTireSize(itemSize: string, query: string): boolean {
  const normalizedQuery = normalizeTireSize(query);
  if (normalizedQuery.length < 2) return false;
  return normalizeTireSize(itemSize).includes(normalizedQuery);
}

// ─────────────────────────────────────────────────────────────────
// Ordenação por MEDIDA (do menor para o maior)
//
// A medida é texto livre no cadastro ("205/65R15", "185 R14C",
// "205/45 ZR17", "LT31x10.50 R15LT"), então ordenar a string direto
// coloca "31x10.50" antes de "165/70" e joga um pneu de caminhonete
// para o topo da lista. Aqui a medida vira três números — largura,
// perfil e aro — e a comparação é numérica, na mesma ordem em que a
// medida é lida em voz alta.
//
// Largura em POLEGADAS (31x10.50) é convertida para mm (31" = 787mm)
// para caber na mesma régua das métricas. Medida sem perfil declarado
// ("185 R14C") assume 82, o perfil cheio dos comerciais — assim ela
// cai depois do 185/80 e antes do 195, que é onde a pessoa procura.
// Medida que não casa com nenhum formato vai para o fim (Infinity), nunca
// para o meio da lista sem explicação.
//
// CAMINHÃO, AGRÍCOLA E MÁQUINA também são polegada, só que escritos de outro
// jeito: "17.5-25", "12.4-24", "11.00 R22", "1000-20", "900/20", "1300 24".
// Eram 94 dos 698 produtos do sistema — todos os pneus grandes — e nenhum
// deles casava: metade caía no fim da lista sem ordem nenhuma e a outra
// metade era lida como milímetro, o que punha "750/16" (7.50-16, um pneu de
// caminhão estreito) na frente de um 295. Aqui os dois formatos viram
// polegada de verdade: "17.5-25" é 444mm e abre a lista; "750/16" é 190mm e
// fica onde deve. O código de três ou quatro dígitos ("1000-20" = 10.00-20)
// só é lido como polegada de 400 para cima — abaixo disso é largura em mm de
// pneu de passeio ("185/65"), e confundir os dois trocaria a lista inteira.
// ─────────────────────────────────────────────────────────────────
const NO_PROFILE = 82;
const INCH_TO_MM = 25.4;
const MIN_CODIGO_POLEGADA = 400;

export function tireSizeSortKey(size: string): { width: number; profile: number; rim: number } {
  const raw = (size || "").toUpperCase().replace(/,/g, ".");

  const rimMatch = raw.match(/R\s*(\d{2}(?:\.\d+)?)/);
  const rim = rimMatch ? parseFloat(rimMatch[1]) : Infinity;

  // 31x10.50 R15 — polegadas: o segundo número é a largura da banda,
  // não um perfil; serve só para desempatar dentro do mesmo 31".
  const inchMatch = raw.match(/(\d{2}(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)/);
  if (inchMatch) {
    return {
      width: parseFloat(inchMatch[1]) * INCH_TO_MM,
      profile: parseFloat(inchMatch[2]),
      rim
    };
  }

  // 12.5/80-18 · 14.9/24 — agrícola com perfil declarado. Vem antes das
  // outras de polegada porque "12.5/80" também casaria com elas, e aí o 80
  // (perfil) seria lido como aro.
  const agroMatch = raw.match(/(?:^|[^\d.])(\d{1,2}\.\d)\s*\/\s*(\d{2})(?:\s*-\s*(\d{2}))?(?![\d.])/);
  if (agroMatch) {
    return {
      width: parseFloat(agroMatch[1]) * INCH_TO_MM,
      profile: agroMatch[3] ? parseFloat(agroMatch[2]) : NO_PROFILE,
      rim: parseFloat(agroMatch[3] || agroMatch[2])
    };
  }

  // 17.5-25 · 12.4-24 · 9.5-24 · 7.50-16 · 11.00 R22 · 10.00 - 20
  const polMatch = raw.match(/(?:^|[^\d.])(\d{1,2}\.\d{1,2})\s*(?:-|\/|R)\s*(\d{1,2}(?:\.\d)?)(?![\d.])/);
  if (polMatch) {
    return { width: parseFloat(polMatch[1]) * INCH_TO_MM, profile: NO_PROFILE, rim: parseFloat(polMatch[2]) };
  }

  // 1000-20 · 900/20 · 1300 24 · 1400/24 — o mesmo pneu sem o ponto decimal.
  const codMatch = raw.match(/(?:^|[^\d.])(\d{3,4})\s*[-\/ ]\s*(\d{1,2}(?:\.\d)?)(?![\d.])/);
  if (codMatch && parseFloat(codMatch[1]) >= MIN_CODIGO_POLEGADA) {
    return {
      width: (parseFloat(codMatch[1]) / 100) * INCH_TO_MM,
      profile: NO_PROFILE,
      rim: parseFloat(codMatch[2])
    };
  }

  // "LT205/70 R15" e "P205/70 R15" — o prefixo de aplicação não entra na conta.
  const widthMatch = raw.match(/(?:^|[^0-9])(\d{3})(?:\s*\/|\s|$|[A-Z])/);
  const width = widthMatch ? parseFloat(widthMatch[1]) : Infinity;

  const profileMatch = raw.match(/\/\s*(\d{2,3})/);
  const profile = profileMatch ? parseFloat(profileMatch[1]) : NO_PROFILE;

  return { width, profile, rim };
}

export function compareTireSize(a: string, b: string): number {
  const ka = tireSizeSortKey(a);
  const kb = tireSizeSortKey(b);
  return (
    ka.width - kb.width ||
    ka.profile - kb.profile ||
    ka.rim - kb.rim ||
    (a || "").localeCompare(b || "")
  );
}

// Do MAIOR para o menor — a ordem em que a conferência de estoque é feita no
// galpão, começando pelos pneus grandes.
//
// Não é o inverso puro de compareTireSize: medida que o sistema não reconhece
// vale Infinity lá para cair no FIM da lista, e trocar o sinal a traria para a
// frente — o relatório abriria justamente com o que não tem medida. Aqui ela
// continua no fim, nos dois sentidos.
export function compareTireSizeDesc(a: string, b: string): number {
  const semMedidaA = Number.isFinite(tireSizeSortKey(a).width) ? 0 : 1;
  const semMedidaB = Number.isFinite(tireSizeSortKey(b).width) ? 0 : 1;
  return semMedidaA - semMedidaB || -compareTireSize(a, b);
}

// ─────────────────────────────────────────────────────────────────
// Saldo reservado x saldo livre
//
// Um pneu pode estar fisicamente no galpao e mesmo assim nao poder ser vendido:
// se uma transferencia aprovada o reservou para outra empresa, aquela quantidade
// fica presa em `reservedQuantity` ate o despacho (ou ate a reserva ser liberada).
// Todo lugar que da baixa/vende tem que raciocinar sobre o LIVRE, nunca sobre o
// total. Os documentos antigos nao tem o campo — por isso o `?? 0` aqui e nao
// espalhado por cada tela.
// ─────────────────────────────────────────────────────────────────
export function reservedQuantityOf(item: { reservedQuantity?: number } | null | undefined): number {
  const reserved = Number(item?.reservedQuantity) || 0;
  return reserved > 0 ? reserved : 0;
}

export function availableQuantity(
  item: { quantity?: number; reservedQuantity?: number } | null | undefined
): number {
  const total = Number(item?.quantity) || 0;
  return Math.max(0, total - reservedQuantityOf(item));
}

// ─────────────────────────────────────────────────────────────────
// Estoque mínimo (alerta de reposição)
//
// Era um 4 fixo, repetido em seis telas: 4 pneus de carro, 4 pneus de
// caminhão e 4 protetores de aro valiam o mesmo alerta. Agora cada produto
// pode ter o seu mínimo na ficha; sem ele, vale o padrão de sempre. Toda tela
// que fala em "estoque baixo" pergunta por aqui.
// ─────────────────────────────────────────────────────────────────
export const DEFAULT_MIN_STOCK = 4;

export function minStockOf(item: { minStock?: number } | null | undefined): number {
  const value = Number(item?.minStock);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_MIN_STOCK;
}

// `qty` é o saldo que a tela usa — físico ou livre, cada uma tem o seu motivo.
export function isLowStock(item: { minStock?: number } | null | undefined, qty: number): boolean {
  return qty <= minStockOf(item);
}

// ─────────────────────────────────────────────────────────────────
// Documento de estoque do Firestore -> StockItem.
//
// Existe UMA funcao para isso porque existiam DUAS copias desta conversao —
// uma no App e outra no catalogo publico — e elas divergiram: a do App nao
// mapeava `priceCash` nem `priceInstallment`. O preco a prazo era gravado
// certinho no banco e nunca voltava para a tela, que entao caia no
// `|| price` e mostrava o valor a vista. Levou varias rodadas de "nao
// salva" para achar, porque a gravacao estava correta o tempo todo.
//
// Campo novo em StockItem entra AQUI, e as duas telas ganham juntas.
// ─────────────────────────────────────────────────────────────────
export function mapStockDoc(id: string, data: any): StockItem {
  return {
    id,
    sku: data.sku || "",
    brand: data.brand || "",
    model: data.model || "",
    size: data.size || "",
    quantity: data.quantity ?? 0,
    reservedQuantity: data.reservedQuantity ?? 0,
    // `price` e o campo legado. Os documentos antigos so tem ele, por isso os
    // dois precos caem nele quando o campo proprio nao existe.
    price: data.price ?? 0,
    priceCash: data.priceCash ?? data.price ?? 0,
    priceInstallment: data.priceInstallment ?? data.price ?? 0,
    // SEM fallback para `price`: custo e preco de venda sao coisas diferentes, e
    // um pneu que nunca teve custo informado tem que continuar dizendo isso
    // (0 = nao informado). Herdar o preco de venda aqui faria toda margem
    // aparecer como zero e o capital imobilizado mentir de novo.
    costPrice: data.costPrice ?? 0,
    promoPrice: Number(data.promoPrice) || 0,
    promoPriceInstallment: Number(data.promoPriceInstallment) || 0,
    promoUntil: typeof data.promoUntil === "string" && data.promoUntil ? data.promoUntil : null,
    promoSetAt: data.promoSetAt || "",
    promoSetBy: data.promoSetBy || "",
    notes: data.notes || "",
    description: data.description || "",
    imageUrl: data.imageUrl || "",
    photoCount: Number(data.photoCount) || 0,
    photoThumb: typeof data.photoThumb === "string" ? data.photoThumb : "",
    // Nunca `undefined`: há gravações que espalham o produto inteiro num
    // documento novo, e o Firestore recusa campo undefined.
    line: isProductLine(data.line) ? data.line : "",
    minStock: Number(data.minStock) > 0 ? Math.floor(Number(data.minStock)) : 0,
    truckPosition: isTruckPosition(data.truckPosition) ? data.truckPosition : "",
    plyRating: Number(data.plyRating) > 0 ? Math.floor(Number(data.plyRating)) : 0,
    loadIndex: typeof data.loadIndex === "string" ? data.loadIndex : "",
    tubeType: isTubeType(data.tubeType) ? data.tubeType : "",
    dot: Array.isArray(data.dot) ? data.dot.filter((c: unknown) => typeof c === "string" && /^\d{4}$/.test(c)) : [],
    purchaseDoc: typeof data.purchaseDoc === "string" ? data.purchaseDoc : "",
    supplier: typeof data.supplier === "string" ? data.supplier : "",
    purchaseNote: typeof data.purchaseNote === "string" ? data.purchaseNote : "",
    userId: data.userId || "",
    userEmail: data.userEmail || "",
    companyId: data.companyId || "",
    companyName: data.companyName || "",
    createdAt: data.createdAt,
    updatedAt: data.updatedAt
  };
}

// Conversao unica de um documento de `movements`. Compartilhada porque DUAS
// telas leem essa colecao por caminhos diferentes: o listener do App (janela
// curta, tempo real) e o Historico por Medida (busca propria, por periodo). Uma
// copia manual em cada lugar ja deixou campo para tras antes — ver o comentario
// de `mapStockDoc` logo acima.
export function mapMovementDoc(id: string, data: any): MovementLog {
  return {
    id,
    sku: data.sku || "",
    brand: data.brand || "",
    model: data.model || "",
    size: data.size || "",
    type: data.type || "ENTRADA",
    quantity: data.quantity ?? 0,
    balanceAfter: data.balanceAfter ?? 0,
    userId: data.userId || "",
    userEmail: data.userEmail || "",
    companyId: data.companyId || "",
    companyName: data.companyName || "",
    timestamp: data.timestamp,
    reason: data.reason || "",
    // Campos do modulo de Entrada e Saida (ausentes nos registros antigos)
    operationId: data.operationId || "",
    operationReason: data.operationReason || "",
    docNumber: data.docNumber || "",
    partyName: data.partyName || "",
    partyDoc: data.partyDoc || "",
    vehiclePlate: data.vehiclePlate || "",
    observation: data.observation || "",
    unitPrice: data.unitPrice ?? 0,
    totalAmount: data.totalAmount ?? 0,
    reversalOf: data.reversalOf || "",
    transferId: data.transferId || "",
    rebuilt: data.rebuilt === true,
    // Estes campos são gravados nas vendas e baixas, mas ficavam de fora daqui.
    // Por isso o relatório de Vendas mostrava toda venda com "forma não
    // informada" (e não calculava taxa), o Por usuário creditava a venda a quem
    // APROVOU em vez de a quem pediu, e a linha (carga/passeio) do movimento era
    // adivinhada pela medida em vez de vir da ficha do produto.
    stockItemId: data.stockItemId || "",
    payments: Array.isArray(data.payments) ? data.payments : undefined,
    // Avaria/garantia do lançamento (utils/occurrences.ts). Sem isto, o
    // Histórico por Medida e os Relatórios liam o movimento sem o campo.
    damageType: data.damageType || "",
    damageDisposition: data.damageDisposition || "",
    damageResponsible: data.damageResponsible || "",
    warrantyProtocol: data.warrantyProtocol || "",
    warrantySupplier: data.warrantySupplier || "",
    warrantyStatus: data.warrantyStatus || "",
    warrantyOutcome: data.warrantyOutcome || "",
    requestedByUid: data.requestedByUid || "",
    requestedByName: data.requestedByName || "",
    approvedByUid: data.approvedByUid || "",
    approvedByName: data.approvedByName || "",
    // Movimento feito pela sincronização com o ERP (produto novo ou acerto de
    // saldo): não é compra nem venda da loja.
    erpSyncId: data.erpSyncId || ""
  };
}

export function formatBRL(value: number): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(value);
}

// ─────────────────────────────────────────────────────────────────
// Leitura de um preço digitado à brasileira.
//
// Existe porque `<input type="number">` NÃO aceita vírgula: quem digita
// "375,50" — a forma natural aqui — faz o navegador devolver string VAZIA, e o
// `parseFloat(...) || 0` que havia em todo lugar transformava isso em ZERO.
// O preço não "deixava de salvar": salvava 0, e a tela, que lê o preço a prazo
// com fallback para o à vista, mostrava o à vista de volta. Parecia que o
// sistema tinha ignorado a digitação.
//
// Devolve null quando não há número válido — para quem chama poder RECUSAR a
// gravação em vez de zerar um preço.
// ─────────────────────────────────────────────────────────────────
export function parsePriceInput(raw: string): number | null {
  const trimmed = (raw ?? "").trim().replace(/^R\$\s*/i, "");
  if (!trimmed) return null;

  const hasComma = trimmed.includes(",");
  // "1.350,00" (ponto = milhar, vírgula = decimal) vs "1350.00" (ponto decimal).
  // A vírgula, quando existe, é sempre o separador decimal no formato brasileiro.
  const normalized = hasComma
    ? trimmed.replace(/\./g, "").replace(",", ".")
    : trimmed;

  if (!/^\d*\.?\d*$/.test(normalized)) return null;

  const value = parseFloat(normalized);
  if (!Number.isFinite(value) || value < 0) return null;

  // Centavos bastam: um preço com mais casas é erro de digitação, não intenção.
  return Math.round(value * 100) / 100;
}

export function formatDate(timestamp: any): string {
  if (!timestamp) return "N/D";
  
  // Handle Firestore Timestamp or standard Dates
  let date: Date;
  if (timestamp.toDate && typeof timestamp.toDate === "function") {
    date = timestamp.toDate();
  } else if (timestamp instanceof Date) {
    date = timestamp;
  } else if (typeof timestamp === "string" || typeof timestamp === "number") {
    date = new Date(timestamp);
  } else if (timestamp.seconds) {
    date = new Date(timestamp.seconds * 1000);
  } else {
    return "N/D";
  }

  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
}

// Resolves a Firestore Timestamp (or plain Date/string/number) into milliseconds since epoch.
// Shared by App.tsx (transfer scheduling/sorting) and the notification center (event ordering).
export function toMillis(value: any): number {
  if (!value) return 0;
  if (typeof value.toDate === "function") return value.toDate().getTime();
  if (value.seconds) return value.seconds * 1000;
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

// Short, human-friendly relative timestamp for notification feeds ("há 5 min").
// Falls back to a plain dd/mm date once the event is more than a week old.
export function formatRelativeTime(millis: number): string {
  if (!millis) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - millis) / 1000));

  if (diffSec < 30) return "agora";
  if (diffSec < 60) return `${diffSec}s atrás`;

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `há ${diffMin} min`;

  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `há ${diffHour} h`;

  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `há ${diffDay} d`;

  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" }).format(new Date(millis));
}

export function exportToCSV(data: any[], columns: { key: string; label: string }[], filename: string) {
  // Build header row
  const headers = columns.map(col => `"${col.label.replace(/"/g, '""')}"`).join(";");
  
  // Build data rows
  const rows = data.map(item => {
    return columns.map(col => {
      let val = item[col.key];
      if (val === undefined || val === null) {
        val = "";
      } else if (typeof val === "object") {
        // If it's a date or timestamp
        if (val.toDate) {
          val = formatDate(val);
        } else {
          val = JSON.stringify(val);
        }
      }
      // Format quantities / numbers if needed, or escape strings
      const stringVal = String(val).replace(/"/g, '""');
      return `"${stringVal}"`;
    }).join(";");
  });

  const csvContent = "\uFEFF" + [headers, ...rows].join("\n"); // Include BOM for proper Excel encoding
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", `${filename}.csv`);
  link.style.visibility = "hidden";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// ──────────────────────────────────────────────────────────────
// Sugestão de compra: leitura tolerante do documento do Firestore.
//
// Compartilhada por quem escreve (o catálogo do vendedor, que lista de volta o
// que ele mesmo mandou) e por quem recebe (a aba Sugestões do dono da loja) —
// as duas telas leem a MESMA coleção, e um mapeamento por tela deixaria uma
// delas sem campo assim que o documento ganhasse mais um.
// ──────────────────────────────────────────────────────────────
// Instante de uma sugestão para ordenar a lista. O documento recém-gravado
// volta do cache local com `createdAt` ainda nulo (o serverTimestamp só chega
// no segundo snapshot) — e `toMillis` daria 0, jogando para o FIM da lista
// justamente a sugestão que a pessoa acabou de mandar. Sem carimbo ainda é o
// mesmo que "agora": vai para o topo.
export function suggestionTime(s: { createdAt?: any }): number {
  return toMillis(s.createdAt) || Number.MAX_SAFE_INTEGER;
}

export function mapSuggestionDoc(id: string, data: any): Suggestion {
  const raw = data || {};
  return {
    id,
    companyId: raw.companyId || "",
    companyName: raw.companyName || "",
    size: raw.size || "",
    brand: raw.brand || "",
    model: raw.model || "",
    quantity: Number(raw.quantity) || 1,
    customerName: raw.customerName || "",
    customerContact: raw.customerContact || "",
    note: raw.note || "",
    requestedByUid: raw.requestedByUid || "",
    requestedByName: raw.requestedByName || "",
    requestedByEmail: raw.requestedByEmail || "",
    requestedByRole: raw.requestedByRole,
    requestedByCompanyId: raw.requestedByCompanyId || "",
    requestedByCompanyName: raw.requestedByCompanyName || "",
    createdAt: raw.createdAt,
    // Documento antigo (ou gravado sem status) conta como pendente: o pior
    // desfecho seria uma sugestão sumir da fila por falta de um campo.
    status: raw.status === "ATENDIDA" || raw.status === "ARQUIVADA" ? raw.status : "ABERTA",
    resolvedAt: raw.resolvedAt,
    resolvedByUid: raw.resolvedByUid || "",
    resolvedByName: raw.resolvedByName || "",
    resolutionNote: raw.resolutionNote || ""
  };
}

// ─────────────────────────────────────────────────────────────────
// Promoção
//
// O preço promocional fica AO LADO do normal (ver StockItem.promoPrice), e
// toda tela decide "este pneu está em promoção?" por aqui. Uma regra só,
// porque são vários lugares que mostram ou praticam preço — catálogo, planilha
// unificada, saída de pneus, módulo de entrada e saída, confirmação de reserva
// — e um deles fora do compasso venderia pelo preço errado.
//
// A promoção VALE quando: tem preço promocional, o último dia ainda não passou,
// e ela é MENOR que o preço normal à vista. A última condição existe porque o
// preço normal pode mudar depois (à mão ou pela sincronização com o ERP): uma
// "promoção" acima do preço normal anunciaria aumento como desconto. Nesse caso
// ela fica sem efeito, e a aba Valor Promocional aponta isso.
// ─────────────────────────────────────────────────────────────────

// Data local "AAAA-MM-DD" — o mesmo formato de `promoUntil`, para a
// comparação ser de texto, sem fuso horário no meio.
export function localISODate(d: Date = new Date()): string {
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}

// "2026-10-31" → "31/10/2026". Texto que não for data volta como veio.
export function formatISODateBR(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso || "";
}

// Dias de `today` até `iso` (0 = é hoje; negativo = já passou). Conta em UTC
// para o horário de verão de outros anos não roubar ou somar um dia.
export function daysBetweenISO(today: string, iso: string): number {
  const toUTC = (s: string) => {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y, (m || 1) - 1, d || 1);
  };
  return Math.round((toUTC(iso) - toUTC(today)) / 86400000);
}

// Só o que a regra de promoção precisa ler — serve tanto para o StockItem das
// telas quanto para o documento cru do Firestore dentro de uma transação.
export type PromoPriceSource = {
  price?: number;
  priceCash?: number;
  priceInstallment?: number;
  promoPrice?: number;
  promoPriceInstallment?: number;
  promoUntil?: string | null;
} | null | undefined;

// Preço normal (de tabela), com o mesmo fallback do resto do sistema: documento
// antigo só tem `price`, e pneu sem a prazo próprio é vendido pelo à vista.
export function normalCashPrice(item: PromoPriceSource): number {
  return Number(item?.priceCash) || Number(item?.price) || 0;
}

export function normalInstallmentPrice(item: PromoPriceSource): number {
  return Number(item?.priceInstallment) || normalCashPrice(item);
}

export type PromoStatus = "SEM_PROMOCAO" | "ATIVA" | "VENCIDA" | "SEM_EFEITO";

export function promoStatus(item: PromoPriceSource, today: string = localISODate()): PromoStatus {
  const promo = Number(item?.promoPrice) || 0;
  if (promo <= 0) return "SEM_PROMOCAO";
  const until = typeof item?.promoUntil === "string" ? item.promoUntil : "";
  if (until && until < today) return "VENCIDA";
  const normal = normalCashPrice(item);
  if (normal <= 0 || promo >= normal) return "SEM_EFEITO";
  return "ATIVA";
}

export interface ActivePromo {
  cash: number;               // à vista na promoção
  installment: number;        // a prazo na promoção
  normalCash: number;
  normalInstallment: number;
  until: string | null;       // último dia; null = sem prazo
  discountPct: number;        // desconto do à vista, em %
}

export function activePromo(item: PromoPriceSource, today: string = localISODate()): ActivePromo | null {
  if (!item || promoStatus(item, today) !== "ATIVA") return null;
  const normalCash = normalCashPrice(item);
  const normalInstallment = normalInstallmentPrice(item);
  const cash = Number(item.promoPrice) || 0;
  const typedInstallment = Number(item.promoPriceInstallment) || 0;
  // A prazo na promoção: o informado, mas nunca abaixo do à vista promocional
  // nem acima do a prazo normal — uma "promoção" que encarecesse o parcelado.
  const ceiling = Math.max(normalInstallment, cash);
  const installment = typedInstallment > 0 ? Math.min(Math.max(typedInstallment, cash), ceiling) : ceiling;
  return {
    cash,
    installment,
    normalCash,
    normalInstallment,
    until: typeof item.promoUntil === "string" && item.promoUntil ? item.promoUntil : null,
    discountPct: Math.round((1 - cash / normalCash) * 1000) / 10
  };
}

// O preço que vale AGORA: o promocional, se houver promoção ativa.
export function effectivePrices(
  item: PromoPriceSource,
  today: string = localISODate()
): { cash: number; installment: number; promo: ActivePromo | null } {
  const promo = activePromo(item, today);
  return promo
    ? { cash: promo.cash, installment: promo.installment, promo }
    : { cash: normalCashPrice(item), installment: normalInstallmentPrice(item), promo: null };
}

// Valor unitário que uma SAÍDA (venda) já abre preenchido.
export function saleCashPrice(item: PromoPriceSource, today?: string): number {
  return effectivePrices(item, today).cash;
}

// A prazo sugerido para a promoção: a mesma proporção entre a prazo e à vista
// do preço normal (nas lojas, a prazo = à vista + 4%). Loja que cobra igual
// nos dois continua igual.
export function suggestPromoInstallment(normalCash: number, normalInstallment: number, promoCash: number): number {
  if (promoCash <= 0) return 0;
  if (normalCash <= 0 || normalInstallment <= normalCash) return promoCash;
  return Math.round(promoCash * (normalInstallment / normalCash) * 100) / 100;
}

// Validade em texto curto, para selo: "Sem prazo", "Último dia hoje",
// "Até 31/10" (com o ano só quando não é o ano corrente), "Venceu em 10/10".
export function promoUntilLabel(until: string | null | undefined, today: string = localISODate()): string {
  if (!until) return "Sem prazo";
  const days = daysBetweenISO(today, until);
  const full = formatISODateBR(until);
  const short = until.slice(0, 4) === today.slice(0, 4) ? full.slice(0, 5) : full;
  if (days < 0) return `Venceu em ${short}`;
  if (days === 0) return "Último dia hoje";
  return `Até ${short}`;
}
