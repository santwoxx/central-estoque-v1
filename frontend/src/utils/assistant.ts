import { Company, MovementLog, StockItem } from "../types";
import { formatBRL, isLowStock, minStockOf, toMillis } from "../utils";
import { PAYMENT_METHOD_LABEL } from "./calculationAssumptions";

// ─────────────────────────────────────────────────────────────────
// Assistente local do Estoque Unificado
//
// Uma "IA local" feita de regras, não de um modelo gigante: entende a
// pergunta em português (medida, venda, cliente, período, loja), CALCULA a
// resposta com os dados que o sistema já tem na memória e monta planilhas
// CSV. Roda 100% no aparelho: nenhuma pergunta nem dado sai daqui.
//
// O princípio é o mesmo do resto do sistema: número inventado é pior que
// número nenhum. Por isso ela só responde o que conseguiu calcular de
// verdade, diz de ONDE veio o recorte (período, loja) e avisa quando o
// histórico carregado pode estar incompleto.
//
// Existe um modelo de linguagem OPCIONAL por cima disto (Ollama, em
// components/AssistantChat.tsx): quando ele responde, recebe esta resposta
// calculada como contexto e é instruído a não contradizê-la. Sem modelo,
// esta parte responde sozinha.
// ─────────────────────────────────────────────────────────────────

export interface AssistantUser {
  uid?: string;
  email?: string;
  displayName?: string;
  role?: string;
  companyId?: string;
  companyName?: string;
}

export interface AssistantContext {
  items: StockItem[];
  movements: MovementLog[];
  companies: Company[];
  user: AssistantUser;
  now?: Date;
}

export interface AssistantTable {
  title?: string;
  columns: string[];
  rows: (string | number)[][];
}

export type AssistantReportKind = "vendas" | "estoque" | "clientes" | "ranking" | "movimentos";

export interface AssistantReport {
  kind: AssistantReportKind;
  fileName: string;
  csv: string;
  lineCount: number;
  periodLabel: string;
}

export interface AssistantReply {
  intent: string;
  text: string;
  table?: AssistantTable;
  report?: AssistantReport;
  suggestions?: string[];
}

export interface AssistantPeriod {
  from: number;
  to: number;
  label: string;
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const dayKeyOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const brDate = (d: Date) => d.toLocaleDateString("pt-BR");
const brDateTime = (ms: number) =>
  ms ? new Date(ms).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
const monthLabel = (d: Date) =>
  d.toLocaleDateString("pt-BR", { month: "long", year: "numeric" }).replace(/^./, (c) => c.toUpperCase());

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const fmtInt = (n: number) => num(n).toLocaleString("pt-BR", { maximumFractionDigits: 2 });

// minúsculas e sem acento: "Mês" e "mes" são a mesma palavra aqui.
export function normalizeText(text: string): string {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

// ── Período ──────────────────────────────────────────────────────
// A pergunta pode não dizer data nenhuma; quem chama decide o padrão
// (venda = hoje, planilha de vendas = mês). Aqui só se lê o que foi dito.
export function parsePeriod(text: string, now: Date = new Date()): AssistantPeriod | null {
  const t = normalizeText(text);
  const today = startOfDay(now);
  const tomorrow = addDays(today, 1);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const range = (from: Date, to: Date, label: string): AssistantPeriod => ({
    from: from.getTime(),
    to: to.getTime(),
    label
  });

  if (/\bhoje\b/.test(t)) return range(today, tomorrow, "hoje");
  if (/\bontem\b/.test(t)) return range(addDays(today, -1), today, "ontem");
  if (/\banteontem\b/.test(t)) return range(addDays(today, -2), addDays(today, -1), "anteontem");

  const lastN = t.match(/ultimos?\s+(\d{1,3})\s+dias?/);
  if (lastN) {
    const n = Math.max(1, Math.min(365, Number(lastN[1]) || 0));
    return range(addDays(today, -(n - 1)), tomorrow, `últimos ${n} dias`);
  }

  if (/\bmes passado\b|\bultimo mes\b/.test(t)) {
    const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    return range(start, monthStart, `mês passado (${monthLabel(start)})`);
  }

  if (/\b(mes|mensal)\b/.test(t)) return range(monthStart, tomorrow, `mês atual (${monthLabel(now)})`);

  if (/\bsemana passada\b/.test(t)) {
    const start = addDays(today, -13);
    return range(start, addDays(today, -6), "semana passada");
  }
  if (/\b(semana|semanal)\b/.test(t)) return range(addDays(today, -6), tomorrow, "últimos 7 dias");

  if (/\b(ano|anual)\b/.test(t)) return range(new Date(now.getFullYear(), 0, 1), tomorrow, "este ano");

  const dm = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (dm) {
    const day = Number(dm[1]);
    const month = Number(dm[2]);
    let year = dm[3] ? Number(dm[3]) : now.getFullYear();
    if (year < 100) year += 2000;
    const d = new Date(year, month - 1, day);
    if (d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day) {
      return range(d, addDays(d, 1), brDate(d));
    }
  }

  return null;
}

// ── Loja citada na pergunta ──────────────────────────────────────
// "todas" devolve "ALL". Sem loja citada, null (quem chama decide o padrão).
export function matchCompany(
  text: string,
  ctx: AssistantContext
): { id: string; name: string } | "ALL" | null {
  const t = normalizeText(text);
  const companies = ctx.companies || [];

  if (/\b(todas as (lojas|empresas)|todas|geral|rede inteira)\b/.test(t)) return "ALL";

  if (/\b(minha loja|minha empresa|meu estoque|nossa loja|aqui|daqui)\b/.test(t) && ctx.user.companyId) {
    return { id: ctx.user.companyId, name: ctx.user.companyName || "Minha loja" };
  }

  for (const c of companies) {
    const name = normalizeText(c.name);
    if (name && t.includes(name)) return { id: c.id, name: c.name };
  }

  // Só o primeiro nome da loja ("itabuna" para "Itabuna Pneus"), e só
  // quando a palavra aponta para UMA loja só: "central" existe em três.
  const byWord = new Map<string, Company[]>();
  for (const c of companies) {
    for (const word of normalizeText(c.name).split(/\s+/)) {
      if (word.length < 4) continue;
      const list = byWord.get(word) || [];
      if (!list.some((x) => x.id === c.id)) list.push(c);
      byWord.set(word, list);
    }
  }
  for (const [word, list] of byWord) {
    if (list.length === 1 && new RegExp(`\\b${word}\\b`).test(t)) return { id: list[0].id, name: list[0].name };
  }

  return null;
}

// ── Movimentos: o que conta como venda ───────────────────────────
// Mesma regra do resto do sistema (saída com motivo de venda).
export function isSaleMovement(m: MovementLog): boolean {
  return m.type === "SAIDA" && /venda/i.test(m.operationReason || m.reason || "");
}

function moneyOf(m: MovementLog): number {
  const total = Math.abs(num(m.totalAmount));
  if (total) return total;
  return Math.abs(num(m.unitPrice) * num(m.quantity));
}

// Sem as linhas de estorno e sem as operações estornadas: uma venda
// desfeita não pode continuar contando.
function usableMovements(movements: MovementLog[]): MovementLog[] {
  const reversed = new Set<string>();
  for (const m of movements) if (m.reversalOf) reversed.add(m.reversalOf);
  return movements.filter((m) => !m.reversalOf && !(m.operationId && reversed.has(m.operationId)));
}

const opKeyOf = (m: MovementLog) => m.operationId || `solo:${m.id}`;
const companyOf = (m: MovementLog) => m.companyName || "—";
const inRange = (m: MovementLog, from: number, to: number) => {
  const ts = toMillis(m.timestamp);
  return ts >= from && ts < to;
};

// ── Agregação de vendas ─────────────────────────────────────────
interface SaleOperation {
  key: string;
  millis: number;
  company: string;
  seller: string;
  units: number;
  amount: number;
  client: string;
  clientDoc: string;
}

interface SalesAgg {
  operations: number;
  lines: number;
  units: number;
  value: number;
  list: SaleOperation[];
  byCompany: Map<string, { operations: number; units: number; value: number }>;
  bySeller: Map<string, { operations: number; units: number; value: number }>;
  byProduct: Map<string, { label: string; size: string; units: number; value: number }>;
  byClient: Map<string, { name: string; doc: string; operations: number; units: number; value: number; lastMillis: number }>;
}

function aggregateSales(
  movements: MovementLog[],
  from: number,
  to: number,
  companyId?: string | null
): SalesAgg {
  const usable = usableMovements(movements).filter(
    (m) => isSaleMovement(m) && inRange(m, from, to) && (!companyId || m.companyId === companyId)
  );

  const byOp = new Map<string, SaleOperation>();
  const byCompany = new Map<string, { operations: number; units: number; value: number }>();
  const bySeller = new Map<string, { operations: number; units: number; value: number }>();
  const byProduct = new Map<string, { label: string; size: string; units: number; value: number }>();
  const byClient = new Map<string, { name: string; doc: string; operations: number; units: number; value: number; lastMillis: number }>();

  let units = 0;
  let value = 0;

  for (const m of usable) {
    const key = opKeyOf(m);
    const millis = toMillis(m.timestamp);
    const qty = Math.abs(num(m.quantity));
    const amount = moneyOf(m);
    units += qty;
    value += amount;

    let op = byOp.get(key);
    if (!op) {
      op = {
        key,
        millis,
        company: companyOf(m),
        seller: m.requestedByName || m.userEmail || "—",
        units: 0,
        amount: 0,
        client: m.partyName || "",
        clientDoc: m.partyDoc || ""
      };
      byOp.set(key, op);
    }
    op.units += qty;
    op.amount += amount;
    op.millis = op.millis || millis;
    if (!op.client && m.partyName) op.client = m.partyName;
    if (!op.clientDoc && m.partyDoc) op.clientDoc = m.partyDoc;

    const company = companyOf(m);
    const c = byCompany.get(company) || { operations: 0, units: 0, value: 0 };
    c.units += qty;
    c.value += amount;
    byCompany.set(company, c);

    const seller = m.requestedByName || m.userEmail || "—";
    const s = bySeller.get(seller) || { operations: 0, units: 0, value: 0 };
    s.units += qty;
    s.value += amount;
    bySeller.set(seller, s);

    const productKey = `${m.size || "—"}|${m.brand || ""}|${m.model || ""}`;
    const p = byProduct.get(productKey) || { label: `${m.brand || ""} ${m.model || ""}`.trim() || "—", size: m.size || "—", units: 0, value: 0 };
    p.units += qty;
    p.value += amount;
    byProduct.set(productKey, p);

    const clientKey = (m.partyDoc || m.partyName || "").toUpperCase() || null;
    if (clientKey) {
      const cl = byClient.get(clientKey) || {
        name: m.partyName || "—",
        doc: m.partyDoc || "",
        operations: 0,
        units: 0,
        value: 0,
        lastMillis: 0
      };
      cl.units += qty;
      cl.value += amount;
      cl.lastMillis = Math.max(cl.lastMillis, millis);
      if (!cl.name || cl.name === "—") cl.name = m.partyName || "—";
      if (!cl.doc && m.partyDoc) cl.doc = m.partyDoc;
      byClient.set(clientKey, cl);
    }
  }

  const list = Array.from(byOp.values()).sort((a, b) => a.millis - b.millis);
  for (const op of list) {
    const c = byCompany.get(op.company);
    if (c) c.operations += 1;
    const s = bySeller.get(op.seller);
    if (s) s.operations += 1;
    const cl = byClient.get((op.clientDoc || op.client || "").toUpperCase());
    if (cl) cl.operations += 1;
  }

  return { operations: list.length, lines: usable.length, units, value, list, byCompany, bySeller, byProduct, byClient };
}

// ── Agregação de estoque ────────────────────────────────────────
interface StockAgg {
  products: number;
  units: number;
  reserved: number;
  free: number;
  valueCash: number;
  low: number;
  zero: number;
  byCompany: Map<string, { products: number; units: number; reserved: number; free: number; value: number }>;
}

function aggregateStock(items: StockItem[], companyId?: string | null): StockAgg {
  const scoped = companyId ? items.filter((i) => i.companyId === companyId) : items;
  const byCompany = new Map<string, { products: number; units: number; reserved: number; free: number; value: number }>();
  let units = 0;
  let reserved = 0;
  let valueCash = 0;
  let low = 0;
  let zero = 0;

  for (const item of scoped) {
    const qty = num(item.quantity);
    const res = Math.max(0, num(item.reservedQuantity));
    const free = Math.max(0, qty - res);
    const price = num(item.priceCash) || num(item.price);
    units += qty;
    reserved += res;
    valueCash += qty * price;
    if (qty <= 0) zero += 1;
    else if (isLowStock(item, free)) low += 1;

    const company = item.companyName || "—";
    const c = byCompany.get(company) || { products: 0, units: 0, reserved: 0, free: 0, value: 0 };
    c.products += 1;
    c.units += qty;
    c.reserved += res;
    c.free += free;
    c.value += qty * price;
    byCompany.set(company, c);
  }

  return { products: scoped.length, units, reserved, free: Math.max(0, units - reserved), valueCash, low, zero, byCompany };
}

// ── Planilhas (CSV que o Excel abre) ────────────────────────────
// BOM + ponto e vírgula: é o que o Excel em português entende como coluna
// e como acento. Mesmo formato das outras exportações do sistema.
function csvOf(columns: string[], rows: (string | number)[][]): string {
  const esc = (v: string | number) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return "\uFEFF" + [columns, ...rows].map((r) => r.map(esc).join(";")).join("\r\n");
}

const paymentLabel = (m: MovementLog): string =>
  (Array.isArray(m.payments) ? m.payments : [])
    .map((p) => PAYMENT_METHOD_LABEL[p.method] || p.method)
    .filter(Boolean)
    .join(" + ");

const saleColumns = [
  "Data", "Hora", "Loja", "Cliente", "CPF/CNPJ", "Documento", "SKU", "Medida", "Marca", "Modelo",
  "Qtd", "Valor unitário", "Total", "Vendedor", "Formas de pagamento"
];

function saleRow(m: MovementLog): (string | number)[] {
  const d = new Date(toMillis(m.timestamp));
  return [
    d.toLocaleDateString("pt-BR"),
    d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }),
    companyOf(m),
    m.partyName || "",
    m.partyDoc || "",
    m.docNumber || "",
    m.sku || "",
    m.size || "",
    m.brand || "",
    m.model || "",
    Math.abs(num(m.quantity)),
    num(m.unitPrice),
    moneyOf(m),
    m.requestedByName || m.userEmail || "",
    paymentLabel(m)
  ];
}

function buildSalesReport(
  movements: MovementLog[],
  period: AssistantPeriod,
  companyId: string | null,
  companyLabel: string
): AssistantReport {
  const rows = usableMovements(movements)
    .filter((m) => isSaleMovement(m) && inRange(m, period.from, period.to) && (!companyId || m.companyId === companyId))
    .sort((a, b) => toMillis(a.timestamp) - toMillis(b.timestamp))
    .map(saleRow);
  return {
    kind: "vendas",
    fileName: `vendas-${dayKeyOf(new Date(period.from))}${companyId ? "-loja" : ""}.csv`,
    csv: csvOf(saleColumns, rows),
    lineCount: rows.length,
    periodLabel: `${period.label} · ${companyLabel}`
  };
}

function buildStockReport(items: StockItem[], companyId: string | null): AssistantReport {
  const scoped = companyId ? items.filter((i) => i.companyId === companyId) : items;
  const rows = [...scoped]
    .sort((a, b) => String(a.companyName || "").localeCompare(String(b.companyName || ""), "pt-BR") || String(a.size || "").localeCompare(String(b.size || "")))
    .map((i) => {
      const qty = num(i.quantity);
      const res = Math.max(0, num(i.reservedQuantity));
      return [
        i.companyName || "",
        i.size || "",
        i.brand || "",
        i.model || "",
        i.sku || "",
        qty,
        res,
        Math.max(0, qty - res),
        num(i.priceCash) || num(i.price),
        num(i.priceInstallment) || num(i.priceCash) || num(i.price),
        qty * (num(i.priceCash) || num(i.price))
      ];
    });
  return {
    kind: "estoque",
    fileName: `estoque-${dayKeyOf(new Date())}.csv`,
    csv: csvOf(
      ["Loja", "Medida", "Marca", "Modelo", "SKU", "Físico", "Reservado", "Livre", "À vista", "A prazo", "Valor à vista"],
      rows
    ),
    lineCount: rows.length,
    periodLabel: "estoque de agora"
  };
}

function buildClientsReport(agg: SalesAgg, period: AssistantPeriod): AssistantReport {
  const rows = Array.from(agg.byClient.values())
    .sort((a, b) => b.value - a.value || b.units - a.units)
    .map((c) => [c.name, c.doc, c.operations, c.units, c.value, c.lastMillis ? brDateTime(c.lastMillis) : ""]);
  return {
    kind: "clientes",
    fileName: `clientes-que-compraram-${dayKeyOf(new Date(period.from))}.csv`,
    csv: csvOf(["Cliente", "CPF/CNPJ", "Compras", "Pneus", "Total", "Última compra"], rows),
    lineCount: rows.length,
    periodLabel: period.label
  };
}

function buildRankingReport(agg: SalesAgg, period: AssistantPeriod): AssistantReport {
  const rows = Array.from(agg.byProduct.values())
    .sort((a, b) => b.units - a.units || b.value - a.value)
    .map((p) => [p.size, p.label, p.units, p.value]);
  return {
    kind: "ranking",
    fileName: `produtos-mais-vendidos-${dayKeyOf(new Date(period.from))}.csv`,
    csv: csvOf(["Medida", "Produto", "Unidades", "Total"], rows),
    lineCount: rows.length,
    periodLabel: period.label
  };
}

function buildMovementsReport(movements: MovementLog[], period: AssistantPeriod, companyId: string | null): AssistantReport {
  const rows = usableMovements(movements)
    .filter((m) => inRange(m, period.from, period.to) && (!companyId || m.companyId === companyId))
    .sort((a, b) => toMillis(a.timestamp) - toMillis(b.timestamp))
    .map((m) => {
      const d = new Date(toMillis(m.timestamp));
      return [
        d.toLocaleDateString("pt-BR"),
        d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }),
        companyOf(m),
        m.type || "",
        m.operationReason || m.reason || "",
        m.sku || "",
        m.size || "",
        num(m.quantity),
        num(m.totalAmount),
        m.partyName || "",
        m.requestedByName || m.userEmail || ""
      ];
    });
  return {
    kind: "movimentos",
    fileName: `movimentos-${dayKeyOf(new Date(period.from))}.csv`,
    csv: csvOf(
      ["Data", "Hora", "Loja", "Tipo", "Motivo", "SKU", "Medida", "Qtd", "Total", "Cliente/Fornecedor", "Operador"],
      rows
    ),
    lineCount: rows.length,
    periodLabel: period.label
  };
}

// ── Textos ──────────────────────────────────────────────────────
const DEFAULT_SUGGESTIONS = [
  "Quantas vendas fiz hoje?",
  "Vendas do mês por loja",
  "Quanto tem em estoque?",
  "Produtos mais vendidos do mês",
  "Clientes que mais compraram",
  "Gerar planilha de vendas do mês",
  "Gerar planilha do estoque"
];

const scopeLabelOf = (companyId: string | null, ctx: AssistantContext): string => {
  if (!companyId) return "todas as lojas";
  return ctx.companies.find((c) => c.id === companyId)?.name || ctx.user.companyName || "minha loja";
};

function helpReply(prefix?: string): AssistantReply {
  return {
    intent: "ajuda",
    text:
      (prefix ? `${prefix}\n\n` : "") +
      "Sou o assistente local da Central Estoque. Eu leio os dados que já estão na tela e respondo com números calculados, sem inventar.\n\n" +
      "Você pode me pedir coisas como:\n" +
      "• Quantas vendas fiz hoje?\n" +
      "• Vendas do mês por loja\n" +
      "• Quanto tem em estoque na Itabuna?\n" +
      "• Produtos mais vendidos do mês\n" +
      "• Clientes que mais compraram\n" +
      "• Gerar planilha de vendas do mês\n" +
      "• Gerar planilha do estoque\n\n" +
      "Também entendo ontem, semana, mês passado, últimos 30 dias e uma data (17/12).",
    suggestions: DEFAULT_SUGGESTIONS
  };
}

// Aviso honesto quando o recorte pedido é mais antigo que o histórico
// carregado na tela (janela de movimentos do App).
function windowWarning(ctx: AssistantContext, period: AssistantPeriod): string {
  const times = (ctx.movements || []).map((m) => toMillis(m.timestamp)).filter(Boolean);
  if (!times.length) return "\n\nAtenção: nenhum movimento está carregado na tela agora — números de venda podem vir vazios.";
  const oldest = Math.min(...times);
  if (period.from < oldest) {
    return `\n\nAtenção: o histórico carregado na tela começa em ${brDateTime(oldest)}; o que for mais antigo que isso pode não aparecer aqui. Para o período inteiro, use a tela Relatórios.`;
  }
  return "";
}

// ── Respostas ──────────────────────────────────────────────────
function salesReply(question: string, ctx: AssistantContext, now: Date): AssistantReply {
  const period = parsePeriod(question, now) || {
    from: startOfDay(now).getTime(),
    to: addDays(startOfDay(now), 1).getTime(),
    label: "hoje"
  };
  const company = matchCompany(question, ctx);
  const companyId = company === "ALL" ? null : company ? company.id : null;
  const agg = aggregateSales(ctx.movements, period.from, period.to, companyId);
  const scope = scopeLabelOf(companyId, ctx);
  const ticket = agg.operations ? agg.value / agg.operations : 0;

  const lines = [
    `Vendas · ${period.label} · ${scope}`,
    `${agg.operations} venda(s) · ${fmtInt(agg.units)} pneu(s) · ${formatBRL(agg.value)}`,
    agg.operations ? `Ticket médio: ${formatBRL(ticket)}` : "Nenhuma venda registrada neste recorte."
  ];

  const table =
    agg.byCompany.size > 1
      ? {
          title: "Por loja",
          columns: ["Loja", "Vendas", "Pneus", "Valor"],
          rows: Array.from(agg.byCompany.entries())
            .sort((a, b) => b[1].value - a[1].value)
            .map(([name, v]) => [name, v.operations, fmtInt(v.units), formatBRL(v.value)])
        }
      : agg.bySeller.size > 1
        ? {
            title: "Por vendedor",
            columns: ["Vendedor", "Vendas", "Pneus", "Valor"],
            rows: Array.from(agg.bySeller.entries())
              .sort((a, b) => b[1].value - a[1].value)
              .map(([name, v]) => [name, v.operations, fmtInt(v.units), formatBRL(v.value)])
          }
        : undefined;

  return {
    intent: "vendas",
    text: lines.join("\n") + windowWarning(ctx, period),
    table,
    suggestions: ["Vendas do mês", "Produtos mais vendidos do mês", "Gerar planilha de vendas do mês"]
  };
}

function stockReply(question: string, ctx: AssistantContext): AssistantReply {
  const t = normalizeText(question);
  const company = matchCompany(question, ctx);
  // Sem loja citada: o dono pergunta pela própria loja; o admin, pela rede.
  const companyId =
    company === "ALL"
      ? null
      : company
        ? company.id
        : ctx.user.role === "admin" || !ctx.user.companyId
          ? null
          : ctx.user.companyId;
  const agg = aggregateStock(ctx.items, companyId);
  const scope = scopeLabelOf(companyId, ctx);

  if (/\b(abaixo|minimo|critic\w*|acabando|repor|reposicao|falta)\b/.test(t)) {
    const scoped = companyId ? ctx.items.filter((i) => i.companyId === companyId) : ctx.items;
    const lowAll = scoped
      .filter((i) => {
        const free = Math.max(0, num(i.quantity) - Math.max(0, num(i.reservedQuantity)));
        return free <= minStockOf(i);
      })
      .sort((a, b) => num(a.quantity) - num(b.quantity));
    const low = lowAll.slice(0, 25);
    return {
      intent: "estoque-critico",
      text:
        `${lowAll.length} produto(s) no ponto de reposição · ${scope}\n` +
        "(estoque livre menor ou igual ao mínimo de cada pneu)" +
        (lowAll.length > low.length ? `\nMostrando os ${low.length} com menor saldo.` : ""),
      table: low.length
        ? {
            title: "Primeiros da lista (menor saldo primeiro)",
            columns: ["Loja", "Medida", "Produto", "Livre", "Mínimo"],
            rows: low.map((i) => [
              i.companyName || "—",
              i.size || "—",
              `${i.brand || ""} ${i.model || ""}`.trim() || i.sku || "—",
              Math.max(0, num(i.quantity) - Math.max(0, num(i.reservedQuantity))),
              minStockOf(i)
            ])
          }
        : undefined,
      suggestions: ["Gerar planilha do estoque", "Estoque por loja"]
    };
  }

  const lines = [
    `Estoque agora · ${scope}`,
    `${fmtInt(agg.units)} pneu(s) · ${fmtInt(agg.products)} produto(s) · ${formatBRL(agg.valueCash)} (à vista)`,
    `Reservado: ${fmtInt(agg.reserved)} · Livre: ${fmtInt(agg.free)}`,
    `Abaixo do mínimo: ${agg.low} produto(s) · Zerados: ${agg.zero}`
  ];

  return {
    intent: "estoque",
    text: lines.join("\n"),
    table: agg.byCompany.size > 1
      ? {
          title: "Por loja",
          columns: ["Loja", "Produtos", "Unidades", "Reservado", "Livre", "Valor à vista"],
          rows: Array.from(agg.byCompany.entries())
            .sort((a, b) => b[1].value - a[1].value)
            .map(([name, v]) => [name, v.products, fmtInt(v.units), fmtInt(v.reserved), fmtInt(v.free), formatBRL(v.value)])
        }
      : undefined,
    suggestions: ["Estoque crítico", "Gerar planilha do estoque", "Quanto tem em estoque na minha loja?"]
  };
}

function rankingReply(question: string, ctx: AssistantContext, now: Date): AssistantReply {
  const period = parsePeriod(question, now) || {
    from: new Date(now.getFullYear(), now.getMonth(), 1).getTime(),
    to: addDays(startOfDay(now), 1).getTime(),
    label: `mês atual (${monthLabel(now)})`
  };
  const company = matchCompany(question, ctx);
  const companyId = company === "ALL" ? null : company ? company.id : null;
  const agg = aggregateSales(ctx.movements, period.from, period.to, companyId);
  const top = Array.from(agg.byProduct.values()).sort((a, b) => b.units - a.units || b.value - a.value).slice(0, 15);
  return {
    intent: "ranking",
    text:
      `Produtos mais vendidos · ${period.label} · ${scopeLabelOf(companyId, ctx)}\n` +
      (top.length ? `${top.length} produto(s) no ranking · ${fmtInt(agg.units)} pneu(s) vendido(s)` : "Nenhuma venda no período.") +
      windowWarning(ctx, period),
    table: top.length
      ? {
          columns: ["Medida", "Produto", "Unidades", "Total"],
          rows: top.map((p) => [p.size, p.label, fmtInt(p.units), formatBRL(p.value)])
        }
      : undefined,
    suggestions: ["Gerar planilha dos mais vendidos", "Vendas do mês por loja"]
  };
}

function clientsReply(question: string, ctx: AssistantContext, now: Date): AssistantReply {
  const period = parsePeriod(question, now) || {
    from: new Date(now.getFullYear(), now.getMonth(), 1).getTime(),
    to: addDays(startOfDay(now), 1).getTime(),
    label: `mês atual (${monthLabel(now)})`
  };
  const company = matchCompany(question, ctx);
  const companyId = company === "ALL" ? null : company ? company.id : null;
  const agg = aggregateSales(ctx.movements, period.from, period.to, companyId);
  const top = Array.from(agg.byClient.values()).sort((a, b) => b.value - a.value).slice(0, 15);
  return {
    intent: "clientes",
    text:
      `Clientes que compraram · ${period.label} · ${scopeLabelOf(companyId, ctx)}\n` +
      (top.length
        ? `${agg.byClient.size} cliente(s) identificado(s) nas vendas · ${formatBRL(Array.from(agg.byClient.values()).reduce((a, c) => a + c.value, 0))}`
        : "Nenhuma venda com cliente identificado no período.") +
      (top.length ? "\n(Venda sem nome do cliente não entra aqui.)" : "") +
      windowWarning(ctx, period),
    table: top.length
      ? {
          columns: ["Cliente", "CPF/CNPJ", "Compras", "Pneus", "Total"],
          rows: top.map((c) => [c.name, c.doc || "—", c.operations, fmtInt(c.units), formatBRL(c.value)])
        }
      : undefined,
    suggestions: ["Gerar planilha de clientes", "Vendas do mês por vendedor"]
  };
}

function entriesReply(question: string, ctx: AssistantContext, now: Date): AssistantReply {
  const period = parsePeriod(question, now) || {
    from: new Date(now.getFullYear(), now.getMonth(), 1).getTime(),
    to: addDays(startOfDay(now), 1).getTime(),
    label: `mês atual (${monthLabel(now)})`
  };
  const company = matchCompany(question, ctx);
  const companyId = company === "ALL" ? null : company ? company.id : null;
  const rows = usableMovements(ctx.movements).filter(
    (m) =>
      (m.type === "ENTRADA" || m.type === "IMPORTACAO") &&
      inRange(m, period.from, period.to) &&
      (!companyId || m.companyId === companyId)
  );
  const units = rows.reduce((a, m) => a + Math.abs(num(m.quantity)), 0);
  const value = rows.reduce((a, m) => a + moneyOf(m), 0);
  const byReason = new Map<string, { lines: number; units: number; value: number }>();
  for (const m of rows) {
    const reason = m.operationReason || m.reason || "Sem motivo informado";
    const r = byReason.get(reason) || { lines: 0, units: 0, value: 0 };
    r.lines += 1;
    r.units += Math.abs(num(m.quantity));
    r.value += moneyOf(m);
    byReason.set(reason, r);
  }
  return {
    intent: "entradas",
    text:
      `Entradas em ${period.label} · ${scopeLabelOf(companyId, ctx)}\n` +
      `${rows.length} registro(s) · ${fmtInt(units)} pneu(s) · ${formatBRL(value)}` +
      windowWarning(ctx, period),
    table: byReason.size
      ? {
          title: "Por motivo",
          columns: ["Motivo", "Registros", "Pneus", "Valor"],
          rows: Array.from(byReason.entries()).map(([reason, v]) => [reason, v.lines, fmtInt(v.units), formatBRL(v.value)])
        }
      : undefined,
    suggestions: ["Gerar planilha de movimentos do mês", "Vendas do mês"]
  };
}

function movementsReply(question: string, ctx: AssistantContext, now: Date): AssistantReply {
  const period = parsePeriod(question, now) || {
    from: new Date(now.getFullYear(), now.getMonth(), 1).getTime(),
    to: addDays(startOfDay(now), 1).getTime(),
    label: `mês atual (${monthLabel(now)})`
  };
  const company = matchCompany(question, ctx);
  const companyId = company === "ALL" ? null : company ? company.id : null;
  const rows = usableMovements(ctx.movements).filter(
    (m) => inRange(m, period.from, period.to) && (!companyId || m.companyId === companyId)
  );
  const byType = new Map<string, { lines: number; units: number }>();
  for (const m of rows) {
    const type = m.type || "—";
    const r = byType.get(type) || { lines: 0, units: 0 };
    r.lines += 1;
    r.units += Math.abs(num(m.quantity));
    byType.set(type, r);
  }
  return {
    intent: "movimentos",
    text:
      `Movimentações em ${period.label} · ${scopeLabelOf(companyId, ctx)}\n` +
      `${rows.length} registro(s) no período` +
      windowWarning(ctx, period),
    table: byType.size
      ? {
          columns: ["Tipo", "Registros", "Pneus"],
          rows: Array.from(byType.entries()).sort((a, b) => b[1].lines - a[1].lines).map(([type, v]) => [type, v.lines, fmtInt(v.units)])
        }
      : undefined,
    suggestions: ["Gerar planilha de movimentos do mês", "Quantas vendas fiz hoje?"]
  };
}

// ── Planilha pedida ────────────────────────────────────────────
function reportReply(question: string, ctx: AssistantContext, now: Date): AssistantReply | null {
  const t = normalizeText(question);
  const wantsFile =
    /\b(planilha|excel|csv|relatorio|exportar?|exporte|baixar?|baixe|gerar?|gere|criar?|crie|montar?|monte|salvar?|salve)\b/.test(t);
  if (!wantsFile) return null;

  const isSales = /\b(venda|vendas|faturamento|faturei)\b/.test(t);
  const isClients = /\bcliente|clientes\b/.test(t);
  const isRanking = /\b(mais vendid\w*|ranking|top)\b/.test(t);
  const isMovements = /\b(movimenta|movimento|historico|entradas? e saidas?)\b/.test(t);
  const isStock = /\b(estoque|produto|saldo|inventario)\b/.test(t);
  const kind: AssistantReportKind | null = isSales
    ? "vendas"
    : isClients
      ? "clientes"
      : isRanking
        ? "ranking"
        : isMovements
          ? "movimentos"
          : isStock
            ? "estoque"
            : null;
  if (!kind) return null;

  const company = matchCompany(question, ctx);
  const companyId = company === "ALL" ? null : company ? company.id : null;
  const companyLabel = scopeLabelOf(companyId, ctx);

  let report: AssistantReport;
  let text: string;
  if (kind === "estoque") {
    report = buildStockReport(ctx.items, companyId);
    text = `Planilha do estoque pronta · ${companyLabel}`;
  } else {
    // Vendas/movimentos: sem período dito, o mês é o recorte útil do relatório.
    const parsed = parsePeriod(question, now);
    const period: AssistantPeriod = parsed || {
      from: new Date(now.getFullYear(), now.getMonth(), 1).getTime(),
      to: addDays(startOfDay(now), 1).getTime(),
      label: `mês atual (${monthLabel(now)})`
    };
    const agg = aggregateSales(ctx.movements, period.from, period.to, companyId);
    if (kind === "vendas") report = buildSalesReport(ctx.movements, period, companyId, companyLabel);
    else if (kind === "clientes") report = buildClientsReport(agg, period);
    else if (kind === "ranking") report = buildRankingReport(agg, period);
    else report = buildMovementsReport(ctx.movements, period, companyId);
    text = `Planilha de ${kind === "vendas" ? "vendas" : kind === "clientes" ? "clientes" : kind === "ranking" ? "mais vendidos" : "movimentações"} pronta · ${period.label} · ${companyLabel}`;
  }

  return {
    intent: `planilha-${kind}`,
    text:
      `${text}\n${report.lineCount} linha(s) no arquivo ${report.fileName}.\n` +
      (report.lineCount === 0
        ? "Não há nada no recorte escolhido, então a planilha sai vazia de propósito (com o cabeçalho)."
        : "Baixe pelo botão abaixo. É um CSV: abre no Excel, no Google Planilhas e no LibreOffice."),
    report,
    suggestions: kind === "vendas" ? ["Vendas do mês por loja", "Produtos mais vendidos do mês"] : ["Quantas vendas fiz hoje?", "Quanto tem em estoque?"]
  };
}

// ── Porta de entrada ──────────────────────────────────────────
export function answerQuestion(question: string, ctx: AssistantContext): AssistantReply {
  const now = ctx.now || new Date();
  const t = normalizeText(question).trim();
  const safeCtx: AssistantContext = {
    ...ctx,
    items: Array.isArray(ctx.items) ? ctx.items : [],
    movements: Array.isArray(ctx.movements) ? ctx.movements : [],
    companies: Array.isArray(ctx.companies) ? ctx.companies : []
  };
  if (!t) return helpReply();

  // Planilha/relatório vem primeiro: "relatório de clientes" é pedido de
  // arquivo, não pergunta sobre um cliente.
  const report = reportReply(question, safeCtx, now);
  if (report) return report;

  if (/^(oi|ola|bom dia|boa tarde|boa noite|e ai|ajuda|help|o que voce faz|como funciona)\b/.test(t)) {
    return helpReply("Olá! Tudo bem.");
  }

  // Ranking antes de "vendas": "produtos mais vendidos" também tem a palavra
  // venda, mas a pergunta é sobre o que mais saiu, não sobre o faturamento.
  if (/\b(mais vendid\w*|ranking|top \d+|campe\w*)\b/.test(t)) return rankingReply(question, safeCtx, now);
  if (/\b(vendas?|vendi|vendid[oa]s?|faturamento|faturei|faturou)\b/.test(t)) return salesReply(question, safeCtx, now);
  if (/\b(clientes?|comprador(es)?)\b/.test(t)) return clientsReply(question, safeCtx, now);
  if (/\b(compras?|entradas?|entrou|recebi|recebidas?|chegou|reposicao)\b/.test(t) && !/\bestoque\b/.test(t)) {
    return entriesReply(question, safeCtx, now);
  }
  if (/\b(estoque|saldo|prateleira|quantos? produtos?|quantidades?|tem quantos?|quantos tem)\b/.test(t)) {
    return stockReply(question, safeCtx);
  }
  if (/\b(movimenta|movimentos?|historico|saidas?|saida|perda|perdas|garantias?|estornos?)\b/.test(t)) {
    return movementsReply(question, safeCtx, now);
  }

  return helpReply();
}

// Resumo curto do contexto, para o modelo local (Ollama) quando ele existe:
// ele recebe os números já calculados em vez de inventar os seus.
export function buildContextSummary(ctx: AssistantContext): string {
  const now = ctx.now || new Date();
  const today = { from: startOfDay(now).getTime(), to: addDays(startOfDay(now), 1).getTime(), label: "hoje" };
  const todaySales = aggregateSales(ctx.movements, today.from, today.to, null);
  const stock = aggregateStock(ctx.items, null);
  const companies = (ctx.companies || []).map((c) => c.name).filter(Boolean);
  return [
    `Data de hoje: ${brDate(now)} (${dayKeyOf(now)}).`,
    `Lojas: ${companies.length ? companies.join(", ") : "nenhuma cadastrada"}.`,
    `Vendas de hoje (todas as lojas): ${todaySales.operations} venda(s), ${fmtInt(todaySales.units)} pneu(s), ${formatBRL(todaySales.value)}.`,
    `Estoque agora: ${fmtInt(stock.units)} pneu(s) em ${fmtInt(stock.products)} produto(s), valor à vista ${formatBRL(stock.valueCash)}, ${stock.reserved} reservado(s), ${stock.low} abaixo do mínimo, ${stock.zero} zerado(s).`,
    `Usuário: ${ctx.user.displayName || "—"} (${ctx.user.role || "user"}${ctx.user.companyName ? ` · ${ctx.user.companyName}` : ""}).`
  ].join("\n");
}

// Tabela em texto puro, para caber no contexto do modelo local.
export function tableToText(table?: AssistantTable): string {
  if (!table || !table.rows.length) return "";
  const head = table.columns.join(" | ");
  const body = table.rows.slice(0, 40).map((r) => r.join(" | ")).join("\n");
  return `${table.title ? table.title + "\n" : ""}${head}\n${body}`;
}


