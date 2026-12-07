import React, { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { collection, getDocs, limit, orderBy, query, where, Timestamp } from "firebase/firestore";
import { db } from "../firebase";
import { printReport } from "../utils/printReport";
import { CalendarDays, Printer, RotateCcw, Store, User, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Loader2, RefreshCw, Layers } from "lucide-react";
import { Company, MovementLog, StockItem, UserProfile, CalculationAssumptions } from "../types";
import { formatBRL, isLowStock, mapMovementDoc, toMillis } from "../utils";
import { isCostStaff } from "../utils/privateCosts";
import { inLineScope, LINE_SCOPES, normalizeLineScope, type LineScope } from "../utils/lineScope";
import { productLineOf } from "../utils/productLine";
import {
  DOT_OLD_MONTHS, DOT_WARN_MONTHS, TRUCK_POSITIONS, TUBE_TYPES,
  dotAgeLabel, dotAgeMonths, dotLabel, tireSpecOf, type TireSpec
} from "../utils/tireSpec";
import {
  ASSUMPTION_LABELS,
  DEFAULT_CALCULATION_ASSUMPTIONS,
  PAYMENT_METHOD_LABEL,
  isItabunaPneusName,
  calcSale,
  sanitizePayments
} from "../utils/calculationAssumptions";

// ─────────────────────────────────────────────────────────────────
// Central de Relatórios profissionais
//
// Cada usuário imprime o SEU relatório: escopo por empresa/filial (dono →
// a própria loja; admin → escolhe; padrão igual ao Estoque Unificado).
// Tipos separados, imprimíveis (A4, cabeçalho, totais, rodapé, página):
//   1. Estoque              — lista de produtos e saldo
//   2. Movimentações        — entradas/saídas do mês
//   3. Compras / Entradas   — por fornecedor e por nota (NF/pedido) no mês
//   4. Perdas, garantias e acertos — o que mexeu no saldo sem ser venda,
//      compra ou transferência, somado por motivo
//   5. Inventário valorizado— saldo × preço (e × custo, só para quem vê custo)
//   6. Fechamento do mês    — o saldo do último dia de um mês passado: o de
//      hoje menos o que mudou depois (com conferência contra o saldo gravado
//      em cada movimento)
//   7. Estoque crítico/zerado
//   8. Estoque parado       — com saldo e sem saída há 60/90/180 dias
//      Carga: ficha e DOT   — posição, lonas, índice de carga, câmara e DOT
//      dos pneus de carga com saldo; DOT de 3 anos ou mais primeiro
//   9. Vendas / Faturamento mensal — com PREMISSAS DE CÁLCULO (e lucro, para
//      quem vê custo)
//  10. Por usuário / operador
//  11. Baixas e aprovações  — quem pediu e quem decidiu cada baixa (só quem
//      decide: admin e dono)
//
// Linha: todos os relatórios podem sair só da CARGA ou só do PASSEIO (e
// demais), com a mesma regra do perfil "Só Carga" (utils/lineScope.ts) — a
// carga não se mistura com o passeio no papel. Quem atua numa linha só fica
// sempre nela.
//
// Premissas de cálculo (seção do relatório mensal):
//   Valem para qualquer mês. Alterar um valor recalcula o relatório.
//   Venda com mais de uma forma de pagamento usa a média das taxas
//   PONDERADA pelo valor de cada forma. Padrões versionados no código
//   (DEFAULT_CALCULATION_ASSUMPTIONS); "Restaurar padrão" volta a eles;
//   num redeploy fresco os padrões voltam sozinhos. Edições ficam no
//   navegador de quem editou (por usuário).
// ─────────────────────────────────────────────────────────────────

type ReportKind =
  | "ESTOQUE"
  | "MOVIMENTACOES"
  | "COMPRAS"
  | "OCORRENCIAS"
  | "INVENTARIO_VALORIZADO"
  | "FECHAMENTO"
  | "CRITICOS"
  | "PARADO"
  | "CARGA_FICHA"
  | "VENDAS_MENSAL"
  | "POR_USUARIO"
  | "APROVACOES";

const REPORT_KINDS: { kind: ReportKind; label: string; description: string }[] = [
  { kind: "ESTOQUE", label: "Estoque", description: "Lista de produtos e saldo por filial." },
  { kind: "MOVIMENTACOES", label: "Movimentações", description: "Entradas e saídas do mês escolhido." },
  { kind: "COMPRAS", label: "Compras / Entradas", description: "Por fornecedor e por nota (NF/pedido) no mês." },
  { kind: "OCORRENCIAS", label: "Perdas, garantias e acertos", description: "O que mexeu no saldo sem ser venda, compra ou transferência." },
  { kind: "INVENTARIO_VALORIZADO", label: "Inventário valorizado", description: "Saldo × preço (e × custo, quando você vê custo)." },
  { kind: "FECHAMENTO", label: "Fechamento do mês", description: "O estoque como estava no último dia do mês escolhido." },
  { kind: "CRITICOS", label: "Estoque crítico / zerados", description: "Produtos abaixo do mínimo ou zerados." },
  { kind: "PARADO", label: "Estoque parado", description: "Com saldo e sem saída há 60, 90 ou 180 dias." },
  { kind: "CARGA_FICHA", label: "Carga: ficha e DOT", description: "Posição, lonas, índice de carga, câmara e DOT; DOT antigo primeiro." },
  { kind: "VENDAS_MENSAL", label: "Vendas / Faturamento mensal", description: "Só Itabuna Pneus · mês escolhido + Premissas de cálculo." },
  { kind: "POR_USUARIO", label: "Por usuário / operador", description: "Movimentações separadas por usuário no mês." },
  { kind: "APROVACOES", label: "Baixas e aprovações", description: "Quem pediu e quem decidiu cada baixa no mês." }
];

interface ReportsCenterProps {
  items: StockItem[];
  companies: Company[];
  user: UserProfile;
  // Lista AO VIVO do App (só os últimos movimentos). Os relatórios do mês
  // buscam o mês inteiro no banco e usam esta lista só para o que acabou de
  // acontecer — ou, se a busca falhar, como reserva (com o aviso de corte).
  movements: MovementLog[];
  movementsTruncated?: boolean;
  onLoadMoreMovements?: () => void;
  loadingMore?: boolean;
  // Linha de atuação de quem está vendo (ex.: "Só Carga"). A lista ao vivo já
  // chega filtrada; a busca do mês precisa aplicar o mesmo corte.
  lineScope?: LineScope;
}

// ── Busca do mês inteiro ──
// O App mantém na memória só os últimos 400 movimentos (MOVEMENTS_WINDOW): num
// mês cheio, Movimentações, Vendas e Por usuário saíam com total MENOR, a menos
// que alguém clicasse em "Carregar mais" até o aviso sumir. Agora o relatório
// busca o mês escolhido direto no banco, por faixa de data (mesmo índice
// companyId + timestamp do Histórico por medida), e junta com a lista ao vivo.
// O teto existe para o relatório nunca mentir em silêncio: se o mês passar
// dele, a tela avisa.
const MONTH_FETCH_LIMIT = 5000;
// O Firestore aceita até 30 valores num filtro "in".
const IN_CHUNK = 30;
// Linha escolhida para os relatórios, guardada no aparelho.
const LINE_STORAGE_KEY = "cs.relatorios.linha";

interface MonthFetch {
  key: string;
  status: "loading" | "ok" | "error";
  rows: MovementLog[];
  capped: boolean;
  error: string;
  // Operações do mês estornadas DEPOIS do fim do mês (o estorno não está nas
  // linhas do mês, mas a operação não pode contar como se valesse).
  reversedLater: string[];
  reversalCheckFailed: boolean;
}

// ── Pedidos de baixa (relatório Baixas e aprovações) ──
// Um mês de pedidos cabe com folga; acima disso a tela avisa.
const EXITS_FETCH_LIMIT = 3000;

interface ExitItemRow {
  stockItemId: string; sku: string; brand: string; model: string; size: string;
  quantity: number; unitPrice: number;
}

interface ExitRow {
  id: string; companyId: string; companyName: string;
  origin: string; reason: string; status: string;
  items: ExitItemRow[];
  requestedByUid: string; requestedByName: string; requestedAt: number;
  reviewedByUid: string; reviewedByName: string; reviewedAt: number; reviewNote: string;
  operationId: string; partyName: string; docNumber: string;
}

interface ExitsFetch {
  key: string;
  status: "loading" | "ok" | "error";
  rows: ExitRow[];
  capped: boolean;
  error: string;
}

function mapExitDoc(id: string, data: any): ExitRow {
  const items: ExitItemRow[] = Array.isArray(data?.items)
    ? data.items.map((it: any) => ({
        stockItemId: String(it?.stockItemId || ""),
        sku: String(it?.sku || ""),
        brand: String(it?.brand || ""),
        model: String(it?.model || ""),
        size: String(it?.size || ""),
        quantity: Math.abs(Number(it?.quantity) || 0),
        unitPrice: Number(it?.unitPrice) || 0
      }))
    : [];
  return {
    id,
    companyId: String(data?.companyId || ""),
    companyName: String(data?.companyName || ""),
    origin: String(data?.origin || ""),
    reason: String(data?.reason || ""),
    status: String(data?.status || ""),
    items,
    requestedByUid: String(data?.requestedByUid || ""),
    requestedByName: String(data?.requestedByName || data?.requestedByEmail || "—"),
    requestedAt: toMillis(data?.requestedAt),
    reviewedByUid: String(data?.reviewedByUid || ""),
    reviewedByName: String(data?.reviewedByName || ""),
    reviewedAt: toMillis(data?.reviewedAt),
    reviewNote: String(data?.reviewNote || ""),
    operationId: String(data?.operationId || ""),
    partyName: String(data?.partyName || ""),
    docNumber: String(data?.docNumber || "")
  };
}

function monthRange(ym: string): { start: Date; end: Date } {
  const [y, m] = ym.split("-").map(Number);
  const year = y || new Date().getFullYear();
  const monthIndex = (m || 1) - 1;
  return { start: new Date(year, monthIndex, 1), end: new Date(year, monthIndex + 1, 1) };
}

// Os movimentos de UM mês, do banco (mesma consulta do App e do Histórico por
// medida: companyId + timestamp para o dono, só timestamp para quem lê tudo).
async function fetchMonthMovements(ym: string, ownCompanyId: string): Promise<{ rows: MovementLog[]; capped: boolean }> {
  const { start, end } = monthRange(ym);
  const constraints: any[] = [];
  if (ownCompanyId) constraints.push(where("companyId", "==", ownCompanyId));
  constraints.push(where("timestamp", ">=", Timestamp.fromDate(start)));
  constraints.push(where("timestamp", "<", Timestamp.fromDate(end)));
  constraints.push(orderBy("timestamp", "desc"));
  constraints.push(limit(MONTH_FETCH_LIMIT));
  const snap = await getDocs(query(collection(db, "movements"), ...constraints));
  const rows: MovementLog[] = [];
  snap.forEach((d: any) => rows.push(mapMovementDoc(d.id, d.data())));
  return { rows, capped: rows.length >= MONTH_FETCH_LIMIT };
}

const ymOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

// "2026-09".."2026-12" → ["2026-09","2026-10","2026-11","2026-12"]
function monthsBetween(fromYm: string, toYm: string): string[] {
  const out: string[] = [];
  let [y, m] = fromYm.split("-").map(Number);
  const [ty, tm] = toYm.split("-").map(Number);
  while (out.length < 36 && (y < ty || (y === ty && m <= tm))) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

// Vários meses de movimentos (Estoque parado e Fechamento).
interface RangeFetch {
  key: string;
  status: "loading" | "ok" | "error";
  rows: MovementLog[];
  capped: boolean;
  error: string;
  done: number;
  total: number;
}

const DAY_MS = 86_400_000;
const IDLE_OPTIONS = [60, 90, 180];

function fetchErrorText(err: any): string {
  const code = err?.code;
  if (code === "permission-denied") return "o banco recusou a leitura — se a sua loja mudou, saia e entre de novo";
  if (code === "failed-precondition") return "o banco pediu um índice que ainda não existe";
  if (code === "unavailable") return "sem conexão com o banco";
  return code ? `erro ${code}` : "erro desconhecido";
}

interface ConsolidatedRow {
  sku: string;
  brand: string;
  model: string;
  size: string;
  description: string;
  priceCash: number;
  priceInstallment: number;
  costPrice: number;                       // custo informado (0 = não informado)
  minStock?: number;
  perCompany: Record<string, number>;      // companyId → quantidade
  total: number;
  anyDoc: boolean;
  lowStockDoc: StockItem | null;           // doc para isLowStock
}

// Quem imprime é utils/printReport: copia só a .print-area para fora do app,
// e o A4 deitado está no index.css. Aqui só o acabamento do papel.
// As colunas de filial mostram o nome INTEIRO (quebrando em 2 linhas): cortado
// em 8 letras, as três "Central ..." viravam três colunas "CENTRAL" iguais.
const PAGE_BREAK_STYLE = `
@media print {
  .print-clone .print-area {
    position: static !important; overflow: visible !important;
    border: 0 !important; border-radius: 0 !important; box-shadow: none !important; padding: 0 !important;
    background: white !important; color: black !important;
  }
  .print-clone .print-area table { font-size: 9px; }
  /* Linhas mais baixas no papel (mesma letra): ~21px -> ~15px, mais produtos
     por folha e menos folhas. */
  .print-clone .print-area td, .print-clone .print-area th {
    padding-top: 1.5px !important; padding-bottom: 1.5px !important; line-height: 1.25;
  }
  .print-area thead { display: table-header-group; }
  .print-area tfoot { display: table-footer-group; }
  .print-area tr { page-break-inside: avoid; break-inside: avoid; }
  .print-area h1, .print-area h2, .print-area h3 { page-break-after: avoid; }
}
`;

const MONTH_NAMES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

function currentYearMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

function inMonth(millis: number, ym: string): boolean {
  if (!millis) return false;
  const d = new Date(millis);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` === ym;
}

function fmtMoney(v: number): string { return formatBRL(Number(v) || 0); }

export default function ReportsCenter({
  items, companies, user, movements, movementsTruncated, onLoadMoreMovements, loadingMore, lineScope = ""
}: ReportsCenterProps) {
  const isAdmin = user.role === "admin";
  const canSeeCost = isCostStaff(user);   // custo é privado: só admin/dono (firestore stock_costs)

  const [kind, setKind] = useState<ReportKind>("ESTOQUE");
  const [month, setMonth] = useState<string>(currentYearMonth());
  const [companyIds, setCompanyIds] = useState<string[]>([]);
  const [generatedAt, setGeneratedAt] = useState<Date>(new Date());

  // ── Premissas de cálculo ──
  // Padrões versionados no código (DEFAULT_CALCULATION_ASSUMPTIONS), só Itabuna
  // Pneus. Qualquer usuário abre um relatório da Itabuna e o cálculo FUNCIONA
  // com os mesmos padrões. Editar recalcula SÓ o relatório aberto nesta sessão;
  // NÃO grava no banco nem no navegador — quem recarregar, quem for outro
  // usuário e quem redeployar (ex.: GitHub) volta sempre aos padrões do código.
  // "Restaurar padrão" volta na hora. Padrão restaurado também após redeploy.
  const [assumptions, setAssumptions] = useState<CalculationAssumptions>(() => ({ ...DEFAULT_CALCULATION_ASSUMPTIONS }));
  const [showAssumptions, setShowAssumptions] = useState(true);

  const updateAssumption = (key: keyof CalculationAssumptions, raw: string) => {
    const n = Number(raw.replace(",", "."));
    const value = Number.isFinite(n) && n >= 0 ? n : 0;
    setAssumptions(prev => ({ ...prev, [key]: value }));
  };

  const restoreDefaults = () => {
    setAssumptions({ ...DEFAULT_CALCULATION_ASSUMPTIONS });
  };

  // ── Escopo por usuário/filial (mesmo padrão do Estoque Unificado) ──
  const defaultCompanyIds = useMemo(() => {
    if (isAdmin || user.role === "vendedor") return companies.map(c => c.id);
    return companies.filter(c => c.id === user.companyId).map(c => c.id);
  }, [companies, isAdmin, user.role, user.companyId]);

  useEffect(() => {
    setCompanyIds(prev =>
      prev.length === 0
        ? defaultCompanyIds
        : prev.filter(id => companies.some(c => c.id === id))
    );
  }, [defaultCompanyIds, companies]);

  const scopeCompanies = useMemo(
    () => companies.filter(c => companyIds.includes(c.id)),
    [companies, companyIds]
  );
  const scopeCompanyIds = useMemo(() => new Set(companyIds), [companyIds]);

  const toggleCompany = (id: string) => {
    setCompanyIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  // Navegação rápida entre meses do relatório (‹ › e "este mês"): conferir
  // mês a mês digitando o mês no seletor era o atrito de todo fechamento.
  const shiftMonth = (delta: number) => {
    const { start } = monthRange(month);
    const next = new Date(start.getFullYear(), start.getMonth() + delta, 1);
    setMonth(`${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`);
  };

  // ── Linha do relatório: todas, só carga, ou passeio e demais ──
  // Mesma regra do perfil "Só Carga" (pneu de carga + câmara, protetor e roda
  // de caminhão). Quem atua numa linha só fica presa nela; os outros escolhem,
  // e a escolha fica guardada no aparelho.
  const [chosenLine, setChosenLine] = useState<LineScope>(() => {
    try { return normalizeLineScope(localStorage.getItem(LINE_STORAGE_KEY)); } catch { return ""; }
  });
  const chooseLine = (value: LineScope) => {
    setChosenLine(value);
    try { localStorage.setItem(LINE_STORAGE_KEY, value); } catch { /* vale só nesta tela */ }
  };
  const reportLine: LineScope = lineScope || chosenLine;
  const reportLineLabel = reportLine ? (LINE_SCOPES.find(s => s.value === reportLine)?.label || "") : "";

  // ── Estoque consolidado (só docs das filiais selecionadas) ──
  const stockRows = useMemo((): ConsolidatedRow[] => {
    const bySku = new Map<string, ConsolidatedRow>();
    for (const item of items) {
      const companyId = item.companyId || "";
      if (!scopeCompanyIds.has(companyId)) continue;
      if (reportLine && !inLineScope(item, reportLine)) continue;
      const sku = item.sku || item.id;
      let row = bySku.get(sku);
      if (!row) {
        row = {
          sku,
          brand: item.brand || "",
          model: item.model || "",
          size: item.size || "",
          description: `${item.brand || ""} ${item.model || ""} ${item.size || ""}`.trim(),
          priceCash: Number(item.priceCash ?? item.price) || 0,
          priceInstallment: Number(item.priceInstallment ?? item.priceCash ?? item.price) || 0,
          costPrice: 0,
          minStock: item.minStock,
          perCompany: {},
          total: 0,
          anyDoc: false,
          lowStockDoc: null
        };
        bySku.set(sku, row);
      }
      const qty = Number(item.quantity) || 0;
      row.perCompany[companyId] = (row.perCompany[companyId] || 0) + qty;
      row.total += qty;
      row.anyDoc = true;
      // preço/custo: da primeira filial que tiver preenchido
      if (!row.priceCash) row.priceCash = Number(item.priceCash ?? item.price) || 0;
      if (!row.priceInstallment) row.priceInstallment = Number(item.priceInstallment ?? item.priceCash ?? item.price) || 0;
      if (!row.costPrice && Number(item.costPrice) > 0) row.costPrice = Number(item.costPrice) || 0;
      if (row.minStock === undefined && item.minStock !== undefined) row.minStock = item.minStock;
      if (!row.lowStockDoc) row.lowStockDoc = item;
    }
    return Array.from(bySku.values())
      .filter(r => r.anyDoc)
      .sort((a, b) => a.sku.localeCompare(b.sku));
  }, [items, scopeCompanyIds, reportLine]);

  const stockTotals = useMemo(() => {
    let units = 0, valueCash = 0, valueInstallment = 0, valueCost = 0, costKnown = 0;
    for (const r of stockRows) {
      units += r.total;
      valueCash += r.total * r.priceCash;
      valueInstallment += r.total * r.priceInstallment;
      if (r.costPrice > 0) { valueCost += r.total * r.costPrice; costKnown += r.total; }
    }
    return { units, valueCash, valueInstallment, valueCost, costKnown };
  }, [stockRows]);

  const criticalRows = useMemo(
    () => stockRows.filter(r =>
      r.total === 0 || (r.lowStockDoc ? isLowStock(r.lowStockDoc, r.total) : false)
    ),
    [stockRows]
  );

  // ── Movimentos do mês: o MÊS INTEIRO, buscado no banco ──
  // Quem lê o histórico de todas as lojas (admin, vendedor, sem loja) busca
  // tudo; o dono busca só a própria loja — é o que as regras do banco deixam,
  // e é a mesma consulta que o App usa para a lista ao vivo.
  const globalReader = isAdmin || user.role === "vendedor" || !user.companyId;
  const ownCompanyId = globalReader ? "" : (user.companyId || "");
  const needsMonth =
    kind === "MOVIMENTACOES" || kind === "COMPRAS" || kind === "OCORRENCIAS" ||
    kind === "VENDAS_MENSAL" || kind === "POR_USUARIO" || kind === "APROVACOES";
  const [refreshTick, setRefreshTick] = useState(0);
  const monthKey = `${month}|${ownCompanyId}|${refreshTick}`;
  const [monthFetch, setMonthFetch] = useState<MonthFetch | null>(null);
  const monthCacheRef = useRef(new Map());   // monthKey → MonthFetch (só as buscas que deram certo)

  useEffect(() => {
    if (!needsMonth) return;
    const cached = monthCacheRef.current.get(monthKey);
    if (cached) { setMonthFetch(cached); return; }
    let cancelled = false;
    const { start, end } = monthRange(month);
    setMonthFetch({ key: monthKey, status: "loading", rows: [], capped: false, error: "", reversedLater: [], reversalCheckFailed: false });
    (async () => {
      try {
        const base = collection(db, "movements");
        const { rows } = await fetchMonthMovements(month, ownCompanyId);

        // Estorno feito DEPOIS do mês, de uma operação do mês: a linha do
        // estorno não está no mês, mas a operação não pode contar como válida.
        // Só existe para mês que já acabou (no mês corrente, tudo está dentro).
        const reversedLater = new Set<string>();
        let reversalCheckFailed = false;
        if (end.getTime() <= Date.now()) {
          const reversedInMonth = new Set(rows.map(m => m.reversalOf).filter(Boolean));
          const opIds = Array.from(new Set(
            rows
              .filter(m => !m.reversalOf && m.operationId && !reversedInMonth.has(m.operationId))
              .map(m => m.operationId as string)
          ));
          try {
            const chunks: string[][] = [];
            for (let i = 0; i < opIds.length; i += IN_CHUNK) chunks.push(opIds.slice(i, i + IN_CHUNK));
            const snaps = await Promise.all(chunks.map(chunk => {
              const c: any[] = [];
              if (ownCompanyId) c.push(where("companyId", "==", ownCompanyId));
              c.push(where("reversalOf", "in", chunk));
              return getDocs(query(base, ...c));
            }));
            for (const s of snaps) s.forEach((d: any) => { const r = d.data()?.reversalOf; if (r) reversedLater.add(r); });
          } catch (err) {
            // Sem a conferência, vale o que já se sabe (estornos dentro do mês
            // e os da lista ao vivo) — e o relatório avisa.
            console.warn("[RELATÓRIOS] Não foi possível conferir estornos posteriores ao mês:", err);
            reversalCheckFailed = true;
          }
        }

        const result: MonthFetch = {
          key: monthKey,
          status: "ok",
          rows,
          capped: rows.length >= MONTH_FETCH_LIMIT,
          error: "",
          reversedLater: Array.from(reversedLater),
          reversalCheckFailed
        };
        monthCacheRef.current.set(monthKey, result);
        if (!cancelled) setMonthFetch(result);
      } catch (err: any) {
        console.error("[RELATÓRIOS] Erro ao buscar os movimentos do mês:", err);
        if (!cancelled) {
          setMonthFetch({ key: monthKey, status: "error", rows: [], capped: false, error: fetchErrorText(err), reversedLater: [], reversalCheckFailed: false });
        }
      }
    })();
    return () => { cancelled = true; };
  }, [needsMonth, monthKey]);

  // ── Pedidos de baixa do mês (Baixas e aprovações) ──
  // Quem decide baixa é o administrador (todas as lojas) e o dono (a loja
  // dele) — é o que as regras de stock_exits deixam ler. A consulta por loja e
  // data usa o índice companyId + requestedAt; se ele não estiver publicado no
  // banco, cai para a consulta só por loja e separa o mês aqui (mais leitura,
  // mesmo resultado). Os movimentos do mês vêm junto para marcar o estorno.
  const canDecide = isAdmin || (user.role === "alimentador" && !!user.companyId);
  const needsExits = kind === "APROVACOES" && canDecide;
  const exitsKey = `${month}|${isAdmin ? "" : user.companyId || ""}|${refreshTick}`;
  const [exitsFetch, setExitsFetch] = useState<ExitsFetch | null>(null);
  const exitsCacheRef = useRef(new Map());   // exitsKey → ExitsFetch (só as que deram certo)

  useEffect(() => {
    if (!needsExits) return;
    const cached = exitsCacheRef.current.get(exitsKey);
    if (cached) { setExitsFetch(cached); return; }
    let cancelled = false;
    const { start, end } = monthRange(month);
    const startMs = start.getTime();
    const endMs = end.getTime();
    setExitsFetch({ key: exitsKey, status: "loading", rows: [], capped: false, error: "" });
    (async () => {
      try {
        const base = collection(db, "stock_exits");
        const inMonthRange = [
          where("requestedAt", ">=", Timestamp.fromDate(start)),
          where("requestedAt", "<", Timestamp.fromDate(end))
        ];
        const found: { id: string; data: any }[] = [];
        let capped = false;
        if (isAdmin) {
          const snap = await getDocs(query(base, ...inMonthRange, orderBy("requestedAt", "desc"), limit(EXITS_FETCH_LIMIT)));
          snap.forEach((d: any) => found.push({ id: d.id, data: d.data() }));
          capped = found.length >= EXITS_FETCH_LIMIT;
        } else {
          const own = user.companyId || "";
          try {
            const snap = await getDocs(query(
              base, where("companyId", "==", own), ...inMonthRange, orderBy("requestedAt", "desc"), limit(EXITS_FETCH_LIMIT)
            ));
            snap.forEach((d: any) => found.push({ id: d.id, data: d.data() }));
            capped = found.length >= EXITS_FETCH_LIMIT;
          } catch (err: any) {
            if (err?.code !== "failed-precondition") throw err;
            console.warn(
              "[RELATÓRIOS] Índice composto ausente (stock_exits: companyId + requestedAt) — buscando os pedidos da loja e separando o mês aqui. " +
              "Para a consulta enxuta rode: firebase deploy --only firestore:indexes"
            );
            const snap = await getDocs(query(base, where("companyId", "==", own)));
            snap.forEach((d: any) => {
              const data = d.data();
              const at = toMillis(data?.requestedAt);
              if (at >= startMs && at < endMs) found.push({ id: d.id, data });
            });
          }
        }
        const result: ExitsFetch = {
          key: exitsKey,
          status: "ok",
          rows: found.map(f => mapExitDoc(f.id, f.data)),
          capped,
          error: ""
        };
        exitsCacheRef.current.set(exitsKey, result);
        if (!cancelled) setExitsFetch(result);
      } catch (err: any) {
        console.error("[RELATÓRIOS] Erro ao buscar os pedidos de baixa do mês:", err);
        if (!cancelled) setExitsFetch({ key: exitsKey, status: "error", rows: [], capped: false, error: fetchErrorText(err) });
      }
    })();
    return () => { cancelled = true; };
  }, [needsExits, exitsKey]);

  // ── Vários meses de movimentos (Estoque parado e Fechamento) ──
  // Parado: do início da janela (60/90/180 dias) até hoje. Fechamento de um
  // mês passado: tudo DEPOIS do fim dele até hoje (o saldo daquele dia é o de
  // hoje menos o que mudou depois). Um mês por consulta, com o mesmo índice do
  // relatório do mês; meses já buscados ficam guardados até "Atualizar".
  const [idleDays, setIdleDays] = useState<number>(90);
  const nowYm = currentYearMonth();
  const closingIsPast = month < nowYm;
  const rangeSpec: { from: string; to: string } | null =
    kind === "PARADO"
      ? { from: ymOf(new Date(Date.now() - idleDays * DAY_MS)), to: nowYm }
      : kind === "FECHAMENTO" && closingIsPast
        ? { from: ymOf(monthRange(month).end), to: nowYm }
        : null;
  const rangeKey = rangeSpec ? `${rangeSpec.from}..${rangeSpec.to}|${ownCompanyId}|${refreshTick}` : "";
  const [rangeFetch, setRangeFetch] = useState<RangeFetch | null>(null);
  const rangeCacheRef = useRef(new Map());   // `${ym}|${empresa}|${tick}` → { rows, capped }

  useEffect(() => {
    if (!rangeSpec) return;
    let cancelled = false;
    const months = monthsBetween(rangeSpec.from, rangeSpec.to);
    setRangeFetch({ key: rangeKey, status: "loading", rows: [], capped: false, error: "", done: 0, total: months.length });
    (async () => {
      try {
        const rows: MovementLog[] = [];
        let capped = false;
        for (let i = 0; i < months.length; i++) {
          const cacheKey = `${months[i]}|${ownCompanyId}|${refreshTick}`;
          let got = rangeCacheRef.current.get(cacheKey);
          if (!got) {
            got = await fetchMonthMovements(months[i], ownCompanyId);
            rangeCacheRef.current.set(cacheKey, got);
          }
          rows.push(...got.rows);
          if (got.capped) capped = true;
          if (cancelled) return;
          setRangeFetch({ key: rangeKey, status: "loading", rows: [], capped, error: "", done: i + 1, total: months.length });
        }
        if (!cancelled) setRangeFetch({ key: rangeKey, status: "ok", rows, capped, error: "", done: months.length, total: months.length });
      } catch (err: any) {
        console.error("[RELATÓRIOS] Erro ao buscar os movimentos dos últimos meses:", err);
        if (!cancelled) setRangeFetch({ key: rangeKey, status: "error", rows: [], capped: false, error: fetchErrorText(err), done: 0, total: months.length });
      }
    })();
    return () => { cancelled = true; };
  }, [rangeKey]);

  const rangeState: RangeFetch | null = rangeSpec && rangeFetch && rangeFetch.key === rangeKey ? rangeFetch : null;
  const rangeLoading = !!rangeSpec && (!rangeState || rangeState.status === "loading");
  const rangeFailed = !!rangeSpec && rangeState?.status === "error";
  // Banco + lista ao vivo (o que acabou de acontecer), sem repetir.
  const rangeRows: MovementLog[] = useMemo(() => {
    if (!rangeSpec || rangeState?.status !== "ok") return [];
    const startMs = monthRange(rangeSpec.from).start.getTime();
    const byId = new Map<string, MovementLog>();
    for (const m of rangeState.rows) byId.set(m.id, m);
    for (const m of movements) if (toMillis(m.timestamp) >= startMs) byId.set(m.id, m);
    return Array.from(byId.values());
  }, [rangeState, movements, rangeKey]);

  const exitsState: ExitsFetch | null = exitsFetch && exitsFetch.key === exitsKey ? exitsFetch : null;
  const exitsLoading = needsExits && (!exitsState || exitsState.status === "loading");
  const exitsFailed = needsExits && exitsState?.status === "error";

  const monthState: MonthFetch | null = monthFetch && monthFetch.key === monthKey ? monthFetch : null;
  const monthLoading = needsMonth && (!monthState || monthState.status === "loading");
  const monthFailed = needsMonth && monthState?.status === "error";
  // Sem a busca do mês, o relatório cai para a lista ao vivo — e aí vale o
  // aviso antigo de que pode faltar histórico.
  const monthTruncated = monthFailed ? !!movementsTruncated : !!monthState?.capped;

  // Produto de cada movimento: a linha (carga/passeio) vem da ficha, e o custo
  // (relatórios de compras e de lucro) também.
  const itemById: Map<string, StockItem> = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);
  const inReportLine = (m: MovementLog) =>
    !reportLine || inLineScope((m.stockItemId && itemById.get(m.stockItemId)) || m, reportLine);

  // Todos os movimentos do mês (de todas as filiais que a pessoa enxerga),
  // INCLUSIVE as linhas de estorno: banco + lista ao vivo, sem repetir.
  const monthMovementsAll: MovementLog[] = useMemo(() => {
    const byId = new Map<string, MovementLog>();
    if (monthState?.status === "ok") {
      for (const m of monthState.rows) byId.set(m.id, m);
    }
    for (const m of movements) if (inMonth(toMillis(m.timestamp), month)) byId.set(m.id, m);
    return Array.from(byId.values());
  }, [monthState, movements, month]);
  // Os mesmos, só na linha do relatório.
  const monthMovements: MovementLog[] = useMemo(
    () => (reportLine ? monthMovementsAll.filter(inReportLine) : monthMovementsAll),
    [monthMovementsAll, reportLine, itemById]
  );

  // Operações estornadas: as que têm um movimento de estorno apontando para
  // elas — no mês, na lista ao vivo ou encontrado pela conferência acima. Vale
  // a operação inteira, de qualquer linha.
  const reversedOperationKeys: Set<string> = useMemo(() => {
    const set = new Set<string>();
    for (const m of monthMovementsAll) if (m.reversalOf) set.add(m.reversalOf);
    for (const m of movements) if (m.reversalOf) set.add(m.reversalOf);
    for (const id of monthState?.reversedLater || []) set.add(id);
    return set;
  }, [monthMovementsAll, movements, monthState]);

  const opKeyOf = (m: MovementLog) => m.operationId || `solo:${m.id}`;
  const isReversedOp = (m: MovementLog) => reversedOperationKeys.has(opKeyOf(m));

  // Do mês, nas filiais escolhidas — com as linhas de estorno (o relatório de
  // Movimentações mostra as duas pontas, fora da soma).
  const scopedMonthAll: MovementLog[] = useMemo(
    () => monthMovements.filter(m => scopeCompanyIds.has(m.companyId || "")),
    [monthMovements, scopeCompanyIds]
  );
  // Do mês, nas filiais escolhidas, SÓ o que vale: sem estorno e sem operação estornada.
  const scopedMonthMovements: MovementLog[] = useMemo(
    () => scopedMonthAll.filter(m => !m.reversalOf && !isReversedOp(m)),
    [scopedMonthAll, reversedOperationKeys]
  );

  // ── Premissas de cálculo aplicam-se APENAS à filial Itabuna Pneus ──
  // (definida em utils/calculationAssumptions.ts; casa por nome da empresa.)
  // (as outras empresas não usam este cálculo; demais relatórios seguem
  // com o escopo de filial escolhido.) Reconhece pela empresa (id + nome).
  const itabunaCompanyIds = useMemo(() => {
    const set = new Set<string>();
    for (const c of companies) if (isItabunaPneusName(c.name)) set.add(c.id);
    return set;
  }, [companies]);

  const hasItabunaPneus = itabunaCompanyIds.size > 0;

  const isItabunaMovement = (m: MovementLog) =>
    (!!m.companyId && itabunaCompanyIds.has(m.companyId)) || isItabunaPneusName(m.companyName);

  // Vendas da Itabuna Pneus no mês (ignora o seletor de filial: este cálculo
  // é só desta empresa; reversões fora; o mês inteiro, buscado no banco). De
  // TODAS as linhas: a venda que mistura carga e passeio precisa do valor
  // inteiro para dividir a forma de pagamento (ver `sales`).
  const itabunaMonthSales: MovementLog[] = useMemo(() =>
    monthMovementsAll.filter(m =>
      !m.reversalOf &&
      isItabunaMovement(m)
    ),
    [monthMovementsAll, itabunaCompanyIds]
  );

  // Custo de UM pneu pelo cadastro (0 = não informado). Travado em quem vê
  // custo: enquanto a regra de stock_costs não estiver publicada, ainda há
  // produto com custo no documento público, e o vendedor o receberia.
  const unitCostOf = (stockItemId?: string) => {
    if (!canSeeCost) return 0;
    const item = stockItemId ? itemById.get(stockItemId) : undefined;
    return item && Number(item.costPrice) > 0 ? Number(item.costPrice) : 0;
  };

  // ── Vendas / Faturamento mensal ──
  const sales: SalesAgg = useMemo(() => {
    const byOp = new Map<string, SaleRow & { fullAmount: number; inLine: boolean }>();
    for (const m of itabunaMonthSales) {   // SÓ Itabuna Pneus — as outras filiais não usam este cálculo
      if (m.type !== "SAIDA") continue;
      if ((m.operationReason || "").trim() !== "Venda") continue;
      const key = m.operationId || `solo:${m.id}`;
      if (reversedOperationKeys.has(key)) continue;               // venda estornada não conta
      const amount = Number(m.totalAmount) || 0;
      let row = byOp.get(key);
      if (!row) {
        row = {
          key,
          millis: toMillis(m.timestamp),
          company: m.companyName || "",
          operatorUid: m.requestedByUid || m.userId || "",
          operator: m.requestedByName || m.userEmail || "—",
          amount: 0, units: 0, payments: m.payments,
          partial: false, cost: 0, costComplete: true,
          fullAmount: 0, inLine: false
        };
        byOp.set(key, row);
      }
      row.fullAmount += amount;
      if (!row.payments && m.payments) row.payments = m.payments;
      // Pneu fora da linha do relatório: não entra, mas a venda fica marcada
      // como parte de uma venda maior.
      if (!inReportLine(m)) { row.partial = true; continue; }
      row.inLine = true;
      const units = Math.abs(Number(m.quantity) || 0);
      row.amount += amount;
      row.units += units;
      // Custo do que saiu, pelo custo ATUAL do cadastro (a venda não grava o
      // custo do dia — ele é privado e o histórico de vendas não é).
      const unitCost = unitCostOf(m.stockItemId);
      row.cost += unitCost * units;
      if (!unitCost) row.costComplete = false;
    }
    const list: SaleRow[] = Array.from(byOp.values())
      .filter(s => s.inLine)
      .map(({ fullAmount, inLine, ...s }) => {
        // Venda com carga e passeio juntos, vista numa linha só: a forma de
        // pagamento é da venda inteira, então vai dividida na proporção do
        // valor — senão a taxa sairia sobre o que não está no relatório.
        if (!s.partial || fullAmount <= 0) return s;
        const share = s.amount / fullAmount;
        return { ...s, payments: sanitizePayments(s.payments).map(p => ({ ...p, amount: p.amount * share })) };
      })
      .sort((a, b) => a.millis - b.millis);

    let totalSales = 0, totalUnits = 0, totalTax = 0, totalFees = 0;
    let netWithInfo = 0, salesWithPaymentInfo = 0, salesWithoutPaymentInfo = 0;
    const paymentMix = new Map<string, number>();   // forma → valor pago
    let operationsNotCovering = 0;
    const taxRate = Number(assumptions.impostoSobreVenda) || 0;
    // Lucro: só das vendas em que TODO pneu tem custo no cadastro. Venda sem
    // custo fica fora (e é contada), nunca entra como custo zero.
    let costTotal = 0, salesWithCost = 0, netWithCost = 0, salesWithoutCost = 0;

    for (const s of list) {
      totalSales += s.amount;
      totalUnits += s.units;
      const calc = calcSale(s.amount, sanitizePayments(s.payments), assumptions);
      totalTax += calc.taxAmount;
      if (calc.hasPaymentInfo) {
        salesWithPaymentInfo += s.amount;
        totalFees += calc.feeAmount || 0;
        netWithInfo += calc.netAmount || 0;
        if (!calc.paymentsCoverSale) operationsNotCovering += 1;
        for (const p of sanitizePayments(s.payments)) {
          const label = PAYMENT_METHOD_LABEL[p.method] || p.method;
          paymentMix.set(label, (paymentMix.get(label) || 0) + p.amount);
        }
      } else {
        salesWithoutPaymentInfo += s.amount;
      }
      if (s.costComplete) {
        costTotal += s.cost;
        salesWithCost += s.amount;
        // Mesmo líquido do relatório: venda − imposto − taxa (taxa 0 quando a
        // forma de pagamento não foi informada, como no total do mês).
        netWithCost += s.amount - calc.taxAmount - (calc.feeAmount || 0);
      } else {
        salesWithoutCost += 1;
      }
    }
    // imposto incide sobre TODA venda do mês; taxa só sobre o que tem forma informada.
    const taxOnAll = totalSales * taxRate / 100;
    return {
      list, totalSales, totalUnits, totalTax, totalFees, netWithInfo,
      salesWithPaymentInfo, salesWithoutPaymentInfo, operationsNotCovering,
      paymentMix: Array.from(paymentMix.entries()).sort((a, b) => b[1] - a[1]),
      taxOnAll,
      netOnSalesWithInfo: salesWithPaymentInfo - totalTax /* informativo */ ,
      saleCount: list.length,
      costTotal, salesWithCost, netWithCost, salesWithoutCost,
      profit: netWithCost - costTotal,
      partialCount: list.filter(s => s.partial).length
    };
  }, [itabunaMonthSales, reversedOperationKeys, assumptions, itemById, reportLine, canSeeCost]);

  // ── Compras / Entradas do mês ──
  // Compra = entrada com motivo "Compra / Reposição", cadastro de produto novo
  // (que traz NF e fornecedor) e importação de nota. Devolução, garantia,
  // sobra de inventário, transferência, restauração de backup e a
  // sincronização com o ERP NÃO são compra. Estorno e entrada estornada saem.
  const purchases: PurchasesAgg = useMemo(() => {
    const notes = new Map<string, PurchaseNote>();
    const suppliers = new Map<string, PurchaseSupplier>();
    let units = 0, value = 0, estimatedValue = 0, unknownValueLines = 0, lines = 0, reversedLeftOut = 0;
    // Mesmo texto, com ou sem espaço/ponto/traço: "NF 1234" = "nf-1234".
    const docKey = (s: string) => s.toUpperCase().replace(/[^0-9A-Z]/g, "");

    // Em ordem de data: a nota mostra o número, o fornecedor e quem lançou
    // como no PRIMEIRO lançamento dela.
    const ordered = [...scopedMonthAll].sort((a, b) => toMillis(a.timestamp) - toMillis(b.timestamp));
    for (const m of ordered) {
      if (m.reversalOf) continue;                       // a linha do estorno
      const origin = purchaseOriginOf(m);
      if (!origin) continue;
      if (isReversedOp(m)) { reversedLeftOut += 1; continue; }   // compra estornada

      const qty = Math.abs(Number(m.quantity) || 0);
      const recorded = Number(m.totalAmount) > 0
        ? Number(m.totalAmount)
        : Number(m.unitPrice) > 0 ? Number(m.unitPrice) * qty : 0;
      // Sem valor na entrada (cadastro e importação não gravam valor): o custo
      // do cadastro dá uma estimativa, marcada com *.
      const estimate = recorded > 0 ? 0 : unitCostOf(m.stockItemId) * qty;
      const lineValue = recorded || estimate;
      lines += 1;
      units += qty;
      value += lineValue;
      if (!recorded && estimate) estimatedValue += estimate;
      if (!lineValue) unknownValueLines += 1;

      const supplierName = (m.partyName || "").trim();
      const docNumber = (m.docNumber || "").trim();
      const millis = toMillis(m.timestamp);
      // Uma nota: a mesma NF/pedido do mesmo fornecedor na mesma loja — junta
      // o cadastro dos pneus novos (um movimento por produto) com a entrada
      // dos que já existiam. Sem número: a operação de Entradas e Saídas, ou
      // o mesmo fornecedor no mesmo dia.
      const noteKey = docNumber
        ? `nf|${m.companyId}|${docKey(docNumber)}|${supplierName.toUpperCase()}`
        : m.operationId
          ? `op|${m.operationId}`
          : `dia|${m.companyId}|${supplierName.toUpperCase()}|${new Date(millis).toLocaleDateString("pt-BR")}`;
      let note = notes.get(noteKey);
      if (!note) {
        note = {
          key: noteKey, millis, docNumber, supplier: supplierName, company: m.companyName || "",
          origins: [], lines: 0, units: 0, value: 0, estimated: false, unknown: false,
          by: m.requestedByName || m.userEmail || "—", observation: ""
        };
        notes.set(noteKey, note);
      }
      note.lines += 1;
      note.units += qty;
      note.value += lineValue;
      if (!note.origins.includes(origin)) note.origins.push(origin);
      if (!recorded && estimate) note.estimated = true;
      if (!lineValue) note.unknown = true;
      if (!note.observation && m.observation) note.observation = m.observation.trim();

      const supplierKey = supplierName.toUpperCase();
      let sup = suppliers.get(supplierKey);
      if (!sup) {
        sup = { key: supplierKey, name: supplierName, noteKeys: new Set(), units: 0, value: 0, estimated: false, unknown: false };
        suppliers.set(supplierKey, sup);
      }
      sup.noteKeys.add(noteKey);
      sup.units += qty;
      sup.value += lineValue;
      if (!recorded && estimate) sup.estimated = true;
      if (!lineValue) sup.unknown = true;
    }

    // Quem não vê custo não vê valor — e a ordem também não entrega o valor.
    const byWeight = (a: PurchaseSupplier, b: PurchaseSupplier) =>
      (canSeeCost ? b.value - a.value : 0) || b.units - a.units || a.name.localeCompare(b.name);
    return {
      notes: Array.from(notes.values()),   // já em ordem de data
      suppliers: Array.from(suppliers.values()).sort(byWeight),
      lines, units, value, estimatedValue, unknownValueLines, reversedLeftOut
    };
  }, [scopedMonthAll, reversedOperationKeys, itemById, canSeeCost]);

  // ── Perdas, garantias e acertos ──
  // Só o que vale (sem estorno e sem operação estornada), nas filiais e na
  // linha do relatório. Valor a CUSTO (o do cadastro hoje), só para quem vê
  // custo: o valor gravado numa perda é o preço de venda que vinha no campo.
  const adjustments: AdjustmentsAgg = useMemo(() => {
    const groups = new Map<string, AdjustmentGroup>();
    const rows: AdjustmentRow[] = [];
    let inUnits = 0, outUnits = 0, inValue = 0, outValue = 0, missingCost = 0;
    const ordered = [...scopedMonthMovements].sort((a, b) => toMillis(a.timestamp) - toMillis(b.timestamp));
    for (const m of ordered) {
      const motive = adjustmentMotiveOf(m);
      if (!motive) continue;
      const qty = Number(m.quantity) || 0;
      const unitCost = unitCostOf(m.stockItemId);
      const value = qty * unitCost;                  // com sinal: saída negativa
      if (canSeeCost && !unitCost) missingCost += 1;
      if (qty > 0) { inUnits += qty; inValue += value; } else { outUnits += -qty; outValue += -value; }
      let g = groups.get(motive);
      if (!g) { g = { motive, count: 0, inUnits: 0, outUnits: 0, value: 0, missingCost: false }; groups.set(motive, g); }
      g.count += 1;
      if (qty > 0) g.inUnits += qty; else g.outUnits += -qty;
      g.value += value;
      if (!unitCost) g.missingCost = true;
      rows.push({ m, motive, qty, value, hasCost: unitCost > 0 });
    }
    // Primeiro o que mais tirou do estoque: é onde o pneu "some".
    const list = Array.from(groups.values()).sort((a, b) =>
      (b.outUnits - b.inUnits) - (a.outUnits - a.inUnits) || b.count - a.count || a.motive.localeCompare(b.motive)
    );
    return { groups: list, rows, inUnits, outUnits, inValue, outValue, missingCost };
  }, [scopedMonthMovements, itemById, canSeeCost]);

  // ── Baixas e aprovações ──
  const approvals: ApprovalsAgg = useMemo(() => {
    const rows: ApprovalRow[] = [];
    for (const e of exitsState?.status === "ok" ? exitsState.rows : []) {
      if (!scopeCompanyIds.has(e.companyId)) continue;
      // Na linha do relatório: só os pneus dela (o pedido que mistura as
      // duas linhas aparece com a parte desta).
      const items = reportLine
        ? e.items.filter(it => inLineScope((it.stockItemId && itemById.get(it.stockItemId)) || it, reportLine))
        : e.items;
      if (items.length === 0) continue;
      const units = items.reduce((acc, it) => acc + it.quantity, 0);
      const value = items.reduce((acc, it) => acc + it.quantity * it.unitPrice, 0);
      const decided = (e.status === "APROVADO" || e.status === "RECUSADO") && e.reviewedAt > 0 && e.requestedAt > 0;
      rows.push({
        ...e,
        units,
        value,
        partial: items.length < e.items.length,
        reversed: e.status === "APROVADO" && !!e.operationId && reversedOperationKeys.has(e.operationId),
        waitMs: decided ? Math.max(0, e.reviewedAt - e.requestedAt) : null
      });
    }
    rows.sort((a, b) => a.requestedAt - b.requestedAt);

    const people = new Map<string, ApprovalPerson>();
    const personOf = (uid: string, name: string) => {
      const key = uid || name || "—";
      let p = people.get(key);
      if (!p) {
        p = { key, name: name || "—", requested: 0, approved: 0, rejected: 0, pending: 0, cancelled: 0, units: 0, decidedApproved: 0, decidedRejected: 0 };
        people.set(key, p);
      }
      return p;
    };
    const totals = { count: rows.length, approved: 0, rejected: 0, pending: 0, cancelled: 0, approvedUnits: 0, approvedValue: 0, reversed: 0, waitSum: 0, waitCount: 0 };
    for (const r of rows) {
      const p = personOf(r.requestedByUid, r.requestedByName);
      p.requested += 1;
      p.units += r.units;
      if (r.status === "APROVADO") {
        p.approved += 1; totals.approved += 1; totals.approvedUnits += r.units; totals.approvedValue += r.value;
        if (r.reversed) totals.reversed += 1;
      } else if (r.status === "RECUSADO") { p.rejected += 1; totals.rejected += 1; }
      else if (r.status === "CANCELADO") { p.cancelled += 1; totals.cancelled += 1; }
      else { p.pending += 1; totals.pending += 1; }
      if (r.reviewedByUid || r.reviewedByName) {
        if (r.status === "APROVADO") personOf(r.reviewedByUid, r.reviewedByName).decidedApproved += 1;
        if (r.status === "RECUSADO") personOf(r.reviewedByUid, r.reviewedByName).decidedRejected += 1;
      }
      if (r.waitMs !== null) { totals.waitSum += r.waitMs; totals.waitCount += 1; }
    }
    const peopleList = Array.from(people.values()).sort((a, b) =>
      (b.requested + b.decidedApproved + b.decidedRejected) - (a.requested + a.decidedApproved + a.decidedRejected) || a.name.localeCompare(b.name)
    );
    return { rows, people: peopleList, ...totals };
  }, [exitsState, scopeCompanyIds, reportLine, itemById, reversedOperationKeys]);

  // Produto de um movimento: pelo id gravado nele, senão pela loja + código
  // (transferência não grava o id do produto).
  const itemByCompanySku: Map<string, StockItem> = useMemo(() => {
    const map = new Map<string, StockItem>();
    for (const i of items) {
      const k = `${i.companyId || ""}|${(i.sku || "").toUpperCase()}`;
      if (!map.has(k)) map.set(k, i);
    }
    return map;
  }, [items]);
  const itemOfMovement = (m: MovementLog): StockItem | undefined =>
    (m.stockItemId && itemById.get(m.stockItemId)) ||
    itemByCompanySku.get(`${m.companyId || ""}|${(m.sku || "").toUpperCase()}`);

  // ── Estoque parado ──
  // Produto com saldo e SEM NENHUMA saída na janela: venda, baixa, garantia,
  // transferência para outra loja e também a baixa que chega pela
  // sincronização do ERP (nas lojas que vendem pelo ERP é assim que a venda
  // aparece). Saída estornada não conta. Produto cadastrado dentro da janela
  // fica fora: ainda não deu tempo de ficar parado.
  const idle: IdleAgg = useMemo(() => {
    const windowStart = Date.now() - idleDays * DAY_MS;
    const empty: IdleAgg = { rows: [], units: 0, valueCost: 0, valuePrice: 0, missingCost: 0, scopeUnits: 0, windowStart, newSkipped: 0 };
    if (kind !== "PARADO" || rangeState?.status !== "ok") return empty;
    const reversed = new Set<string>();
    for (const m of rangeRows) if (m.reversalOf) reversed.add(m.reversalOf);
    const lastOut = new Map<string, number>();   // produto → última saída dentro da janela
    for (const m of rangeRows) {
      if (m.reversalOf || (Number(m.quantity) || 0) >= 0) continue;
      if (reversed.has(m.operationId || `solo:${m.id}`)) continue;
      const t = toMillis(m.timestamp);
      if (t < windowStart) continue;
      const it = itemOfMovement(m);
      if (it && (lastOut.get(it.id) || 0) < t) lastOut.set(it.id, t);
    }
    const rows: IdleRow[] = [];
    let scopeUnits = 0, newSkipped = 0, units = 0, valueCost = 0, valuePrice = 0, missingCost = 0;
    for (const it of items) {
      if (!scopeCompanyIds.has(it.companyId || "")) continue;
      if (reportLine && !inLineScope(it, reportLine)) continue;
      const qty = Number(it.quantity) || 0;
      if (qty <= 0) continue;
      scopeUnits += qty;
      if (lastOut.has(it.id)) continue;
      const created = toMillis(it.createdAt);
      if (created > windowStart) { newSkipped += 1; continue; }
      const cost = canSeeCost && Number(it.costPrice) > 0 ? Number(it.costPrice) : 0;
      const price = Number(it.priceCash ?? it.price) || 0;
      rows.push({ item: it, qty, created, cost, price });
      units += qty;
      valueCost += qty * cost;
      valuePrice += qty * price;
      if (canSeeCost && !cost) missingCost += 1;
    }
    // O que mais prende dinheiro primeiro.
    rows.sort((a, b) =>
      (canSeeCost ? b.qty * b.cost - a.qty * a.cost : 0) || b.qty * b.price - a.qty * a.price || (a.item.sku || "").localeCompare(b.item.sku || "")
    );
    return { rows, units, valueCost, valuePrice, missingCost, scopeUnits, windowStart, newSkipped };
  }, [kind, rangeState, rangeRows, items, scopeCompanyIds, reportLine, idleDays, canSeeCost, itemById, itemByCompanySku]);

  // ── Fechamento do mês ──
  // Saldo no fim do mês = saldo de hoje − tudo o que mudou depois (cada
  // movimento grava a quantidade com sinal). Conferência: o primeiro
  // movimento depois do fechamento gravou o saldo que o produto ficou; menos
  // a quantidade dele, é o saldo daquele dia. Se a conta e o gravado não
  // batem, alguma mudança ficou sem movimento — a linha sai marcada.
  // Produto excluído depois do fechamento volta pela conta dos movimentos.
  const closing: ClosingAgg = useMemo(() => {
    const closingAt = closingIsPast ? monthRange(month).end.getTime() : Date.now();
    const empty: ClosingAgg = { rows: [], closingAt, open: !closingIsPast, units: 0, valueCost: 0, valuePrice: 0, missingCost: 0, divergent: 0, negative: 0, perCompany: [] };
    if (kind !== "FECHAMENTO") return empty;
    if (closingIsPast && rangeState?.status !== "ok") return empty;
    const after = closingIsPast ? rangeRows.filter(m => toMillis(m.timestamp) >= closingAt) : [];
    const perItem = new Map<string, MovementLog[]>();
    const ghosts = new Map<string, MovementLog[]>();   // empresa|código de produto que não existe mais
    for (const m of after) {
      const it = itemOfMovement(m);
      if (it) {
        const list = perItem.get(it.id) || [];
        list.push(m);
        perItem.set(it.id, list);
      } else {
        const k = `${m.companyId || ""}|${(m.sku || "").toUpperCase()}`;
        const list = ghosts.get(k) || [];
        list.push(m);
        ghosts.set(k, list);
      }
    }
    const sumOf = (list: MovementLog[]) => list.reduce((acc, m) => acc + (Number(m.quantity) || 0), 0);
    const checkOf = (list: MovementLog[], qtyThen: number): number | null => {
      if (list.length === 0 || list.some(m => m.rebuilt)) return null;   // regularizada: saldo da época não existe
      const sorted = [...list].sort((a, b) => toMillis(a.timestamp) - toMillis(b.timestamp));
      if (sorted.length > 1 && toMillis(sorted[0].timestamp) === toMillis(sorted[1].timestamp)) return null;   // mesma hora: ordem incerta
      const recorded = (Number(sorted[0].balanceAfter) || 0) - (Number(sorted[0].quantity) || 0);
      return recorded === qtyThen ? null : recorded;
    };
    const rows: ClosingRow[] = [];
    for (const it of items) {
      if (!scopeCompanyIds.has(it.companyId || "")) continue;
      if (reportLine && !inLineScope(it, reportLine)) continue;
      const list = perItem.get(it.id) || [];
      const qtyNow = Number(it.quantity) || 0;
      const qtyThen = qtyNow - sumOf(list);
      const recorded = checkOf(list, qtyThen);
      if (qtyThen === 0 && recorded === null) continue;   // não tinha nada naquele dia
      rows.push({
        key: it.id, companyId: it.companyId || "", companyName: it.companyName || "", sku: it.sku || "",
        description: `${it.brand || ""} ${it.model || ""}`.trim(), size: it.size || "",
        qtyThen, qtyNow, deleted: false, recorded,
        cost: canSeeCost && Number(it.costPrice) > 0 ? Number(it.costPrice) : 0,
        price: Number(it.priceCash ?? it.price) || 0
      });
    }
    for (const [k, list] of ghosts) {
      const m = list[0];
      if (!scopeCompanyIds.has(m.companyId || "")) continue;
      if (reportLine && !inLineScope(m, reportLine)) continue;
      const qtyThen = 0 - sumOf(list);
      if (qtyThen === 0) continue;
      rows.push({
        key: `ghost:${k}`, companyId: m.companyId || "", companyName: m.companyName || "", sku: m.sku || "",
        description: `${m.brand || ""} ${m.model || ""}`.trim(), size: m.size || "",
        qtyThen, qtyNow: 0, deleted: true, recorded: checkOf(list, qtyThen), cost: 0, price: 0
      });
    }
    rows.sort((a, b) => a.companyName.localeCompare(b.companyName) || a.sku.localeCompare(b.sku));

    let units = 0, valueCost = 0, valuePrice = 0, missingCost = 0, divergent = 0, negative = 0;
    const byCompany = new Map<string, { name: string; products: number; units: number; valueCost: number; valuePrice: number }>();
    for (const r of rows) {
      if (r.recorded !== null) divergent += 1;
      if (r.qtyThen < 0) { negative += 1; continue; }
      units += r.qtyThen;
      valueCost += r.qtyThen * r.cost;
      valuePrice += r.qtyThen * r.price;
      if (canSeeCost && !r.cost && r.qtyThen > 0) missingCost += 1;
      const c = byCompany.get(r.companyId) || { name: r.companyName, products: 0, units: 0, valueCost: 0, valuePrice: 0 };
      if (r.qtyThen > 0) c.products += 1;
      c.units += r.qtyThen;
      c.valueCost += r.qtyThen * r.cost;
      c.valuePrice += r.qtyThen * r.price;
      byCompany.set(r.companyId, c);
    }
    return {
      rows, closingAt, open: !closingIsPast, units, valueCost, valuePrice, missingCost, divergent, negative,
      perCompany: Array.from(byCompany.values()).sort((a, b) => a.name.localeCompare(b.name))
    };
  }, [kind, month, closingIsPast, rangeState, rangeRows, items, scopeCompanyIds, reportLine, canSeeCost, itemById, itemByCompanySku]);

  // ── Carga: ficha e DOT ──
  // Só PNEU de carga (câmara, protetor e roda ficam fora) com saldo. A ficha
  // vem do que o dono preencheu; o que faltar o sistema lê da descrição
  // ("DIR", "16PR", "149/146L") — utils/tireSpec.ts, a mesma leitura das telas.
  const truckSheet: TruckSheetAgg = useMemo(() => {
    const empty: TruckSheetAgg = { rows: [], dotRows: [], units: 0, withDot: 0, warnUnits: 0, oldUnits: 0, byPosition: [], passeio: false };
    if (kind !== "CARGA_FICHA") return empty;
    if (reportLine === "PASSEIO") return { ...empty, passeio: true };
    const now = new Date();
    const rows: TruckRow[] = [];
    for (const it of items) {
      if (!scopeCompanyIds.has(it.companyId || "")) continue;
      if (productLineOf(it) !== "CARGA") continue;
      const qty = Number(it.quantity) || 0;
      if (qty <= 0) continue;
      const spec = tireSpecOf(it);
      const ages = spec.dots.map(c => dotAgeMonths(c, now));
      rows.push({ item: it, qty, spec, oldestMonths: ages.length ? Math.max(...ages) : null });
    }
    const posOrder = (r: TruckRow) => {
      const i = TRUCK_POSITIONS.findIndex(p => p.id === r.spec.position);
      return i < 0 ? TRUCK_POSITIONS.length : i;
    };
    rows.sort((a, b) => posOrder(a) - posOrder(b) || (a.item.size || "").localeCompare(b.item.size || "") || (a.item.sku || "").localeCompare(b.item.sku || ""));
    const byPos = new Map<string, { label: string; products: number; units: number }>();
    let units = 0, withDot = 0, warnUnits = 0, oldUnits = 0;
    for (const r of rows) {
      units += r.qty;
      if (r.spec.dots.length) withDot += 1;
      if (r.oldestMonths !== null && r.oldestMonths >= DOT_OLD_MONTHS) oldUnits += r.qty;
      else if (r.oldestMonths !== null && r.oldestMonths >= DOT_WARN_MONTHS) warnUnits += r.qty;
      const label = TRUCK_POSITIONS.find(p => p.id === r.spec.position)?.label || "Posição não informada";
      const g = byPos.get(label) || { label, products: 0, units: 0 };
      g.products += 1;
      g.units += r.qty;
      byPos.set(label, g);
    }
    const dotRows = rows
      .filter(r => r.oldestMonths !== null && r.oldestMonths >= DOT_WARN_MONTHS)
      .sort((a, b) => (b.oldestMonths || 0) - (a.oldestMonths || 0));
    return { rows, dotRows, units, withDot, warnUnits, oldUnits, byPosition: Array.from(byPos.values()), passeio: false };
  }, [kind, items, scopeCompanyIds, reportLine]);

  // ── Por usuário / operador ──
  const perOperator = useMemo(() => {
    const byUser = new Map<string, { uid: string; name: string; entradas: number; saidas: number; entradasValor: number; saidasValor: number; movimentos: number; vendasValor: number }>();
    for (const m of scopedMonthMovements) {
      if (isReversedOp(m)) continue;   // operação estornada não conta
      const uid = m.requestedByUid || m.userId || m.userEmail || "—";
      const name = m.requestedByName || m.userEmail || "—";
      let row = byUser.get(uid);
      if (!row) { row = { uid, name, entradas: 0, saidas: 0, entradasValor: 0, saidasValor: 0, movimentos: 0, vendasValor: 0 }; byUser.set(uid, row); }
      const qty = Math.abs(Number(m.quantity) || 0);
      const valor = Number(m.totalAmount) || 0;
      row.movimentos += 1;
      if (m.type === "ENTRADA" || m.type === "TRANSFERENCIA_ENTRADA" || m.type === "IMPORTACAO") { row.entradas += qty; row.entradasValor += valor; }
      if (m.type === "SAIDA" || m.type === "TRANSFERENCIA_SAIDA") { row.saidas += qty; row.saidasValor += valor; }
      if (m.type === "SAIDA" && (m.operationReason || "").trim() === "Venda") row.vendasValor += valor;
    }
    return Array.from(byUser.values()).sort((a, b) => b.movimentos - a.movimentos);
  }, [scopedMonthMovements]);

  // ── Impressão profissional ──
  // Só o relatório vai para o papel, em A4 deitado (utils/printReport). Antes
  // a marca "printing-reports" saía do <body> 500ms depois do window.print():
  // no celular, onde o print não espera o diálogo, saía a tela inteira.
  const printAreaRef = React.useRef<HTMLDivElement>(null);
  const handlePrint = () => {
    // A data de emissão vai no papel: grava antes de copiar o relatório.
    flushSync(() => setGeneratedAt(new Date()));
    printReport(printAreaRef.current);
  };

  const kindInfo = REPORT_KINDS.find(k => k.kind === kind)!;
  const showMonth = kind !== "ESTOQUE" && kind !== "INVENTARIO_VALORIZADO" && kind !== "CRITICOS" && kind !== "PARADO" && kind !== "CARGA_FICHA";
  const companyLine = scopeCompanies.length === 0
    ? "NENHUMA FILIAL SELECIONADA"
    : scopeCompanies.length === companies.length && companies.length > 1
      ? `TODAS AS FILIAIS (${companies.length})`
      : scopeCompanies.map(c => c.name).join(" • ");

  const generatedStr = generatedAt.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

  return (
    <div className="space-y-4">
      <style>{PAGE_BREAK_STYLE}</style>

      {/* ── Controles (não imprimem) ── */}
      <div className="no-print bg-white rounded-2xl border border-slate-200/80 shadow-xs p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-black text-slate-900 uppercase tracking-wider">Central de Relatórios</h2>
            <p className="text-[11px] font-semibold text-slate-500 mt-0.5">
              Relatório profissional imprimível — separado por usuário e por tipo. Você imprime o seu; nada sai para o banco.
            </p>
          </div>
          <button
            type="button"
            onClick={handlePrint}
            disabled={scopeCompanies.length === 0 || monthLoading || exitsLoading || rangeLoading}
            title={monthLoading || exitsLoading || rangeLoading ? "Espere terminar a busca no banco" : undefined}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 text-gold-400 text-xs font-black uppercase tracking-wider hover:bg-slate-800 disabled:opacity-40 cursor-pointer shadow-md"
          >
            <Printer size={15} /> Imprimir relatório
          </button>
        </div>

        {/* Tipo */}
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-2">
          {REPORT_KINDS.filter(k => k.kind !== "APROVACOES" || canDecide).map(k => (
            <button
              key={k.kind}
              type="button"
              onClick={() => setKind(k.kind)}
              className={`text-left rounded-xl border px-3 py-2 transition-all cursor-pointer ${
                kind === k.kind ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-slate-50/60 text-slate-700 hover:bg-slate-100"
              }`}
            >
              <div className="text-[11px] font-black uppercase tracking-wider">{k.label}</div>
              <div className={`text-[9px] font-semibold mt-0.5 ${kind === k.kind ? "text-slate-300" : "text-slate-400"}`}>{k.description}</div>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-end gap-3">
          {/* Filial(is) — escopo por usuário */}
          <div className="flex-1 min-w-[240px]">
            <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1.5 flex items-center gap-1">
              <Store size={11} /> Filial(is) {!isAdmin && !user.companyId ? "" : isAdmin ? "(você escolhe)" : "(sua loja)"}
            </label>
            {kind === "VENDAS_MENSAL" && (
              <p className="text-[9px] font-semibold text-slate-400 mb-1">Vendas/Faturamento usa <b>só Itabuna Pneus</b>, ignore a seleção de filial.</p>
            )}
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto p-1.5 border border-slate-200 rounded-xl bg-slate-50/50">
              {companies.map(c => {
                const own = !isAdmin && user.companyId === c.id;
                const active = companyIds.includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => toggleCompany(c.id)}
                    disabled={!isAdmin}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition-all ${
                      active ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-600 border-slate-200 hover:bg-slate-100"
                    } ${!isAdmin ? "cursor-default opacity-90" : "cursor-pointer"}`}
                    title={own ? "Sua loja" : isAdmin ? c.name : "Você só imprime o estoque da sua loja"}
                  >
                    {active ? "✓ " : ""}{c.name}{own ? " (sua loja)" : ""}
                  </button>
                );
              })}
            </div>
          </div>

          {showMonth && (
            <div className="w-full sm:w-56">
              <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1.5 flex items-center gap-1">
                <CalendarDays size={11} /> Mês
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => shiftMonth(-1)}
                  title="Mês anterior"
                  aria-label="Mês anterior"
                  className="shrink-0 p-2 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  <ChevronLeft size={14} />
                </button>
                <input
                  type="month"
                  value={month}
                  onChange={e => setMonth(e.target.value || currentYearMonth())}
                  className="flex-1 min-w-0 px-3 py-2 text-xs text-slate-800 bg-white border border-slate-200 rounded-xl outline-none focus:ring-4 focus:ring-gold-500/10 focus:border-gold-500 font-bold"
                />
                <button
                  type="button"
                  onClick={() => shiftMonth(1)}
                  title="Mês seguinte"
                  aria-label="Mês seguinte"
                  className="shrink-0 p-2 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  <ChevronRight size={14} />
                </button>
              </div>
              {month !== currentYearMonth() && (
                <button
                  type="button"
                  onClick={() => setMonth(currentYearMonth())}
                  className="mt-1 text-[10px] font-black uppercase tracking-wider text-gold-700 hover:text-gold-800 cursor-pointer"
                >
                  Ir para este mês ({monthLabel(currentYearMonth())})
                </button>
              )}
            </div>
          )}

          {kind === "PARADO" && (
            <div className="w-full sm:w-auto">
              <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1.5 flex items-center gap-1">
                <CalendarDays size={11} /> Sem saída há
              </label>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Dias sem saída">
                {IDLE_OPTIONS.map(d => (
                  <button
                    key={d}
                    type="button"
                    data-idle={d}
                    aria-pressed={idleDays === d}
                    onClick={() => setIdleDays(d)}
                    className={`px-3 py-2 rounded-xl border text-[10px] font-black uppercase tracking-wider transition-all cursor-pointer ${
                      idleDays === d ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                    }`}
                  >
                    {d} dias
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Linha: carga não se mistura com passeio no papel */}
          <div className="w-full md:w-auto">
            <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1.5 flex items-center gap-1">
              <Layers size={11} /> Linha
            </label>
            {lineScope ? (
              <div
                data-line-locked
                title="A sua linha de atuação — definida em Operadores e Senhas"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-900 bg-slate-900 text-white text-[10px] font-black uppercase tracking-wider"
              >
                {reportLineLabel} <span className="font-semibold normal-case tracking-normal text-slate-300">(sua linha)</span>
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Linha do relatório">
                {LINE_SCOPES.map(s => {
                  const active = chosenLine === s.value;
                  return (
                    <button
                      key={s.value || "todas"}
                      type="button"
                      data-line={s.value || "todas"}
                      aria-pressed={active}
                      title={s.hint}
                      onClick={() => chooseLine(s.value)}
                      className={`px-3 py-2 rounded-xl border text-[10px] font-black uppercase tracking-wider transition-all cursor-pointer ${
                        active ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      {s.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Situação da busca de vários meses (Estoque parado e Fechamento) */}
        {rangeSpec && (
          <div
            data-month-status={rangeLoading ? "loading" : rangeFailed ? "error" : "ok"}
            className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-[10px] font-bold ${
              rangeFailed ? "border-amber-300 bg-amber-50 text-amber-800" : "border-slate-200 bg-slate-50 text-slate-600"
            }`}
          >
            {rangeLoading ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                Buscando os movimentos de {monthLabel(rangeSpec.from)} até hoje no banco…
                {rangeState && rangeState.total > 1 && ` (${rangeState.done} de ${rangeState.total} meses)`}
              </>
            ) : rangeFailed ? (
              <span>Não consegui buscar os movimentos ({rangeState?.error}). Este relatório precisa do histórico: tente "Atualizar".</span>
            ) : (
              <span>
                {rangeRows.length.toLocaleString("pt-BR")} movimento(s) de {monthLabel(rangeSpec.from)} até hoje
                {rangeState?.capped ? ` — algum mês passou de ${MONTH_FETCH_LIMIT.toLocaleString("pt-BR")} movimentos e veio cortado: confira antes de usar` : ""}.
              </span>
            )}
            {!rangeLoading && (
              <button
                type="button"
                onClick={() => setRefreshTick(t => t + 1)}
                className="ml-auto inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-black uppercase tracking-wider text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <RefreshCw size={11} /> Atualizar
              </button>
            )}
          </div>
        )}

        {/* Situação da busca do mês (só na tela) */}
        {needsMonth && (
          <div
            data-month-status={monthLoading || exitsLoading ? "loading" : monthFailed || exitsFailed ? "error" : "ok"}
            className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-[10px] font-bold ${
              monthFailed || exitsFailed
                ? "border-amber-300 bg-amber-50 text-amber-800"
                : "border-slate-200 bg-slate-50 text-slate-600"
            }`}
          >
            {monthLoading || exitsLoading ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                Buscando {kind === "APROVACOES" ? "os pedidos de baixa e os movimentos" : "todos os movimentos"} de {monthLabel(month)} no banco…
              </>
            ) : kind === "APROVACOES" ? (
              <span>
                {exitsFailed
                  ? `Não consegui buscar os pedidos de baixa (${exitsState?.error}).`
                  : `${approvals.count.toLocaleString("pt-BR")} pedido(s) de baixa abertos em ${monthLabel(month)}${reportLine ? ` na linha "${reportLineLabel}"` : ""}` +
                    `${exitsState?.capped ? ` — passou de ${EXITS_FETCH_LIMIT.toLocaleString("pt-BR")}, a lista cobre só os mais recentes` : ""}.`}
                {monthFailed && ` Não consegui conferir os estornos (${monthState?.error}): uma baixa estornada pode não estar marcada.`}
              </span>
            ) : monthFailed ? (
              <span>
                Não consegui buscar o mês inteiro ({monthState?.error}). O relatório abaixo usa só os movimentos já carregados na tela
                {movementsTruncated ? " e pode estar incompleto" : ""}.
              </span>
            ) : (
              <span>
                Mês inteiro carregado do banco: {monthMovements.length.toLocaleString("pt-BR")} movimento(s) em {monthLabel(month)}
                {reportLine ? ` na linha "${reportLineLabel}"` : ""}
                {monthState?.capped ? ` — passou de ${MONTH_FETCH_LIMIT.toLocaleString("pt-BR")}, os totais cobrem só os mais recentes` : ""}.
              </span>
            )}
            {!monthLoading && !exitsLoading && (
              <button
                type="button"
                onClick={() => setRefreshTick(t => t + 1)}
                className="ml-auto inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-black uppercase tracking-wider text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <RefreshCw size={11} /> Atualizar
              </button>
            )}
          </div>
        )}
      </div>

      {/* ── PREMISSAS DE CÁLCULO (relatório mensal) ── */}
      {kind === "VENDAS_MENSAL" && (
        <div className="no-print bg-amber-50/70 border border-amber-200 rounded-2xl p-4 space-y-3">
          <button
            type="button"
            onClick={() => setShowAssumptions(v => !v)}
            className="w-full flex items-center justify-between gap-2 cursor-pointer"
          >
            <div className="text-left">
              <h3 className="text-xs font-black text-amber-900 uppercase tracking-wider">Premissas de cálculo <span className="font-bold normal-case tracking-normal text-amber-700/80">· só Itabuna Pneus</span></h3>
              <p className="text-[10px] font-semibold text-amber-800/70 mt-0.5">
                Este cálculo (imposto + taxa por forma de pagamento) aplica-se <b>apenas à filial Itabuna Pneus</b>; as outras empresas não usam. Valem para qualquer mês. Alterar um valor recalcula o relatório. Venda com mais de uma forma de pagamento usa a média das taxas ponderada pelo valor de cada forma.
              </p>
              {!hasItabunaPneus && (
                <p className="text-[10px] font-bold text-amber-900 bg-amber-100 border border-amber-300 rounded px-2 py-1">
                  Nenhuma filial chamada "Itabuna Pneus" está cadastrada/visível — não há venda desta empresa para calcular. As premissas ficam prontas, mas sem dado não há resultado (não inventamos).
                </p>
              )}
            </div>
            {showAssumptions ? <ChevronUp size={16} className="text-amber-700" /> : <ChevronDown size={16} className="text-amber-700" />}
          </button>

          {showAssumptions && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-2">
                {ASSUMPTION_LABELS.map(({ key, label }) => (
                  <div key={key}>
                    <label className="block text-[9px] font-black text-amber-800 uppercase tracking-wider mb-1">{label}</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={assumptions[key]}
                      onChange={e => updateAssumption(key, e.target.value)}
                      className="w-full px-2 py-1.5 text-xs text-slate-800 bg-white border border-amber-200 rounded-lg outline-none focus:ring-1 focus:ring-amber-500 font-mono text-right font-bold"
                    />
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="text-[9px] font-semibold text-amber-800/60">
                  Padrões versionados no código. Qualquer usuário puxando um relatório da Itabuna Pneus usa os mesmos padrões. Suas edições valem só neste relatório aberto; recarregar, outro usuário ou <b>redeploy</b> volta aos padrões. "Restaurar padrão" volta na hora.
                </p>
                <button
                  type="button"
                  onClick={restoreDefaults}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 bg-white text-amber-800 text-[10px] font-black uppercase tracking-wider hover:bg-amber-100 cursor-pointer"
                >
                  <RotateCcw size={12} /> Restaurar padrão
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* ════════════ RELATÓRIO IMPRIMÍVEL ════════════
          Na tela, tabela larga (uma coluna por filial) rola de lado DENTRO do
          relatório, sem empurrar a página no celular. Na impressão volta a
          `overflow: visible`, para nada ser cortado entre as páginas. */}
      <div ref={printAreaRef} className="print-area overflow-x-auto print:overflow-visible bg-white border border-slate-200 rounded-2xl shadow-xs p-5 font-sans text-slate-900" data-report={kind}>
        {/* Cabeçalho profissional */}
        <div className="border-b-2 border-slate-900 pb-3 mb-3">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-lg font-black tracking-wide uppercase">{kindInfo.label}</div>
              <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider mt-0.5">
                {kindInfo.description}
              </div>
            </div>
            <div className="text-right text-[9px] font-semibold text-slate-500 uppercase tracking-wider">
              <div>Emitido em {generatedStr}</div>
              <div className="flex items-center justify-end gap-1 mt-0.5"><User size={9} /> {user.displayName || user.email}</div>
            </div>
          </div>
          <div className="mt-2 text-[10px] font-bold uppercase tracking-wide text-slate-700">
            <span className="inline-flex items-center gap-1"><Store size={10} /> {kind === "VENDAS_MENSAL" ? "ITABUNA PNEUS" : companyLine}</span>
            {showMonth && <span className="ml-3 inline-flex items-center gap-1"><CalendarDays size={10} /> Mês: {monthLabel(month)}</span>}
            {reportLine && <span data-report-line className="ml-3 inline-flex items-center gap-1"><Layers size={10} /> Linha: {reportLineLabel}</span>}
          </div>
        </div>

        {scopeCompanies.length === 0 ? (
          <p className="text-center text-slate-400 text-sm font-bold py-8">Selecione ao menos uma filial.</p>
        ) : monthLoading || exitsLoading || rangeLoading ? (
          <p className="flex items-center justify-center gap-2 text-slate-400 text-sm font-bold py-8">
            <Loader2 size={16} className="animate-spin" /> {rangeLoading ? "Buscando o histórico…" : "Buscando o mês inteiro…"}
          </p>
        ) : rangeFailed ? (
          <p className="text-center text-amber-700 text-sm font-bold py-8">
            Sem o histórico de movimentos este relatório não sai certo ({rangeState?.error}). Use "Atualizar" para tentar de novo.
          </p>
        ) : kind === "CARGA_FICHA" ? (
          <TruckSheetSection data={truckSheet} />
        ) : kind === "PARADO" ? (
          <IdleSection data={idle} days={idleDays} canSeeCost={canSeeCost} capped={!!rangeState?.capped} />
        ) : kind === "FECHAMENTO" ? (
          <ClosingSection data={closing} canSeeCost={canSeeCost} capped={!!rangeState?.capped} />
        ) : kind === "ESTOQUE" ? (
          <StockSection rows={stockRows} scopeCompanies={scopeCompanies} totals={stockTotals} canSeeCost={canSeeCost} title="" />
        ) : kind === "CRITICOS" ? (
          <CriticalSection rows={criticalRows} scopeCompanies={scopeCompanies} />
        ) : kind === "INVENTARIO_VALORIZADO" ? (
          <ValuedInventorySection rows={stockRows} totals={stockTotals} canSeeCost={canSeeCost} />
        ) : kind === "MOVIMENTACOES" ? (
          <MovementsSection
            movements={scopedMonthAll}
            reversedKeys={reversedOperationKeys}
            canSeeCost={canSeeCost}
            truncated={monthTruncated}
            reversalCheckFailed={!!monthState?.reversalCheckFailed}
          />
        ) : kind === "COMPRAS" ? (
          <PurchasesSection
            data={purchases}
            canSeeCost={canSeeCost}
            month={month}
            truncated={monthTruncated}
            reversalCheckFailed={!!monthState?.reversalCheckFailed}
          />
        ) : kind === "OCORRENCIAS" ? (
          <AdjustmentsSection
            data={adjustments}
            canSeeCost={canSeeCost}
            month={month}
            truncated={monthTruncated}
            reversalCheckFailed={!!monthState?.reversalCheckFailed}
          />
        ) : kind === "APROVACOES" ? (
          exitsFailed ? (
            <p className="text-center text-amber-700 text-sm font-bold py-8">
              Não consegui buscar os pedidos de baixa ({exitsState?.error}). Use "Atualizar" para tentar de novo.
            </p>
          ) : (
            <ApprovalsSection data={approvals} month={month} />
          )
        ) : kind === "VENDAS_MENSAL" ? (
          <MonthlySalesSection
            sales={sales}
            assumptions={assumptions}
            month={month}
            truncated={monthTruncated}
            canSeeCost={canSeeCost}
            lineLabel={reportLineLabel}
          />
        ) : (
          <PerOperatorSection rows={perOperator} month={month} truncated={monthTruncated} canSeeCost={canSeeCost} />
        )}

        {/* Rodapé */}
        <div className="mt-4 pt-2 border-t border-slate-300 flex items-center justify-between text-[8px] font-semibold text-slate-400 uppercase tracking-wider">
          <span>Relatório emitido em {generatedStr} por {user.displayName || user.email}</span>
          <span>{kindInfo.label} · {kind === "VENDAS_MENSAL" ? "ITABUNA PNEUS" : companyLine}{reportLine ? ` · ${reportLineLabel}` : ""}</span>
        </div>
      </div>

      {/* "Carregar mais" (janela de movimentos) — só quando a busca do mês
          falhou e o relatório caiu para a lista ao vivo. Não imprime. */}
      {monthFailed && movementsTruncated && onLoadMoreMovements && (
        <div className="no-print text-center">
          <button
            type="button"
            onClick={onLoadMoreMovements}
            disabled={loadingMore}
            className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-slate-600 text-[10px] font-black uppercase tracking-wider hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            {loadingMore ? "Carregando…" : "Carregar mais movimentos (totais ainda incompletos)"}
          </button>
        </div>
      )}
    </div>
  );
}

// ───────────────────────────── Seções imprimíveis ─────────────────────────────

function StockSection({ rows, scopeCompanies, totals, canSeeCost, title }: {
  rows: ConsolidatedRow[]; scopeCompanies: Company[];
  totals: { units: number; valueCash: number; valueInstallment: number; valueCost: number; costKnown: number };
  canSeeCost: boolean; title?: string;
}) {
  return (
    <>
      {title && <h3 className="text-xs font-black uppercase tracking-wider mb-2">{title}</h3>}
      <table className="w-full border-collapse text-[9px]">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Código</th>
            <th className="py-1 px-2">Medida</th>
            <th className="py-1 px-2">Descrição</th>
            {scopeCompanies.map(c => <th key={c.id} className="py-1 px-1 text-center align-bottom"><span className="inline-block max-w-[76px] leading-tight">{c.name}</span></th>)}
            <th className="py-1 px-1 text-center">Total</th>
            <th className="py-1 px-1 text-right">Preço à vista</th>
            {canSeeCost && <th className="py-1 px-1 text-right">Custo</th>}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nenhum produto.</td></tr>
          ) : rows.map((r, i) => (
            <tr key={r.sku} className={i % 2 ? "bg-slate-50" : ""}>
              <td className="py-1 px-2 font-mono font-bold">{r.sku}</td>
              <td className="py-1 px-2 font-mono">{r.size}</td>
              <td className="py-1 px-2">{`${r.brand} ${r.model}`.trim()}</td>
              {scopeCompanies.map(c => <td key={c.id} className="py-1 px-1 text-center">{r.perCompany[c.id] || 0}</td>)}
              <td className="py-1 px-1 text-center font-black">{r.total}</td>
              <td className="py-1 px-1 text-right font-mono">{fmtMoney(r.priceCash)}</td>
              {canSeeCost && <td className="py-1 px-1 text-right font-mono">{r.costPrice > 0 ? fmtMoney(r.costPrice) : "—"}</td>}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-slate-100 font-black border-t-2 border-slate-900">
            <td colSpan={3 + scopeCompanies.length} className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">
              {rows.length} produto(s) · {totals.units} un
            </td>
            <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(totals.valueCash)}</td>
            {canSeeCost && <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(totals.valueCost)}</td>}
          </tr>
        </tfoot>
      </table>
    </>
  );
}

function CriticalSection({ rows, scopeCompanies }: { rows: ConsolidatedRow[]; scopeCompanies: Company[] }) {
  return (
    <>
      <p className="text-[9px] font-semibold text-slate-500 mb-2">Produtos zerados ou abaixo do estoque mínimo nas filiais selecionadas.</p>
      <table className="w-full border-collapse text-[9px]">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Código</th>
            <th className="py-1 px-2">Medida</th>
            <th className="py-1 px-2">Descrição</th>
            {scopeCompanies.map(c => <th key={c.id} className="py-1 px-1 text-center align-bottom"><span className="inline-block max-w-[76px] leading-tight">{c.name}</span></th>)}
            <th className="py-1 px-1 text-center">Saldo</th>
            <th className="py-1 px-1 text-center">Mín.</th>
            <th className="py-1 px-2">Situação</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nada crítico. 👍</td></tr>
          ) : rows.map((r, i) => (
            <tr key={r.sku} className={i % 2 ? "bg-slate-50" : ""}>
              <td className="py-1 px-2 font-mono font-bold">{r.sku}</td>
              <td className="py-1 px-2 font-mono">{r.size}</td>
              <td className="py-1 px-2">{`${r.brand} ${r.model}`.trim()}</td>
              {scopeCompanies.map(c => <td key={c.id} className="py-1 px-1 text-center">{r.perCompany[c.id] || 0}</td>)}
              <td className="py-1 px-1 text-center font-black">{r.total}</td>
              <td className="py-1 px-1 text-center">{r.lowStockDoc?.minStock ?? "—"}</td>
              <td className="py-1 px-2 font-bold">{r.total === 0 ? "ZERADO" : "ABAIXO DO MÍNIMO"}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr className="bg-slate-100 font-black border-t-2 border-slate-900"><td colSpan={99} className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">{rows.length} produto(s) crítico(s)</td></tr></tfoot>
      </table>
    </>
  );
}

function ValuedInventorySection({ rows, totals, canSeeCost }: {
  rows: ConsolidatedRow[];
  totals: { units: number; valueCash: number; valueInstallment: number; valueCost: number; costKnown: number };
  canSeeCost: boolean;
}) {
  return (
    <>
      <table className="w-full border-collapse text-[9px]">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Código</th>
            <th className="py-1 px-2">Medida</th>
            <th className="py-1 px-2">Descrição</th>
            <th className="py-1 px-1 text-center">Saldo</th>
            <th className="py-1 px-1 text-right">Preço à vista</th>
            <th className="py-1 px-1 text-right">Valor (à vista)</th>
            <th className="py-1 px-1 text-right">Valor (a prazo)</th>
            {canSeeCost && <th className="py-1 px-1 text-right">Custo</th>}
            {canSeeCost && <th className="py-1 px-1 text-right">Valor (custo)</th>}
            {canSeeCost && <th className="py-1 px-1 text-right">Margem</th>}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nenhum produto.</td></tr>
          ) : rows.map((r, i) => {
            const valCash = r.total * r.priceCash;
            const valInst = r.total * r.priceInstallment;
            const valCost = r.total * r.costPrice;
            const margin = r.costPrice > 0 && r.priceCash > 0 ? ((r.priceCash - r.costPrice) / r.priceCash) * 100 : null;
            return (
              <tr key={r.sku} className={i % 2 ? "bg-slate-50" : ""}>
                <td className="py-1 px-2 font-mono font-bold">{r.sku}</td>
                <td className="py-1 px-2 font-mono">{r.size}</td>
                <td className="py-1 px-2">{`${r.brand} ${r.model}`.trim()}</td>
                <td className="py-1 px-1 text-center font-black">{r.total}</td>
                <td className="py-1 px-1 text-right font-mono">{fmtMoney(r.priceCash)}</td>
                <td className="py-1 px-1 text-right font-mono">{fmtMoney(valCash)}</td>
                <td className="py-1 px-1 text-right font-mono">{fmtMoney(valInst)}</td>
                {canSeeCost && <td className="py-1 px-1 text-right font-mono">{r.costPrice > 0 ? fmtMoney(r.costPrice) : "—"}</td>}
                {canSeeCost && <td className="py-1 px-1 text-right font-mono">{r.costPrice > 0 ? fmtMoney(valCost) : "—"}</td>}
                {canSeeCost && <td className="py-1 px-1 text-right font-mono">{margin === null ? "—" : `${margin.toFixed(1).replace(".", ",")}%`}</td>}
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="bg-slate-100 font-black border-t-2 border-slate-900">
            <td colSpan={3} className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">{rows.length} produto(s) · {totals.units} un</td>
            <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(totals.valueCash)}</td>
            <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(totals.valueInstallment)}</td>
            {canSeeCost && <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(totals.valueCost)}</td>}
            {canSeeCost && <td colSpan={2} className="py-1.5 px-1 text-right font-mono text-[8px]">custo informado em {totals.costKnown} un</td>}
          </tr>
        </tfoot>
      </table>
      {canSeeCost && (
        <p className="mt-2 text-[8px] font-semibold text-slate-400">
          Valor (custo) só soma pneus com custo informado; "0 = não informado" nunca conta como custo zero. Custo é informação privada — só admin/dono veem.
        </p>
      )}
    </>
  );
}

const MOVEMENT_LABEL: Record<string, string> = {
  ENTRADA: "Entrada", SAIDA: "Saída", IMPORTACAO: "Importação", AJUSTE: "Ajuste",
  TRANSFERENCIA_SAIDA: "Transferência (saída)", TRANSFERENCIA_ENTRADA: "Transferência (entrada)"
};

// O valor de uma entrada (e de um estorno, que repete o valor da operação
// original) é o CUSTO pago — informação privada, só para quem vê custo.
const valueIsCost = (m: MovementLog) => !!m.reversalOf || m.type === "ENTRADA" || m.type === "IMPORTACAO";

function MovementsSection({ movements, reversedKeys, canSeeCost, truncated, reversalCheckFailed }: {
  movements: MovementLog[];
  reversedKeys: Set<string>;
  canSeeCost: boolean;
  truncated?: boolean;
  reversalCheckFailed?: boolean;
}) {
  const sorted = [...movements].sort((a, b) => toMillis(b.timestamp) - toMillis(a.timestamp));
  // Estorno: o relatório mostra as DUAS pontas (a operação estornada e a linha
  // do estorno), marcadas e FORA da soma. Antes ele escondia o estorno e
  // somava a operação estornada como se tivesse valido.
  const isOut = (m: MovementLog) => !!m.reversalOf || reversedKeys.has(m.operationId || `solo:${m.id}`);
  let entradas = 0, saidas = 0, valid = 0, outCount = 0;
  for (const m of sorted) {
    if (isOut(m)) { outCount += 1; continue; }
    valid += 1;
    const q = Math.abs(Number(m.quantity) || 0);
    if (m.type === "ENTRADA" || m.type === "TRANSFERENCIA_ENTRADA" || m.type === "IMPORTACAO") entradas += q;
    if (m.type === "SAIDA" || m.type === "TRANSFERENCIA_SAIDA") saidas += q;
  }
  return (
    <>
      {truncated && <TruncatedNote />}
      {reversalCheckFailed && <ReversalCheckNote />}
      <table className="w-full border-collapse text-[9px]">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Data</th>
            <th className="py-1 px-2">Operação</th>
            <th className="py-1 px-2">Código</th>
            <th className="py-1 px-2">Pneu</th>
            <th className="py-1 px-1 text-center">Qtd</th>
            <th className="py-1 px-1 text-right">Valor</th>
            <th className="py-1 px-2">Filial</th>
            <th className="py-1 px-2">Operador</th>
            <th className="py-1 px-2">Motivo</th>
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nenhuma movimentação no mês.</td></tr>
          ) : sorted.map((m, i) => {
            const out = isOut(m);
            const isReversal = !!m.reversalOf;
            const amount = Number(m.totalAmount) || 0;
            const hideValue = !canSeeCost && valueIsCost(m);
            const who = m.requestedByName || m.userEmail;
            const approver = m.approvedByName && m.approvedByName !== m.requestedByName ? m.approvedByName : "";
            return (
              <tr key={m.id} data-mov={isReversal ? "estorno" : out ? "estornada" : "valida"} className={`${i % 2 ? "bg-slate-50" : ""} ${out ? "text-slate-400 italic" : ""}`}>
                <td className="py-1 px-2 whitespace-nowrap">{new Date(toMillis(m.timestamp)).toLocaleDateString("pt-BR")}</td>
                <td className="py-1 px-2 font-bold">
                  {isReversal ? "Estorno" : `${MOVEMENT_LABEL[m.type] || m.type}${m.operationReason ? ` · ${m.operationReason}` : ""}`}
                  {out && (
                    <span className="ml-1 inline-block rounded border border-slate-400 px-1 text-[7px] font-black not-italic uppercase tracking-wider text-slate-500">
                      {isReversal ? "estorno · fora da soma" : "estornada · fora da soma"}
                    </span>
                  )}
                </td>
                <td className="py-1 px-2 font-mono">{m.sku}</td>
                <td className="py-1 px-2">{`${m.brand} ${m.model} ${m.size}`.trim()}</td>
                <td className={`py-1 px-1 text-center font-black ${out ? "line-through" : ""}`}>{m.quantity > 0 ? `+${m.quantity}` : m.quantity}</td>
                <td className="py-1 px-1 text-right font-mono">{hideValue || amount <= 0 ? "—" : fmtMoney(amount)}</td>
                <td className="py-1 px-2">{m.companyName || ""}</td>
                <td className="py-1 px-2">
                  {who}
                  {approver && <span className="text-slate-400"> · aprov. {approver}</span>}
                </td>
                <td className="py-1 px-2 max-w-[160px] truncate" title={m.reason}>{m.operationReason || m.reason}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="bg-slate-100 font-black border-t-2 border-slate-900">
            <td colSpan={4} className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">
              {valid} mov. · +{entradas}/−{saidas} un
              {outCount > 0 && <span className="font-semibold normal-case tracking-normal text-slate-500"> · {outCount} linha(s) de estorno fora da soma</span>}
            </td>
            <td colSpan={99} />
          </tr>
        </tfoot>
      </table>
    </>
  );
}

// Uma venda (operação) no relatório de Vendas.
interface SaleRow {
  key: string; millis: number; company: string; operatorUid: string; operator: string;
  amount: number; units: number; payments?: any;
  // Venda com pneus das duas linhas, vista só numa: a forma de pagamento foi
  // dividida na proporção do valor.
  partial: boolean;
  // Custo dos pneus pelo cadastro atual (só para quem vê custo); completo =
  // todo pneu da venda tem custo informado.
  cost: number; costComplete: boolean;
}

interface SalesAgg {
  list: SaleRow[];
  totalSales: number; totalUnits: number; totalTax: number; totalFees: number; netWithInfo: number;
  salesWithPaymentInfo: number; salesWithoutPaymentInfo: number; operationsNotCovering: number;
  paymentMix: [string, number][]; taxOnAll: number; saleCount: number;
  // Lucro: só das vendas com custo completo.
  costTotal: number; salesWithCost: number; netWithCost: number; salesWithoutCost: number; profit: number;
  partialCount: number;
}

function MonthlySalesSection({ sales, assumptions, month, truncated, canSeeCost, lineLabel }: {
  sales: SalesAgg; assumptions: CalculationAssumptions; month: string; truncated?: boolean;
  canSeeCost: boolean; lineLabel?: string;
}) {
  const pct = (v: number) => `${v.toFixed(2).replace(".", ",")}%`;
  const margin = sales.salesWithCost > 0 ? (sales.profit / sales.salesWithCost) * 100 : 0;
  const salesOutOfProfit = sales.totalSales - sales.salesWithCost;
  // Lucro de UMA venda: o mesmo líquido do relatório (a taxa só quando a
  // forma de pagamento foi informada) menos o custo dos pneus.
  const profitOf = (s: SaleRow, calc: ReturnType<typeof calcSale>) => s.amount - calc.taxAmount - (calc.feeAmount || 0) - s.cost;
  return (
    <>
      {truncated && <TruncatedNote />}

      {/* Resumo */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
        <SummaryCard label="Vendas no mês" value={String(sales.saleCount)} sub={`${sales.totalUnits} pneu(s)`} />
        <SummaryCard label="Total vendido" value={fmtMoney(sales.totalSales)} />
        <SummaryCard label={`Imposto s/ venda (${pct(assumptions.impostoSobreVenda)})`} value={`− ${fmtMoney(sales.totalTax)}`} />
        <SummaryCard label="Taxas por forma de pagamento" value={`− ${fmtMoney(sales.totalFees)}`} sub={`sobre ${fmtMoney(sales.salesWithPaymentInfo)} com forma informada`} />
      </div>

      <div className="rounded-xl border-2 border-emerald-600 bg-emerald-50 p-3 mb-3">
        <div className="text-[9px] font-black uppercase tracking-wider text-emerald-800">Líquido (venda − imposto − taxa)</div>
        <div className="text-lg font-black font-mono text-emerald-900 mt-0.5">{fmtMoney(sales.totalSales - sales.totalTax - sales.totalFees)}</div>
        <div className="text-[9px] font-semibold text-emerald-700/80 mt-1">
          Imposto sobre todas as vendas ({fmtMoney(sales.totalSales)} − {fmtMoney(sales.totalTax)}); taxa por forma só sobre vendas com forma informada.
          {sales.salesWithoutPaymentInfo > 0 && ` ${fmtMoney(sales.salesWithoutPaymentInfo)} em vendas SEM forma de pagamento informada — taxa não calculada (não inventamos Pix).`}
        </div>
      </div>

      {/* Lucro — custo é privado: só admin e dono */}
      {canSeeCost && (
        <div data-profit className="rounded-xl border-2 border-sky-700 bg-sky-50 p-3 mb-3">
          <div className="text-[9px] font-black uppercase tracking-wider text-sky-900">Lucro estimado (líquido − custo dos pneus)</div>
          <div className="text-lg font-black font-mono text-sky-950 mt-0.5">
            {sales.salesWithCost > 0 ? fmtMoney(sales.profit) : "—"}
            {sales.salesWithCost > 0 && <span className="ml-2 text-[11px] text-sky-800">margem {pct(margin)}</span>}
          </div>
          <div className="text-[9px] font-semibold text-sky-800/80 mt-1">
            Custo dos pneus vendidos: {fmtMoney(sales.costTotal)}, sobre {fmtMoney(sales.salesWithCost)} em vendas. O custo é o do cadastro HOJE (a venda não guarda o custo do dia em que saiu).
            {sales.salesWithoutCost > 0 && ` ${sales.salesWithoutCost} venda(s) (${fmtMoney(salesOutOfProfit)}) com pneu sem custo no cadastro ficaram FORA do lucro — não contamos custo zero.`}
          </div>
        </div>
      )}

      {/* Premissas usadas (impressas junto) */}
      <details className="mb-3 text-[9px]">
        <summary className="cursor-pointer font-black uppercase tracking-wider text-slate-600">Premissas de cálculo usadas (%)</summary>
        <div className="grid grid-cols-3 md:grid-cols-4 gap-1 mt-2">
          {ASSUMPTION_LABELS.map(({ key, label }) => (
            <div key={key} className="flex justify-between border border-slate-200 rounded px-2 py-1 font-semibold">
              <span className="text-slate-500">{label.replace(" (%)", "")}</span>
              <span className="font-mono">{pct(Number(assumptions[key]) || 0)}</span>
            </div>
          ))}
        </div>
        <p className="mt-1 text-slate-400 font-semibold">Valem para qualquer mês. Venda com mais de uma forma usa a média das taxas ponderada pelo valor de cada forma.</p>
      </details>

      {/* Composição das formas de pagamento */}
      {sales.paymentMix.length > 0 && (
        <table className="w-full border-collapse text-[9px] mb-3">
          <thead>
            <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
              <th className="py-1 px-2">Forma de pagamento</th>
              <th className="py-1 px-1 text-right">Valor pago</th>
              <th className="py-1 px-1 text-right">% do total com forma</th>
            </tr>
          </thead>
          <tbody>
            {sales.paymentMix.map(([label, val], i) => (
              <tr key={label} className={i % 2 ? "bg-slate-50" : ""}>
                <td className="py-1 px-2">{label}</td>
                <td className="py-1 px-1 text-right font-mono">{fmtMoney(val)}</td>
                <td className="py-1 px-1 text-right font-mono">{sales.salesWithPaymentInfo > 0 ? pct((val / sales.salesWithPaymentInfo) * 100) : "—"}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr className="bg-slate-100 font-black border-t-2 border-slate-900"><td className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">Total com forma informada</td><td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(sales.salesWithPaymentInfo)}</td><td /></tr></tfoot>
        </table>
      )}

      {/* Vendas do mês */}
      <table className="w-full border-collapse text-[9px]">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Data</th>
            <th className="py-1 px-2">Filial</th>
            <th className="py-1 px-2">Operador</th>
            <th className="py-1 px-1 text-center">Pneus</th>
            <th className="py-1 px-1 text-right">Venda</th>
            <th className="py-1 px-2">Formas de pagamento</th>
            <th className="py-1 px-1 text-right">Imposto</th>
            <th className="py-1 px-1 text-right">Taxa</th>
            <th className="py-1 px-1 text-right">Líquido</th>
            {canSeeCost && <th className="py-1 px-1 text-right">Custo</th>}
            {canSeeCost && <th className="py-1 px-1 text-right">Lucro</th>}
          </tr>
        </thead>
        <tbody>
          {sales.list.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nenhuma venda no mês {monthLabel(month)}.</td></tr>
          ) : sales.list.map((s, i) => {
            const pays = sanitizePayments(s.payments);
            const calc = calcSale(s.amount, pays, assumptions);
            return (
              <tr key={s.key} data-sale={s.key} className={i % 2 ? "bg-slate-50" : ""}>
                <td className="py-1 px-2 whitespace-nowrap">{new Date(s.millis).toLocaleDateString("pt-BR")}</td>
                <td className="py-1 px-2">{s.company}</td>
                <td className="py-1 px-2">{s.operator}</td>
                <td className="py-1 px-1 text-center">{s.units}</td>
                <td className="py-1 px-1 text-right font-mono">{fmtMoney(s.amount)}</td>
                <td className="py-1 px-2">
                  {pays.length === 0 ? <span className="text-slate-400 italic">não informada</span> :
                    `${s.partial ? "≈ " : ""}${pays.map((p) => `${PAYMENT_METHOD_LABEL[p.method] || p.method} ${fmtMoney(p.amount)}`).join(" + ")}`}
                  {calc.hasPaymentInfo && !calc.paymentsCoverSale && <span className="text-amber-700"> (não fecha o total)</span>}
                </td>
                <td className="py-1 px-1 text-right font-mono">−{fmtMoney(calc.taxAmount)}</td>
                <td className="py-1 px-1 text-right font-mono">{calc.feeAmount === null ? "—" : `−${fmtMoney(calc.feeAmount)}`}</td>
                <td className="py-1 px-1 text-right font-mono font-black">{calc.netAmount === null ? "—" : fmtMoney(calc.netAmount)}</td>
                {canSeeCost && (
                  <td className="py-1 px-1 text-right font-mono">{s.costComplete ? `−${fmtMoney(s.cost)}` : <span className="text-slate-400 italic">sem custo</span>}</td>
                )}
                {canSeeCost && (
                  <td className="py-1 px-1 text-right font-mono font-black">
                    {s.costComplete ? `${fmtMoney(profitOf(s, calc))}${calc.hasPaymentInfo ? "" : "*"}` : "—"}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="bg-slate-100 font-black border-t-2 border-slate-900">
            <td colSpan={4} className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">Total</td>
            <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(sales.totalSales)}</td>
            <td />
            <td className="py-1.5 px-1 text-right font-mono text-[8px]">−{fmtMoney(sales.totalTax)}</td>
            <td className="py-1.5 px-1 text-right font-mono text-[8px]">−{fmtMoney(sales.totalFees)}</td>
            <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(sales.totalSales - sales.totalTax - sales.totalFees)}</td>
            {canSeeCost && <td className="py-1.5 px-1 text-right font-mono text-[8px]">−{fmtMoney(sales.costTotal)}</td>}
            {canSeeCost && <td className="py-1.5 px-1 text-right font-mono text-[8px]">{sales.salesWithCost > 0 ? fmtMoney(sales.profit) : "—"}</td>}
          </tr>
        </tfoot>
      </table>
      {sales.operationsNotCovering > 0 && (
        <p className="mt-2 text-[8px] font-semibold text-amber-700">
          {sales.operationsNotCovering} venda(s) com forma de pagamento registrada cuja soma não fecha o total da venda — taxa calculada sobre o valor registrado em cada forma.
        </p>
      )}
      {sales.partialCount > 0 && (
        <p className="mt-1 text-[8px] font-semibold text-slate-500">
          ≈ {sales.partialCount} venda(s) tinham também pneus fora da linha "{lineLabel}": aqui entra só a parte desta linha, e a forma de pagamento foi dividida na proporção do valor.
        </p>
      )}
      {canSeeCost && sales.list.some(s => s.costComplete && !sanitizePayments(s.payments).some(p => p.amount > 0)) && (
        <p className="mt-1 text-[8px] font-semibold text-slate-500">
          * Venda sem forma de pagamento informada: a taxa não foi descontada do lucro.
        </p>
      )}
    </>
  );
}

// ── Compras / Entradas ──
// Compra = entrada com motivo "Compra / Reposição" (Entradas e Saídas e
// Estoque Unificado), cadastro de produto novo (Adicionar produto, e a entrada
// do Estoque Unificado quando o pneu ainda não existe na loja — ambos gravam
// NF e fornecedor) e importação de nota/arquivo. Devolução, garantia, sobra de
// inventário, ajuste, transferência, restauração de backup e a sincronização
// com o ERP NÃO são compra. Devolve a origem para o papel, ou "" se não for.
function purchaseOriginOf(m: MovementLog): string {
  if (m.type === "IMPORTACAO") return m.erpSyncId || /\bERP\b/.test(m.reason || "") ? "" : "Importação";
  if (m.type !== "ENTRADA") return "";
  const reason = (m.operationReason || "").trim();
  if (reason) return reason === "Compra / Reposição" ? "Compra / Reposição" : "";
  return /^Cadastro inicial/i.test(m.reason || "") ? "Produto novo" : "";
}

// Uma nota (NF/pedido) — ou um lançamento sem número.
interface PurchaseNote {
  key: string; millis: number; docNumber: string; supplier: string; company: string;
  origins: string[]; lines: number; units: number; value: number;
  estimated: boolean;   // parte do valor saiu do custo do cadastro (*)
  unknown: boolean;     // algum produto sem valor nem custo
  by: string; observation: string;
}

interface PurchaseSupplier {
  key: string; name: string; noteKeys: Set<string>; units: number; value: number; estimated: boolean; unknown: boolean;
}

interface PurchasesAgg {
  notes: PurchaseNote[]; suppliers: PurchaseSupplier[];
  lines: number; units: number; value: number; estimatedValue: number; unknownValueLines: number; reversedLeftOut: number;
}

function PurchasesSection({ data, canSeeCost, month, truncated, reversalCheckFailed }: {
  data: PurchasesAgg; canSeeCost: boolean; month: string; truncated?: boolean; reversalCheckFailed?: boolean;
}) {
  const named = data.suppliers.filter(s => s.name).length;
  const unnamed = data.suppliers.some(s => !s.name);
  const pct = (v: number) => `${v.toFixed(1).replace(".", ",")}%`;
  const money = (v: number, estimated: boolean, unknown: boolean) =>
    v > 0 ? `${fmtMoney(v)}${estimated ? "*" : ""}${unknown ? " +?" : ""}` : "sem valor";
  return (
    <>
      {truncated && <TruncatedNote />}
      {reversalCheckFailed && <ReversalCheckNote />}

      {/* Resumo */}
      <div className={`grid grid-cols-2 ${canSeeCost ? "md:grid-cols-4" : "md:grid-cols-3"} gap-2 mb-3`}>
        <SummaryCard label="Notas / lançamentos" value={String(data.notes.length)} sub={`${data.lines} produto(s) lançado(s)`} />
        <SummaryCard label="Unidades compradas" value={String(data.units)} />
        <SummaryCard label="Fornecedores" value={String(named)} sub={unnamed ? "+ compras sem fornecedor informado" : undefined} />
        {canSeeCost && (
          <SummaryCard
            label="Valor das compras"
            value={fmtMoney(data.value)}
            sub={data.estimatedValue > 0 ? `inclui ${fmtMoney(data.estimatedValue)} estimado*` : undefined}
          />
        )}
      </div>

      {/* Por fornecedor */}
      <h3 className="text-[10px] font-black uppercase tracking-wider text-slate-700 mb-1">Por fornecedor</h3>
      <table data-table="fornecedores" className="w-full border-collapse text-[9px] mb-4">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Fornecedor</th>
            <th className="py-1 px-1 text-center">Notas</th>
            <th className="py-1 px-1 text-center">Unidades</th>
            {canSeeCost && <th className="py-1 px-1 text-right">Valor</th>}
            {canSeeCost && <th className="py-1 px-1 text-right">% do valor</th>}
          </tr>
        </thead>
        <tbody>
          {data.suppliers.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nenhuma compra no mês {monthLabel(month)}.</td></tr>
          ) : data.suppliers.map((s, i) => (
            <tr key={s.key} className={i % 2 ? "bg-slate-50" : ""}>
              <td className="py-1 px-2 font-bold">{s.name || <span className="font-semibold italic text-slate-400">fornecedor não informado</span>}</td>
              <td className="py-1 px-1 text-center">{s.noteKeys.size}</td>
              <td className="py-1 px-1 text-center font-black">{s.units}</td>
              {canSeeCost && <td className="py-1 px-1 text-right font-mono">{money(s.value, s.estimated, s.unknown)}</td>}
              {canSeeCost && <td className="py-1 px-1 text-right font-mono">{data.value > 0 && s.value > 0 ? pct((s.value / data.value) * 100) : "—"}</td>}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-slate-100 font-black border-t-2 border-slate-900">
            <td className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">Total · {data.suppliers.length} fornecedor(es)</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{data.notes.length}</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{data.units}</td>
            {canSeeCost && <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(data.value)}</td>}
            {canSeeCost && <td />}
          </tr>
        </tfoot>
      </table>

      {/* Por nota */}
      <h3 className="text-[10px] font-black uppercase tracking-wider text-slate-700 mb-1">Por nota (NF / pedido)</h3>
      <table data-table="notas" className="w-full border-collapse text-[9px]">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Data</th>
            <th className="py-1 px-2">Nota / pedido</th>
            <th className="py-1 px-2">Fornecedor</th>
            <th className="py-1 px-2">Filial</th>
            <th className="py-1 px-2">Origem</th>
            <th className="py-1 px-1 text-center">Produtos</th>
            <th className="py-1 px-1 text-center">Unidades</th>
            {canSeeCost && <th className="py-1 px-1 text-right">Valor</th>}
            <th className="py-1 px-2">Lançado por</th>
          </tr>
        </thead>
        <tbody>
          {data.notes.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nenhuma compra no mês {monthLabel(month)}.</td></tr>
          ) : data.notes.map((n, i) => (
            <tr key={n.key} data-note={n.docNumber || "sem-numero"} className={i % 2 ? "bg-slate-50" : ""}>
              <td className="py-1 px-2 whitespace-nowrap">{new Date(n.millis).toLocaleDateString("pt-BR")}</td>
              <td className="py-1 px-2">
                <span className="font-mono font-bold">{n.docNumber || <span className="font-sans font-semibold italic text-slate-400">sem número</span>}</span>
                {n.observation && <div className="max-w-[220px] truncate text-[8px] text-slate-500" title={n.observation}>{n.observation}</div>}
              </td>
              <td className="py-1 px-2">{n.supplier || <span className="italic text-slate-400">não informado</span>}</td>
              <td className="py-1 px-2">{n.company}</td>
              <td className="py-1 px-2">{n.origins.join(" + ")}</td>
              <td className="py-1 px-1 text-center">{n.lines}</td>
              <td className="py-1 px-1 text-center font-black">{n.units}</td>
              {canSeeCost && <td className="py-1 px-1 text-right font-mono">{money(n.value, n.estimated, n.unknown)}</td>}
              <td className="py-1 px-2">{n.by}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-slate-100 font-black border-t-2 border-slate-900">
            <td colSpan={5} className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">Total · {data.notes.length} nota(s) / lançamento(s)</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{data.lines}</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{data.units}</td>
            {canSeeCost && <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(data.value)}</td>}
            <td />
          </tr>
        </tfoot>
      </table>

      <div className="mt-2 space-y-0.5 text-[8px] font-semibold text-slate-500">
        <p>
          Entram: entrada com motivo "Compra / Reposição", cadastro de produto novo e importação de nota/arquivo. Não entram: devolução, garantia,
          sobra de inventário, ajuste, transferência entre filiais, restauração de backup e a sincronização com o ERP.
          {data.reversedLeftOut > 0 && ` ${data.reversedLeftOut} produto(s) de compra estornada ficaram fora.`}
        </p>
        {canSeeCost && data.estimatedValue > 0 && (
          <p>* Valor estimado pelo custo ATUAL do cadastro: o cadastro de produto novo e a importação não gravam o valor pago na entrada.</p>
        )}
        {canSeeCost && data.unknownValueLines > 0 && (
          <p>+? {data.unknownValueLines} produto(s) sem valor na entrada e sem custo no cadastro: fora do valor total.</p>
        )}
        {canSeeCost && month <= "2026-12" && (
          <p>
            Até 04/12/2026, o campo "Custo un." da entrada em Entradas e Saídas já vinha preenchido com o PREÇO DE VENDA: se ninguém trocou,
            a compra ficou registrada com o preço de venda no lugar do custo.
          </p>
        )}
        {!canSeeCost && <p>O valor das compras é o custo pago — só o administrador e o dono da loja veem.</p>}
      </div>
    </>
  );
}

// ── Perdas, garantias e acertos ──
// Tudo o que mexeu no saldo SEM ser venda, compra, transferência entre
// filiais, carga do ERP (produto novo) ou restauração de backup: perda,
// avaria, garantia, uso interno, devolução, sobra e falta de inventário,
// ajuste na ficha, baixa e entrada rápidas e os acertos da sincronização com
// o ERP. É onde o estoque "some" — ou aparece. Devolve o motivo para o papel,
// ou "" se o movimento não entra.
function adjustmentMotiveOf(m: MovementLog): string {
  if (!(Number(m.quantity) || 0)) return "";                                // só dados cadastrais
  if (m.type === "TRANSFERENCIA_SAIDA" || m.type === "TRANSFERENCIA_ENTRADA") return "";
  if (purchaseOriginOf(m)) return "";                                       // compra
  if (m.type === "IMPORTACAO") return "";                                   // produto novo pelo ERP
  const op = (m.operationReason || "").trim();
  if (m.type === "SAIDA" && op === "Venda") return "";                      // venda
  const reason = (m.reason || "").trim();
  if (/^Restaura/i.test(reason)) return "";                                 // backup
  if (m.erpSyncId || /\bERP\b/.test(reason)) return "Acerto pela sincronização do ERP";
  if (op) return op;
  // Sem motivo de operação (ficha do produto, botões rápidos): o texto do
  // motivo até o primeiro detalhe.
  const head = reason.split(/ — | • | \(/)[0].trim();
  if (!head) return "Sem motivo informado";
  return head.length > 60 ? `${head.slice(0, 57)}…` : head;
}

interface AdjustmentGroup { motive: string; count: number; inUnits: number; outUnits: number; value: number; missingCost: boolean }
interface AdjustmentRow { m: MovementLog; motive: string; qty: number; value: number; hasCost: boolean }
interface AdjustmentsAgg {
  groups: AdjustmentGroup[]; rows: AdjustmentRow[];
  inUnits: number; outUnits: number; inValue: number; outValue: number; missingCost: number;
}

const signedMoney = (v: number) => (v < 0 ? `−${fmtMoney(-v)}` : v > 0 ? `+${fmtMoney(v)}` : fmtMoney(0));
const signedUnits = (n: number) => (n < 0 ? `−${-n}` : n > 0 ? `+${n}` : "0");

function AdjustmentsSection({ data, canSeeCost, month, truncated, reversalCheckFailed }: {
  data: AdjustmentsAgg; canSeeCost: boolean; month: string; truncated?: boolean; reversalCheckFailed?: boolean;
}) {
  const net = data.inUnits - data.outUnits;
  const netValue = data.inValue - data.outValue;
  const valueOf = (v: number, hasCost: boolean) => (hasCost ? signedMoney(v) : <span className="italic text-slate-400">sem custo</span>);
  return (
    <>
      {truncated && <TruncatedNote />}
      {reversalCheckFailed && <ReversalCheckNote />}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
        <SummaryCard label="Saíram sem venda" value={`${data.outUnits} un`} sub={canSeeCost ? `${fmtMoney(data.outValue)} a custo` : undefined} />
        <SummaryCard label="Entraram sem compra" value={`${data.inUnits} un`} sub={canSeeCost ? `${fmtMoney(data.inValue)} a custo` : undefined} />
        <SummaryCard label="Saldo no estoque" value={`${signedUnits(net)} un`} sub={canSeeCost ? `${signedMoney(netValue)} a custo` : undefined} />
        <SummaryCard label="Lançamentos" value={String(data.rows.length)} sub={`${data.groups.length} motivo(s)`} />
      </div>

      <h3 className="text-[10px] font-black uppercase tracking-wider text-slate-700 mb-1">Por motivo</h3>
      <table data-table="motivos" className="w-full border-collapse text-[9px] mb-4">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Motivo</th>
            <th className="py-1 px-1 text-center">Lançamentos</th>
            <th className="py-1 px-1 text-center">Entraram (un)</th>
            <th className="py-1 px-1 text-center">Saíram (un)</th>
            <th className="py-1 px-1 text-center">Saldo (un)</th>
            {canSeeCost && <th className="py-1 px-1 text-right">Valor a custo</th>}
          </tr>
        </thead>
        <tbody>
          {data.groups.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nenhuma perda, garantia ou acerto no mês {monthLabel(month)}.</td></tr>
          ) : data.groups.map((g, i) => {
            const n = g.inUnits - g.outUnits;
            return (
              <tr key={g.motive} className={i % 2 ? "bg-slate-50" : ""}>
                <td className="py-1 px-2 font-bold">{g.motive}</td>
                <td className="py-1 px-1 text-center">{g.count}</td>
                <td className="py-1 px-1 text-center">{g.inUnits || "—"}</td>
                <td className="py-1 px-1 text-center">{g.outUnits || "—"}</td>
                <td className="py-1 px-1 text-center font-black">{signedUnits(n)}</td>
                {canSeeCost && <td className="py-1 px-1 text-right font-mono">{signedMoney(g.value)}{g.missingCost ? " +?" : ""}</td>}
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="bg-slate-100 font-black border-t-2 border-slate-900">
            <td className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">Total · {data.groups.length} motivo(s)</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{data.rows.length}</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{data.inUnits}</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{data.outUnits}</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{signedUnits(net)}</td>
            {canSeeCost && <td className="py-1.5 px-1 text-right font-mono text-[8px]">{signedMoney(netValue)}</td>}
          </tr>
        </tfoot>
      </table>

      <h3 className="text-[10px] font-black uppercase tracking-wider text-slate-700 mb-1">Lançamentos</h3>
      <table data-table="ocorrencias" className="w-full border-collapse text-[9px]">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Data</th>
            <th className="py-1 px-2">Motivo</th>
            <th className="py-1 px-2">Código</th>
            <th className="py-1 px-2">Pneu</th>
            <th className="py-1 px-1 text-center">Qtd</th>
            {canSeeCost && <th className="py-1 px-1 text-right">Valor a custo</th>}
            <th className="py-1 px-2">Filial</th>
            <th className="py-1 px-2">Quem</th>
            <th className="py-1 px-2">Cliente / observação</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nada no mês {monthLabel(month)}.</td></tr>
          ) : data.rows.map(({ m, motive, qty, value, hasCost }, i) => {
            const who = m.requestedByName || m.userEmail;
            const approver = m.approvedByName && m.approvedByName !== m.requestedByName ? m.approvedByName : "";
            const note = [m.partyName, m.docNumber, m.observation].map(s => (s || "").trim()).filter(Boolean).join(" · ");
            return (
              <tr key={m.id} className={i % 2 ? "bg-slate-50" : ""}>
                <td className="py-1 px-2 whitespace-nowrap">{new Date(toMillis(m.timestamp)).toLocaleDateString("pt-BR")}</td>
                <td className="py-1 px-2 font-bold">{motive}</td>
                <td className="py-1 px-2 font-mono">{m.sku}</td>
                <td className="py-1 px-2">{`${m.brand} ${m.model} ${m.size}`.trim()}</td>
                <td className="py-1 px-1 text-center font-black">{signedUnits(qty)}</td>
                {canSeeCost && <td className="py-1 px-1 text-right font-mono">{valueOf(value, hasCost)}</td>}
                <td className="py-1 px-2">{m.companyName || ""}</td>
                <td className="py-1 px-2">{who}{approver && <span className="text-slate-400"> · aprov. {approver}</span>}</td>
                <td className="py-1 px-2 max-w-[180px] truncate" title={note}>{note}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="mt-2 space-y-0.5 text-[8px] font-semibold text-slate-500">
        <p>
          Entra tudo o que mexeu no saldo sem ser venda, compra, transferência entre filiais, produto novo vindo do ERP ou restauração de backup:
          perda, avaria, garantia, uso interno, devolução, sobra e falta de inventário, ajuste na ficha do produto, baixa e entrada rápidas e os
          acertos da sincronização com o ERP. Estornos e operações estornadas ficam fora.
        </p>
        {canSeeCost && (
          <p>
            Valor a custo pelo cadastro de HOJE (o valor gravado numa saída é o preço de venda que vinha no campo).
            {data.missingCost > 0 && ` +? ${data.missingCost} lançamento(s) de pneu sem custo no cadastro ficaram sem valor.`}
          </p>
        )}
      </div>
    </>
  );
}

// ── Baixas e aprovações ──
interface ApprovalRow extends ExitRow {
  units: number; value: number;
  partial: boolean;           // pedido com pneus das duas linhas: só a parte da linha
  reversed: boolean;          // aprovado e depois estornado
  waitMs: number | null;      // do pedido à decisão
}
interface ApprovalPerson {
  key: string; name: string;
  requested: number; approved: number; rejected: number; pending: number; cancelled: number; units: number;
  decidedApproved: number; decidedRejected: number;
}
interface ApprovalsAgg {
  rows: ApprovalRow[]; people: ApprovalPerson[];
  count: number; approved: number; rejected: number; pending: number; cancelled: number;
  approvedUnits: number; approvedValue: number; reversed: number; waitSum: number; waitCount: number;
}

const EXIT_ORIGIN_LABEL: Record<string, string> = {
  BALCAO: "Balcão / Entradas e Saídas",
  RAPIDA: "Baixa rápida (celular)",
  CONTAGEM: "Contagem / edição",
  EXCLUSAO: "Zerar para excluir"
};
const EXIT_STATUS_LABEL: Record<string, string> = {
  APROVADO: "Aprovado", RECUSADO: "Recusado", PENDENTE: "Pendente", CANCELADO: "Cancelado"
};

function fmtWait(ms: number): string {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  const h = ms / 3600000;
  if (h < 24) return `${h.toFixed(h < 10 ? 1 : 0).replace(".", ",")} h`;
  const d = ms / 86400000;
  return `${d.toFixed(d < 10 ? 1 : 0).replace(".", ",")} dia(s)`;
}

function ApprovalsSection({ data, month }: { data: ApprovalsAgg; month: string }) {
  const fmtDateTime = (ms: number) => (ms ? new Date(ms).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
        <SummaryCard
          label="Pedidos de baixa"
          value={String(data.count)}
          sub={data.cancelled > 0 ? `${data.cancelled} cancelado(s) por quem pediu` : undefined}
        />
        <SummaryCard
          label="Aprovados"
          value={String(data.approved)}
          sub={`${data.approvedUnits} un · ${fmtMoney(data.approvedValue)}${data.reversed > 0 ? ` · ${data.reversed} estornado(s)` : ""}`}
        />
        <SummaryCard label="Recusados" value={String(data.rejected)} />
        <SummaryCard
          label="Pendentes / tempo de decisão"
          value={String(data.pending)}
          sub={data.waitCount > 0 ? `decisão em ${fmtWait(data.waitSum / data.waitCount)}, em média` : undefined}
        />
      </div>

      <h3 className="text-[10px] font-black uppercase tracking-wider text-slate-700 mb-1">Por pessoa</h3>
      <table data-table="pessoas" className="w-full border-collapse text-[9px] mb-4">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Pessoa</th>
            <th className="py-1 px-1 text-center">Pediu</th>
            <th className="py-1 px-1 text-center">Aprovados</th>
            <th className="py-1 px-1 text-center">Recusados</th>
            <th className="py-1 px-1 text-center">Pendentes / cancel.</th>
            <th className="py-1 px-1 text-center">Unidades pedidas</th>
            <th className="py-1 px-1 text-center">Aprovou</th>
            <th className="py-1 px-1 text-center">Recusou</th>
          </tr>
        </thead>
        <tbody>
          {data.people.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nenhum pedido de baixa no mês {monthLabel(month)}.</td></tr>
          ) : data.people.map((p, i) => (
            <tr key={p.key} className={i % 2 ? "bg-slate-50" : ""}>
              <td className="py-1 px-2 font-bold"><span className="inline-flex items-center gap-1"><User size={9} /> {p.name}</span></td>
              <td className="py-1 px-1 text-center">{p.requested || "—"}</td>
              <td className="py-1 px-1 text-center">{p.approved || "—"}</td>
              <td className="py-1 px-1 text-center">{p.rejected || "—"}</td>
              <td className="py-1 px-1 text-center">{p.pending + p.cancelled || "—"}</td>
              <td className="py-1 px-1 text-center">{p.units || "—"}</td>
              <td className="py-1 px-1 text-center font-black">{p.decidedApproved || "—"}</td>
              <td className="py-1 px-1 text-center font-black">{p.decidedRejected || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3 className="text-[10px] font-black uppercase tracking-wider text-slate-700 mb-1">Pedidos</h3>
      <table data-table="pedidos" className="w-full border-collapse text-[9px]">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Pedido em</th>
            <th className="py-1 px-2">Filial</th>
            <th className="py-1 px-2">Motivo</th>
            <th className="py-1 px-1 text-center">Un</th>
            <th className="py-1 px-1 text-right">Valor</th>
            <th className="py-1 px-2">Pediu</th>
            <th className="py-1 px-2">Decidiu</th>
            <th className="py-1 px-2">Situação</th>
            <th className="py-1 px-1 text-right">Espera</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nenhum pedido de baixa no mês {monthLabel(month)}.</td></tr>
          ) : data.rows.map((r, i) => (
            <tr key={r.id} data-exit={r.status} className={`${i % 2 ? "bg-slate-50" : ""} ${r.status === "RECUSADO" || r.status === "CANCELADO" || r.reversed ? "text-slate-500" : ""}`}>
              <td className="py-1 px-2 whitespace-nowrap">{fmtDateTime(r.requestedAt)}</td>
              <td className="py-1 px-2">{r.companyName}</td>
              <td className="py-1 px-2">
                <span className="font-bold">{r.reason || "—"}</span>
                {/* De onde veio — menos quando o motivo já diz (baixa rápida). */}
                {!(r.origin === "RAPIDA" && /rápida/i.test(r.reason)) && (
                  <span className="text-slate-400"> · {EXIT_ORIGIN_LABEL[r.origin] || r.origin || "—"}</span>
                )}
                {r.partyName && <div className="max-w-[200px] truncate text-[8px] text-slate-500" title={r.partyName}>{r.partyName}</div>}
              </td>
              <td className="py-1 px-1 text-center font-black">{r.units}{r.partial ? "≈" : ""}</td>
              <td className="py-1 px-1 text-right font-mono">{r.value > 0 ? fmtMoney(r.value) : "—"}</td>
              <td className="py-1 px-2">{r.requestedByName}</td>
              <td className="py-1 px-2">
                {r.reviewedByName || "—"}
                {r.reviewedAt > 0 && <span className="text-slate-400"> · {fmtDateTime(r.reviewedAt)}</span>}
                {r.reviewNote && <div className="max-w-[200px] truncate text-[8px] text-slate-500" title={r.reviewNote}>"{r.reviewNote}"</div>}
              </td>
              <td className="py-1 px-2 font-bold">
                {EXIT_STATUS_LABEL[r.status] || r.status || "—"}
                {r.reversed && <span className="ml-1 inline-block rounded border border-slate-400 px-1 text-[7px] font-black uppercase tracking-wider text-slate-500">estornado</span>}
              </td>
              <td className="py-1 px-1 text-right">{r.waitMs === null ? "—" : fmtWait(r.waitMs)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-slate-100 font-black border-t-2 border-slate-900">
            <td colSpan={3} className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">
              {data.count} pedido(s) · {data.approved} aprovado(s) · {data.rejected} recusado(s) · {data.pending} pendente(s)
            </td>
            <td className="py-1.5 px-1 text-center text-[8px]">{data.rows.reduce((a, r) => a + r.units, 0)}</td>
            <td colSpan={99} />
          </tr>
        </tfoot>
      </table>

      <div className="mt-2 space-y-0.5 text-[8px] font-semibold text-slate-500">
        <p>
          Pedidos abertos no mês (a data é a do pedido). Toda baixa que tira pneu do estoque passa por aqui: venda e saída pelo balcão,
          baixa rápida do celular, contagem que diminuiu o saldo e zerar produto para excluir. "Espera" é o tempo do pedido até a decisão.
          Valor = preço informado no pedido.
        </p>
        {data.rows.some(r => r.partial) && <p>≈ Pedido com pneus das duas linhas: aqui entra só a parte da linha escolhida.</p>}
      </div>
    </>
  );
}

// ── Estoque parado ──
interface IdleRow { item: StockItem; qty: number; created: number; cost: number; price: number }
interface IdleAgg {
  rows: IdleRow[]; units: number; valueCost: number; valuePrice: number; missingCost: number;
  scopeUnits: number; windowStart: number; newSkipped: number;
}

function IdleSection({ data, days, canSeeCost, capped }: { data: IdleAgg; days: number; canSeeCost: boolean; capped: boolean }) {
  const since = new Date(data.windowStart).toLocaleDateString("pt-BR");
  const share = data.scopeUnits > 0 ? (data.units / data.scopeUnits) * 100 : 0;
  return (
    <>
      {capped && <TruncatedNote />}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
        <SummaryCard label={`Parados há mais de ${days} dias`} value={String(data.rows.length)} sub={`produto(s) · sem saída desde ${since}`} />
        <SummaryCard label="Unidades paradas" value={String(data.units)} sub={`${share.toFixed(1).replace(".", ",")}% das unidades em estoque`} />
        {canSeeCost && <SummaryCard label="Dinheiro parado (custo)" value={fmtMoney(data.valueCost)} sub={data.missingCost > 0 ? `+ ${data.missingCost} produto(s) sem custo` : undefined} />}
        <SummaryCard label="Valor parado (à vista)" value={fmtMoney(data.valuePrice)} />
      </div>
      <table data-table="parados" className="w-full border-collapse text-[9px]">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Código</th>
            <th className="py-1 px-2">Medida</th>
            <th className="py-1 px-2">Descrição</th>
            <th className="py-1 px-2">Filial</th>
            <th className="py-1 px-1 text-center">Saldo</th>
            <th className="py-1 px-2">Cadastrado em</th>
            {canSeeCost && <th className="py-1 px-1 text-right">Custo un.</th>}
            {canSeeCost && <th className="py-1 px-1 text-right">Parado a custo</th>}
            <th className="py-1 px-1 text-right">Parado à vista</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nenhum produto com saldo e sem saída há mais de {days} dias. 👍</td></tr>
          ) : data.rows.map((r, i) => (
            <tr key={r.item.id} className={i % 2 ? "bg-slate-50" : ""}>
              <td className="py-1 px-2 font-mono font-bold">{r.item.sku}</td>
              <td className="py-1 px-2 font-mono">{r.item.size}</td>
              <td className="py-1 px-2">{`${r.item.brand || ""} ${r.item.model || ""}`.trim()}</td>
              <td className="py-1 px-2">{r.item.companyName || ""}</td>
              <td className="py-1 px-1 text-center font-black">{r.qty}</td>
              <td className="py-1 px-2">{r.created ? new Date(r.created).toLocaleDateString("pt-BR") : "—"}</td>
              {canSeeCost && <td className="py-1 px-1 text-right font-mono">{r.cost > 0 ? fmtMoney(r.cost) : <span className="italic text-slate-400">sem custo</span>}</td>}
              {canSeeCost && <td className="py-1 px-1 text-right font-mono font-black">{r.cost > 0 ? fmtMoney(r.qty * r.cost) : "—"}</td>}
              <td className="py-1 px-1 text-right font-mono">{fmtMoney(r.qty * r.price)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-slate-100 font-black border-t-2 border-slate-900">
            <td colSpan={4} className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">{data.rows.length} produto(s) parado(s)</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{data.units}</td>
            <td />
            {canSeeCost && <td />}
            {canSeeCost && <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(data.valueCost)}</td>}
            <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(data.valuePrice)}</td>
          </tr>
        </tfoot>
      </table>
      <div className="mt-2 space-y-0.5 text-[8px] font-semibold text-slate-500">
        <p>
          Parado = com saldo e sem NENHUMA saída desde {since}: venda, baixa, garantia, transferência para outra loja ou baixa que chegou pela
          sincronização com o ERP (nas lojas que vendem pelo ERP, é assim que a venda aparece). Saída estornada não conta.
        </p>
        {data.newSkipped > 0 && <p>{data.newSkipped} produto(s) cadastrado(s) depois de {since} ficaram fora: ainda não deu tempo de ficarem parados.</p>}
        {canSeeCost && <p>Custo e preço do cadastro de HOJE.</p>}
      </div>
    </>
  );
}

// ── Carga: ficha e DOT ──
interface TruckRow { item: StockItem; qty: number; spec: TireSpec; oldestMonths: number | null }
interface TruckSheetAgg {
  rows: TruckRow[]; dotRows: TruckRow[];
  units: number; withDot: number; warnUnits: number; oldUnits: number;
  byPosition: { label: string; products: number; units: number }[];
  passeio: boolean;
}

function TruckSheetSection({ data }: { data: TruckSheetAgg }) {
  if (data.passeio) {
    return <p className="text-center text-slate-400 text-sm font-bold py-8">Este relatório é da linha de carga — escolha "Todas as linhas" ou "Só Carga".</p>;
  }
  // Preto = preenchido na ficha; cinza = lido da descrição.
  const cell = (value: React.ReactNode, fromForm: boolean) =>
    value === null || value === "" ? <span className="text-slate-300">—</span> : <span className={fromForm ? "font-bold" : "italic text-slate-400"}>{value}</span>;
  const dotCell = (r: TruckRow) => {
    if (!r.spec.dots.length) return <span className="text-slate-300">—</span>;
    return r.spec.dots.map(code => {
      const months = dotAgeMonths(code);
      const tone = months >= DOT_OLD_MONTHS ? "text-rose-700 font-black" : months >= DOT_WARN_MONTHS ? "text-amber-700 font-bold" : "";
      return <span key={code} className={`mr-1.5 whitespace-nowrap ${tone}`} title={dotAgeLabel(code)}>{code} ({dotLabel(code)})</span>;
    });
  };
  const posLabel = (r: TruckRow) => TRUCK_POSITIONS.find(p => p.id === r.spec.position)?.label || null;
  const tubeLabel = (r: TruckRow) => TUBE_TYPES.find(t => t.id === r.spec.tube)?.label || null;
  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
        <SummaryCard label="Pneus de carga em estoque" value={`${data.units} un`} sub={`${data.rows.length} produto(s)`} />
        <SummaryCard label="Com DOT informado" value={`${data.withDot} de ${data.rows.length}`} sub="produto(s)" />
        <SummaryCard label={`DOT de ${DOT_WARN_MONTHS / 12} anos ou mais`} value={`${data.warnUnits + data.oldUnits} un`} sub="vender primeiro" />
        <SummaryCard label={`DOT de ${DOT_OLD_MONTHS / 12} anos ou mais (antigo)`} value={`${data.oldUnits} un`} />
      </div>

      {data.dotRows.length > 0 && (
        <>
          <h3 className="text-[10px] font-black uppercase tracking-wider text-slate-700 mb-1">DOT antigo — vender primeiro</h3>
          <table data-table="dot-antigo" className="w-full border-collapse text-[9px] mb-4">
            <thead>
              <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
                <th className="py-1 px-2">Código</th>
                <th className="py-1 px-2">Medida</th>
                <th className="py-1 px-2">Descrição</th>
                <th className="py-1 px-2">Filial</th>
                <th className="py-1 px-1 text-center">Saldo</th>
                <th className="py-1 px-2">DOT (lotes)</th>
                <th className="py-1 px-2">Mais antigo</th>
              </tr>
            </thead>
            <tbody>
              {data.dotRows.map((r, i) => (
                <tr key={r.item.id} className={i % 2 ? "bg-slate-50" : ""}>
                  <td className="py-1 px-2 font-mono font-bold">{r.item.sku}</td>
                  <td className="py-1 px-2 font-mono">{r.item.size}</td>
                  <td className="py-1 px-2">{`${r.item.brand || ""} ${r.item.model || ""}`.trim()}</td>
                  <td className="py-1 px-2">{r.item.companyName || ""}</td>
                  <td className="py-1 px-1 text-center font-black">{r.qty}</td>
                  <td className="py-1 px-2">{dotCell(r)}</td>
                  <td className="py-1 px-2 font-bold">{r.oldestMonths !== null ? `${Math.floor(r.oldestMonths / 12)} ano(s) e ${r.oldestMonths % 12} mês(es)` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {data.byPosition.length > 0 && (
        <table data-table="posicoes" className="w-full border-collapse text-[9px] mb-4">
          <thead>
            <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
              <th className="py-1 px-2">Posição</th>
              <th className="py-1 px-1 text-center">Produtos</th>
              <th className="py-1 px-1 text-center">Unidades</th>
            </tr>
          </thead>
          <tbody>
            {data.byPosition.map((p, i) => (
              <tr key={p.label} className={i % 2 ? "bg-slate-50" : ""}>
                <td className="py-1 px-2 font-bold">{p.label}</td>
                <td className="py-1 px-1 text-center">{p.products}</td>
                <td className="py-1 px-1 text-center font-black">{p.units}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <table data-table="ficha-carga" className="w-full border-collapse text-[9px]">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Código</th>
            <th className="py-1 px-2">Medida</th>
            <th className="py-1 px-2">Descrição</th>
            <th className="py-1 px-2">Filial</th>
            <th className="py-1 px-2">Posição</th>
            <th className="py-1 px-1 text-center">Lonas</th>
            <th className="py-1 px-1 text-center">Índ. carga</th>
            <th className="py-1 px-2">Câmara</th>
            <th className="py-1 px-2">DOT</th>
            <th className="py-1 px-1 text-center">Saldo</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nenhum pneu de carga com saldo nas filiais escolhidas.</td></tr>
          ) : data.rows.map((r, i) => (
            <tr key={r.item.id} className={i % 2 ? "bg-slate-50" : ""}>
              <td className="py-1 px-2 font-mono font-bold">{r.item.sku}</td>
              <td className="py-1 px-2 font-mono">{r.item.size}</td>
              <td className="py-1 px-2">{`${r.item.brand || ""} ${r.item.model || ""}`.trim()}</td>
              <td className="py-1 px-2">{r.item.companyName || ""}</td>
              <td className="py-1 px-2">{cell(posLabel(r), r.spec.positionFromForm)}</td>
              <td className="py-1 px-1 text-center">{cell(r.spec.ply ? `${r.spec.ply}PR` : null, Number(r.item.plyRating) > 0)}</td>
              <td className="py-1 px-1 text-center">{cell(r.spec.loadIndex, !!(r.item.loadIndex || "").trim())}</td>
              <td className="py-1 px-2">{cell(tubeLabel(r), r.item.tubeType === "SEM_CAMARA" || r.item.tubeType === "COM_CAMARA")}</td>
              <td className="py-1 px-2">{dotCell(r)}</td>
              <td className="py-1 px-1 text-center font-black">{r.qty}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-slate-100 font-black border-t-2 border-slate-900">
            <td colSpan={9} className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">{data.rows.length} produto(s)</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{data.units}</td>
          </tr>
        </tfoot>
      </table>
      <div className="mt-2 space-y-0.5 text-[8px] font-semibold text-slate-500">
        <p>
          Em negrito, o que foi preenchido na ficha do produto; em cinza, o que o sistema leu da descrição (confira e preencha na ficha).
          DOT: semana e ano de fabricação de cada lote ({DOT_WARN_MONTHS / 12} anos = atenção; {DOT_OLD_MONTHS / 12} anos = antigo).
          Câmara, protetor e roda ficam fora: aqui é só pneu.
        </p>
      </div>
    </>
  );
}

// ── Fechamento do mês ──
interface ClosingRow {
  key: string; companyId: string; companyName: string; sku: string; description: string; size: string;
  qtyThen: number; qtyNow: number; deleted: boolean;
  recorded: number | null;   // saldo que o 1º movimento depois gravou, quando NÃO bate com a conta
  cost: number; price: number;
}
interface ClosingAgg {
  rows: ClosingRow[]; closingAt: number; open: boolean;
  units: number; valueCost: number; valuePrice: number; missingCost: number; divergent: number; negative: number;
  perCompany: { name: string; products: number; units: number; valueCost: number; valuePrice: number }[];
}

function ClosingSection({ data, canSeeCost, capped }: { data: ClosingAgg; canSeeCost: boolean; capped: boolean }) {
  // Fim do dia do fechamento (o mês termina à meia-noite do dia 1º seguinte).
  const dayStr = new Date(data.closingAt - (data.open ? 0 : 1)).toLocaleDateString("pt-BR");
  const products = data.rows.filter(r => r.qtyThen > 0).length;
  return (
    <>
      {capped && <TruncatedNote />}
      {data.open ? (
        <div className="mb-2 text-[9px] font-bold text-slate-600 border border-slate-300 bg-slate-50 rounded px-2 py-1">
          Este mês ainda não fechou: o relatório mostra o saldo de AGORA ({dayStr}). Escolha um mês que já terminou para ver o fechamento.
        </div>
      ) : (
        <div className="mb-2 text-[10px] font-black uppercase tracking-wider text-slate-700">Posição no fim do dia {dayStr}</div>
      )}
      {(data.divergent > 0 || data.negative > 0) && (
        <div data-closing-warning className="mb-2 text-[8px] font-bold text-amber-800 border border-amber-300 bg-amber-50 rounded px-2 py-1">
          ⚠ {data.divergent > 0 && `${data.divergent} produto(s) marcados com ≠: a conta não bate com o saldo gravado no primeiro movimento depois do fechamento — alguma mudança ficou sem movimento (ou uma transferência está sem regularizar). `}
          {data.negative > 0 && `${data.negative} produto(s) com saldo negativo na conta ficaram fora dos totais. `}
          Confira esses antes de mandar ao contador.
        </div>
      )}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
        <SummaryCard label="Produtos com saldo" value={String(products)} />
        <SummaryCard label="Unidades" value={String(data.units)} />
        {canSeeCost && <SummaryCard label="Valor a custo" value={fmtMoney(data.valueCost)} sub={data.missingCost > 0 ? `+ ${data.missingCost} produto(s) sem custo` : undefined} />}
        <SummaryCard label="Valor à vista" value={fmtMoney(data.valuePrice)} />
      </div>

      {data.perCompany.length > 1 && (
        <table data-table="fechamento-filiais" className="w-full border-collapse text-[9px] mb-3">
          <thead>
            <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
              <th className="py-1 px-2">Filial</th>
              <th className="py-1 px-1 text-center">Produtos</th>
              <th className="py-1 px-1 text-center">Unidades</th>
              {canSeeCost && <th className="py-1 px-1 text-right">Valor a custo</th>}
              <th className="py-1 px-1 text-right">Valor à vista</th>
            </tr>
          </thead>
          <tbody>
            {data.perCompany.map((c, i) => (
              <tr key={c.name} className={i % 2 ? "bg-slate-50" : ""}>
                <td className="py-1 px-2 font-bold">{c.name}</td>
                <td className="py-1 px-1 text-center">{c.products}</td>
                <td className="py-1 px-1 text-center font-black">{c.units}</td>
                {canSeeCost && <td className="py-1 px-1 text-right font-mono">{fmtMoney(c.valueCost)}</td>}
                <td className="py-1 px-1 text-right font-mono">{fmtMoney(c.valuePrice)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <table data-table="fechamento" className="w-full border-collapse text-[9px]">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Filial</th>
            <th className="py-1 px-2">Código</th>
            <th className="py-1 px-2">Medida</th>
            <th className="py-1 px-2">Descrição</th>
            <th className="py-1 px-1 text-center">Saldo em {dayStr}</th>
            <th className="py-1 px-1 text-center">Hoje</th>
            {canSeeCost && <th className="py-1 px-1 text-right">Custo un.</th>}
            {canSeeCost && <th className="py-1 px-1 text-right">Valor a custo</th>}
            <th className="py-1 px-1 text-right">Valor à vista</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nenhum produto com saldo em {dayStr}.</td></tr>
          ) : data.rows.map((r, i) => (
            <tr key={r.key} data-closing={r.recorded !== null ? "diverge" : r.deleted ? "excluido" : "ok"} className={`${i % 2 ? "bg-slate-50" : ""} ${r.recorded !== null || r.qtyThen < 0 ? "text-amber-800" : ""}`}>
              <td className="py-1 px-2">{r.companyName}</td>
              <td className="py-1 px-2 font-mono font-bold">{r.sku}</td>
              <td className="py-1 px-2 font-mono">{r.size}</td>
              <td className="py-1 px-2">
                {r.description}
                {r.deleted && <span className="ml-1 text-[8px] italic text-slate-500">(excluído depois)</span>}
              </td>
              <td className="py-1 px-1 text-center font-black" title={r.recorded !== null ? `O primeiro movimento depois do fechamento gravou ${r.recorded} un` : undefined}>
                {r.qtyThen}{r.recorded !== null && <span className="ml-1 text-[8px]">≠ {r.recorded}</span>}
              </td>
              <td className="py-1 px-1 text-center text-slate-500">{r.deleted ? "—" : r.qtyNow}</td>
              {canSeeCost && <td className="py-1 px-1 text-right font-mono">{r.cost > 0 ? fmtMoney(r.cost) : <span className="italic text-slate-400">{r.deleted ? "—" : "sem custo"}</span>}</td>}
              {canSeeCost && <td className="py-1 px-1 text-right font-mono">{r.cost > 0 && r.qtyThen > 0 ? fmtMoney(r.qtyThen * r.cost) : "—"}</td>}
              <td className="py-1 px-1 text-right font-mono">{r.price > 0 && r.qtyThen > 0 ? fmtMoney(r.qtyThen * r.price) : "—"}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-slate-100 font-black border-t-2 border-slate-900">
            <td colSpan={4} className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">{products} produto(s)</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{data.units}</td>
            <td />
            {canSeeCost && <td />}
            {canSeeCost && <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(data.valueCost)}</td>}
            <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(data.valuePrice)}</td>
          </tr>
        </tfoot>
      </table>
      <div className="mt-2 space-y-0.5 text-[8px] font-semibold text-slate-500">
        <p>
          Saldo do dia = saldo de hoje menos tudo o que entrou e saiu depois (cada entrada, saída, transferência, ajuste e estorno fica gravado com a data).
          Produto excluído depois do fechamento volta pela conta dos movimentos, sem valor (o cadastro dele não existe mais).
          {canSeeCost ? " Custo e preço do cadastro de HOJE." : " Preço do cadastro de HOJE."}
        </p>
      </div>
    </>
  );
}

function ReversalCheckNote() {
  return (
    <div className="mb-2 text-[8px] font-bold text-amber-700 border border-amber-300 bg-amber-50 rounded px-2 py-1">
      ⚠ Não foi possível conferir estornos feitos depois deste mês: uma operação estornada mais tarde pode aparecer aqui como válida.
    </div>
  );
}

function SummaryCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-2.5">
      <div className="text-[8px] font-black uppercase tracking-wider text-slate-500">{label}</div>
      <div className="text-sm font-black font-mono text-slate-900 mt-0.5">{value}</div>
      {sub && <div className="text-[8px] font-semibold text-slate-400 mt-0.5">{sub}</div>}
    </div>
  );
}

function PerOperatorSection({ rows, month, truncated, canSeeCost }: {
  rows: { uid: string; name: string; entradas: number; saidas: number; entradasValor: number; saidasValor: number; movimentos: number; vendasValor: number }[];
  month: string; truncated?: boolean; canSeeCost: boolean;
}) {
  return (
    <>
      {truncated && <TruncatedNote />}
      <p className="text-[9px] font-semibold text-slate-500 mb-2">Um bloco por usuário/operador no mês {monthLabel(month)}. Movimento atribuído a quem abriu a operação: a venda de uma reserva conta para o vendedor que reservou, a baixa pela fila para quem pediu. Operações estornadas ficam fora.</p>
      <table className="w-full border-collapse text-[9px]">
        <thead>
          <tr className="bg-slate-900 text-white uppercase tracking-wider text-left">
            <th className="py-1 px-2">Usuário / operador</th>
            <th className="py-1 px-1 text-center">Movimentos</th>
            <th className="py-1 px-1 text-center">Entradas (un)</th>
            <th className="py-1 px-1 text-center">Saídas (un)</th>
            {/* Valor de entrada é custo de compra: só para quem vê custo. */}
            {canSeeCost && <th className="py-1 px-1 text-right">Valor entradas</th>}
            <th className="py-1 px-1 text-right">Valor saídas</th>
            <th className="py-1 px-1 text-right">Vendas (valor)</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={99} className="py-4 text-center text-slate-400 font-bold">Nenhuma movimentação no mês.</td></tr>
          ) : rows.map((r, i) => (
            <tr key={r.uid} className={i % 2 ? "bg-slate-50" : ""}>
              <td className="py-1 px-2 font-bold"><span className="inline-flex items-center gap-1"><User size={9} /> {r.name}</span></td>
              <td className="py-1 px-1 text-center">{r.movimentos}</td>
              <td className="py-1 px-1 text-center">{r.entradas}</td>
              <td className="py-1 px-1 text-center">{r.saidas}</td>
              {canSeeCost && <td className="py-1 px-1 text-right font-mono">{fmtMoney(r.entradasValor)}</td>}
              <td className="py-1 px-1 text-right font-mono">{fmtMoney(r.saidasValor)}</td>
              <td className="py-1 px-1 text-right font-mono font-black">{fmtMoney(r.vendasValor)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-slate-100 font-black border-t-2 border-slate-900">
            <td className="py-1.5 px-2 text-right uppercase tracking-wider text-[9px]">Total · {rows.length} usuário(s)</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{rows.reduce((a, r) => a + r.movimentos, 0)}</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{rows.reduce((a, r) => a + r.entradas, 0)}</td>
            <td className="py-1.5 px-1 text-center text-[8px]">{rows.reduce((a, r) => a + r.saidas, 0)}</td>
            {canSeeCost && <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(rows.reduce((a, r) => a + r.entradasValor, 0))}</td>}
            <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(rows.reduce((a, r) => a + r.saidasValor, 0))}</td>
            <td className="py-1.5 px-1 text-right font-mono text-[8px]">{fmtMoney(rows.reduce((a, r) => a + r.vendasValor, 0))}</td>
          </tr>
        </tfoot>
      </table>
    </>
  );
}

function TruncatedNote() {
  return (
    <div className="mb-2 text-[8px] font-bold text-amber-700 border border-amber-300 bg-amber-50 rounded px-2 py-1">
      ⚠ Há mais histórico no banco do que o carregado na tela: os totais cobrem só os movimentos carregados. Use "Carregar mais movimentos" antes de imprimir.
    </div>
  );
}
