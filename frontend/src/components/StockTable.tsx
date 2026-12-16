import React, { useState, useRef, useMemo, useDeferredValue } from "react";
import { StockItem, Company, UserRole, StockFlowPayload, StockFlowResult, StockExitOrigin, RestoreResult, ErpStockFile, ErpSyncResult, ErpSyncAction, MovementLog } from "../types";
import { activePromo, availableQuantity, DEFAULT_MIN_STOCK, formatBRL, isLowStock, matchesTireSize, parsePriceInput, reservedQuantityOf, saleCashPrice } from "../utils";
import { useToday } from "../hooks/useToday";
import { isErpSyncWrite } from "../utils/erpSync";
import type { ErpFiles } from "../erpFiles";
import StoreChip from "./StoreChip";
import PartiesManager from "./PartiesManager";
import OccurrencesManager from "./OccurrencesManager";
import { useParties } from "../hooks/useParties";
import ProductPhotosModal, { ProductPhotoThumb } from "./ProductPhotos";
import { canEditProductPhotos } from "../utils/productPhotos";
import ProductLineTabs, { usePersistentLineFilter } from "./ProductLineTabs";
import { TireSpecBadges, TruckPositionFilter, countByPosition, positionOf, type PositionFilter } from "./TireSpec";
import {
  DOT_OLD_MONTHS,
  DOT_WARN_MONTHS,
  detectLoadIndex,
  detectPlyRating,
  detectTruckPosition,
  detectTubeType,
  dotAgeLabel,
  dotAgeMonths,
  dotLabel,
  isTruckPosition,
  isTubeType,
  parseDotInput,
  positionLabel,
  TRUCK_POSITIONS,
  TUBE_TYPES,
  type TruckPosition,
  type TubeType
} from "../utils/tireSpec";
import { countByLine, detectProductLine, isProductLine, lineLabel, PRODUCT_LINES, productLineOf, type LineFilter, type ProductLine } from "../utils/productLine";
import { 
  Search, 
  Trash2, 
  Edit, 
  Plus, 
  X, 
  Activity, 
  TrendingUp, 
  TrendingDown, 
  Filter, 
  ShoppingBag, 
  Archive,
  RefreshCw,
  AlertTriangle,
  FileSpreadsheet,
  Loader2,
  Camera,
  Check,
  Lock,
  Info
} from "lucide-react";
import TireDetail from "./TireDetail";
import { isCostStaff } from "../utils/privateCosts";

interface StockTableProps {
  items: StockItem[];
  // O estoque de TODAS as lojas que a pessoa enxerga (a lista acima é só a da
  // loja dela, para o dono). Só a ficha do pneu usa: mostra o mesmo pneu nas
  // outras lojas. Ausente = só a lista acima.
  allItems?: StockItem[];
  // Movimentos já carregados na tela (mesma janela de Entradas e Saídas):
  // a tela Avarias e Garantias lê o lançamento deles daqui, sem nova busca.
  movements?: MovementLog[];
  movementsTruncated?: boolean;
  isAdmin: boolean;
  user: { uid: string; email: string; displayName: string; role: UserRole; companyId?: string; companyName?: string };
  companies: Company[];
  // `quantityDiff` e o DELTA (nunca o total: a quantidade absoluta enviada em
  // `updatedFields` e descartada por handleUpdateItem). `expectedQuantity` e o
  // saldo que a tela mostrava — so os caminhos de CONTAGEM mandam.
  onUpdateItem: (
    itemId: string,
    updatedFields: Partial<StockItem>,
    movementReason: string,
    quantityDiff?: number,
    extraMovementFields?: Record<string, any>,
    expectedQuantity?: number,
    exitOrigin?: StockExitOrigin
  ) => Promise<void>;
  onDeleteItem: (itemId: string) => Promise<void>;
  // Devolve o id do documento criado — é com ele que o aviso de "cadastrado"
  // oferece colocar as fotos do pneu na sequência.
  onAddItem: (itemData: Omit<StockItem, "id" | "userId" | "userEmail" | "createdAt" | "updatedAt">) => Promise<string | void>;
  // Omitting companyId wipes every company's stock — only used for the explicit
  // "todas as empresas" choice in the clear-stock modal below, never as a default.
  onClearStock?: (companyId?: string) => Promise<void>;
  // `dryRun` devolve o relatorio SEM gravar: e a previa que a pessoa confere
  // antes de confirmar. Restauracao e operacao de emergencia — quem executa
  // precisa ver o que vai acontecer antes que aconteca.
  onRestoreBackup?: (backupItems: any[], dryRun?: boolean) => Promise<RestoreResult>;
  // Sincroniza o estoque de uma loja com o relatório do ERP. `dryRun` devolve a
  // prévia sem gravar — ver handleSyncStoreStock no App e utils/erpSync.ts.
  onSyncStoreStock?: (company: Company, file: ErpStockFile, dryRun?: boolean) => Promise<ErpSyncResult>;
  // Grava uma operacao inteira (varios pneus) numa UNICA transacao. E por aqui
  // que a venda do balcao passa a sair: ver handleSaveCheckout abaixo.
  onRegisterFlow?: (payload: StockFlowPayload) => Promise<StockFlowResult>;
}

// O rótulo de cada botão depende de o arquivo do ERP trazer ou não a hora do
// relatório (com ela, sincroniza; sem ela, só cadastra o que falta). Os
// arquivos chegam por import() — ver erpFiles.ts —, então até lá o botão
// mostra só o nome da loja.
const erpButtonLabel = (file: ErpStockFile | undefined, store: string) =>
  file ? `${file.report ? "Sincronizar" : "Injetar"} Estoque ${store}` : `Estoque ${store}`;

const erpButtonTitle = (file: ErpStockFile | undefined, loadError: boolean) =>
  !file
    ? loadError
      ? "Não foi possível carregar o arquivo do ERP. Recarregue a página."
      : "Carregando o arquivo do ERP..."
    : file.report
    ? `Relatório ${file.report.system} de ${file.report.issuedAt} — ${file.report.products} produtos, ` +
      `${file.report.units} un. Mostra tudo o que vai mudar antes de gravar.`
    : `Arquivo sem a data do relatório: só cadastra os produtos que faltam e completa o custo de quem está sem custo (${file.items.length} no arquivo).`;

// Filtros da prévia da sincronização.
type ErpSyncFilter = "ALTERACOES" | "CONFERIR" | "SEM_MUDANCA" | "TUDO";

const ERP_SYNC_FILTERS: { key: ErpSyncFilter; label: string; actions: ErpSyncAction[] }[] = [
  { key: "ALTERACOES", label: "Alterações", actions: ["CRIAR", "ATUALIZAR", "ZERAR"] },
  { key: "CONFERIR", label: "Conferir", actions: ["CONFERIR", "IGNORAR"] },
  { key: "SEM_MUDANCA", label: "Sem mudança", actions: ["SEM_MUDANCA"] },
  { key: "TUDO", label: "Tudo", actions: ["CRIAR", "ATUALIZAR", "ZERAR", "CONFERIR", "IGNORAR", "SEM_MUDANCA"] }
];

const ERP_ACTION_STYLE: Record<ErpSyncAction, { label: string; className: string }> = {
  CRIAR: { label: "Novo", className: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  ATUALIZAR: { label: "Atualizar", className: "bg-blue-50 text-blue-700 border-blue-200" },
  ZERAR: { label: "Zerar", className: "bg-red-50 text-red-700 border-red-200" },
  SEM_MUDANCA: { label: "Sem mudança", className: "bg-slate-50 text-slate-500 border-slate-200" },
  CONFERIR: { label: "Conferir", className: "bg-amber-50 text-amber-800 border-amber-200" },
  IGNORAR: { label: "Ignorado", className: "bg-slate-100 text-slate-500 border-slate-200" }
};

// Sentinel value for the "wipe every company" option in the clear-stock modal —
// distinct from "" (which means "no company picked yet") so admins must make an
// explicit, deliberate choice instead of an empty selection defaulting to "all".
const CLEAR_ALL_COMPANIES = "__ALL_COMPANIES__";

// Quanto sobra da venda a vista depois de pagar o custo. Fica embaixo dos tres
// campos porque e ali que o erro aparece: custo digitado com uma casa a mais (ou
// preco de venda abaixo do custo) vira um numero visivelmente errado ANTES de
// alguem gravar. So aparece quando os dois valores existem — sem custo nao ha
// margem para mostrar, e um "0%" mudo seria pior que nada.
function MarginHint({ cost, cash }: { cost: string; cash: string }) {
  const costValue = parsePriceInput(cost);
  const cashValue = parsePriceInput(cash);
  if (costValue === null || cashValue === null || costValue <= 0 || cashValue <= 0) return null;

  const profit = cashValue - costValue;
  const marginPct = (profit / cashValue) * 100;
  const negative = profit < 0;

  return (
    <div
      className={`flex items-center justify-between px-3 py-2 rounded border text-[11px] font-bold ${
        negative
          ? "bg-red-50 border-red-200 text-red-700"
          : "bg-slate-50 border-slate-200 text-slate-700"
      }`}
    >
      <span className="uppercase tracking-wider text-[10px] font-black">
        {negative ? "Venda abaixo do custo" : "Lucro por unidade (à vista)"}
      </span>
      <span className={negative ? "text-red-700" : "text-emerald-700"}>
        {formatBRL(profit)} · {marginPct.toFixed(1).replace(".", ",")}%
      </span>
    </div>
  );
}

// ── Prévia da sincronização com o ERP ──────────────────────────────
// Nada é gravado aqui. A tela mostra, produto a produto, o que entra, o que
// muda de saldo ou preço, o que zera e o que precisa de conferência — tudo
// calculado contra o estoque do servidor — e só o botão de confirmar grava.
function ErpSyncPreviewModal({
  result,
  companyName,
  filter,
  onFilter,
  busy,
  onCancel,
  onConfirm
}: {
  result: ErpSyncResult;
  companyName: string;
  filter: ErpSyncFilter;
  onFilter: (f: ErpSyncFilter) => void;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const report = result.report;
  const changes = result.created + result.updated + result.zeroed;
  const active = ERP_SYNC_FILTERS.find(f => f.key === filter) || ERP_SYNC_FILTERS[0];

  const view = useMemo(() => {
    const sum = (action: ErpSyncAction, pick: (i: ErpSyncResult["items"][number]) => number) =>
      result.items.filter(i => i.action === action).reduce((acc, i) => acc + pick(i), 0);
    return {
      rows: result.items.filter(i => active.actions.includes(i.action)),
      counts: Object.fromEntries(
        ERP_SYNC_FILTERS.map(f => [f.key, result.items.filter(i => f.actions.includes(i.action)).length])
      ) as Record<ErpSyncFilter, number>,
      unitsIn: sum("CRIAR", i => i.targetQuantity ?? 0),
      unitsZeroed: sum("ZERAR", i => i.currentQuantity ?? 0),
      quantityUpdates: result.items.filter(i => i.action === "ATUALIZAR" && i.quantityChanged).length
    };
  }, [result, active]);

  const ageDays = report ? Math.floor((Date.now() - Date.parse(report.issuedAtISO)) / 86400000) : 0;
  const filtersText = report?.filters
    ? Object.entries(report.filters).map(([k, v]) => `${k}: ${v}`).join(" · ")
    : "";

  const cards: { label: string; value: string; hint: string; className: string }[] = [
    { label: "Novos", value: String(result.created), hint: `+${view.unitsIn} un`, className: "border-emerald-200 bg-emerald-50 text-emerald-800" },
    { label: "Saldo muda", value: String(view.quantityUpdates), hint: "produtos", className: "border-blue-200 bg-blue-50 text-blue-800" },
    { label: "Zerados", value: String(result.zeroed), hint: `−${view.unitsZeroed} un`, className: "border-red-200 bg-red-50 text-red-800" },
    { label: "Preço muda", value: String(result.priceChanges), hint: result.costChanges > 0 ? `${result.costChanges} com custo` : "produtos", className: "border-indigo-200 bg-indigo-50 text-indigo-800" },
    { label: "Conferir", value: String(result.review + result.skipped), hint: "não serão mexidos", className: "border-amber-200 bg-amber-50 text-amber-800" },
    { label: "Saldo da loja", value: `${result.unitsBefore} → ${result.unitsAfter}`, hint: "un", className: "border-slate-200 bg-slate-50 text-slate-800" }
  ];

  const warnings: string[] = [];
  if (result.movedAfterReport > 0) {
    warnings.push(
      `${result.movedAfterReport} produto(s) foram movimentados no sistema depois da emissão do relatório. ` +
      `O saldo deles é o do ERP somado a essas movimentações (coluna "Após rel.").`
    );
  }
  if (report && ageDays >= 2) {
    warnings.push(
      `Este relatório tem ${ageDays} dias. O que o sistema movimentou desde então é somado, mas o que foi ` +
      `lançado só no ERP depois da emissão não aparece aqui — o ideal é um relatório tirado hoje.`
    );
  }
  if (result.mode === "SINCRONIZAR" && report && !report.complete) {
    warnings.push(
      `O relatório não cobre a loja inteira (${filtersText || "filtros não informados"}): produtos que não ` +
      `vieram nele NÃO serão zerados.`
    );
  }
  if (result.mode === "SO_CADASTRAR" && result.productsBefore > 0) {
    warnings.push(
      `Esta loja já tem ${result.productsBefore} produto(s) (${result.unitsBefore} un). Se esse cadastro veio ` +
      `de uma carga anterior deste mesmo estoque com outros códigos, cadastrar por cima dobra o estoque — ` +
      `confira os "possíveis duplicados" na lista.`
    );
  }
  if (result.costChanges > 0) {
    warnings.push(report?.replaceCost
      ? `${result.costChanges} produto(s) terão o CUSTO SUBSTITUÍDO pelo do ERP (o custo que estava na loja é trocado).`
      : `${result.costChanges} produto(s) estavam sem custo e recebem o custo do ERP. Custo já preenchido na ` +
        `loja não é alterado.`);
  }

  return (
    <div className="fixed inset-0 z-60 bg-slate-900/70 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 shrink-0">
          <h3 className="text-sm font-black text-slate-900 uppercase tracking-wide">
            {result.mode === "SINCRONIZAR" ? "Sincronizar estoque com o ERP" : "Cadastrar estoque do ERP"} — {companyName}
          </h3>
          <p className="text-[11px] font-bold text-slate-500 mt-1">
            {report ? (
              <>
                Relatório {report.system} de <span className="text-slate-800">{report.issuedAt}</span> ·{" "}
                {report.products} produtos · {report.units} un
                {report.footerVerified ? " · conferido com o rodapé do PDF" : ""}.
              </>
            ) : (
              <>Arquivo sem a data do relatório: só os produtos que faltam serão cadastrados — saldo e preço do que já existe não mudam; o custo só é preenchido em quem está sem custo.</>
            )}{" "}
            Nada foi gravado ainda.
          </p>
        </div>

        {/* Corpo. No celular ele rola inteiro: os cartões saem da frente e a
            lista ganha a tela. Do sm para cima só a lista rola, com o
            cabeçalho da tabela fixo. */}
        <div className="flex-1 min-h-0 overflow-y-auto sm:overflow-hidden sm:flex sm:flex-col">
          <div className="px-5 py-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 border-b border-slate-100 sm:shrink-0">
            {cards.map(card => (
              <div key={card.label} className={`rounded-xl border px-3 py-2 ${card.className}`}>
                <span className="block text-[9px] font-black uppercase tracking-widest opacity-80">{card.label}</span>
                <span className="block text-base font-black font-mono">{card.value}</span>
                <span className="block text-[9px] font-bold opacity-70">{card.hint}</span>
              </div>
            ))}
          </div>

          {warnings.length > 0 && (
            <div className="px-5 pt-3 space-y-1.5 sm:shrink-0">
              {warnings.map(w => (
                <div key={w} className="flex gap-2 items-start rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[10px] font-bold text-amber-800">
                  <AlertTriangle size={13} className="shrink-0 mt-px" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          <div className="px-5 py-2 flex flex-wrap gap-1.5 sm:shrink-0">
            {ERP_SYNC_FILTERS.map(f => (
              <button
                key={f.key}
                type="button"
                onClick={() => onFilter(f.key)}
                className={`px-2.5 py-1 rounded-lg border text-[10px] font-black uppercase tracking-wider cursor-pointer transition-colors ${
                  f.key === filter
                    ? "bg-slate-900 border-slate-900 text-white"
                    : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                }`}
              >
                {f.label} <span className="font-mono">{view.counts[f.key]}</span>
              </button>
            ))}
          </div>

          <div className="overflow-x-auto sm:flex-1 sm:min-h-0 sm:overflow-auto px-5 pb-3">
            {view.rows.length === 0 ? (
              <p className="py-8 text-center text-[11px] font-bold text-slate-400">Nada nesta lista.</p>
            ) : (
              <table className="w-full text-[11px] min-w-[780px]">
                <thead className="sticky top-0 bg-white">
                  <tr className="text-[9px] uppercase tracking-widest text-slate-400 font-black border-b border-slate-200 whitespace-nowrap">
                    <th className="text-left py-2">Código</th>
                    <th className="text-left py-2">Produto</th>
                    <th className="text-right py-2 pl-3">Hoje</th>
                    <th className="text-right py-2 pl-3">ERP</th>
                    <th className="text-right py-2 pl-3" title="Movimentado no sistema depois da emissão do relatório">Após rel.</th>
                    <th className="text-right py-2 pl-3">Fica</th>
                    <th className="text-right py-2 pl-3">À vista</th>
                    <th className="text-right py-2 pl-3" title="Custo do ERP, só para quem ainda está sem custo">Custo</th>
                    <th className="text-left py-2 pl-3">O que acontece</th>
                  </tr>
                </thead>
                <tbody>
                  {view.rows.map((it, idx) => {
                    const price = it.priceAfter ?? it.priceBefore;
                    return (
                      <tr key={`${it.sku}-${idx}`} className="border-b border-slate-50 align-top">
                        <td className="py-1.5 pr-2 font-mono font-bold text-slate-900 whitespace-nowrap">{it.sku}</td>
                        <td className="py-1.5 pr-2 font-semibold text-slate-700 max-w-[260px]">{it.label || "—"}</td>
                        <td className="py-1.5 pl-3 text-right font-mono font-bold text-slate-600">{it.currentQuantity ?? "—"}</td>
                        <td className="py-1.5 pl-3 text-right font-mono font-bold text-slate-600">{it.reportQuantity ?? "—"}</td>
                        <td className="py-1.5 pl-3 text-right font-mono font-bold text-slate-500">
                          {it.movedAfterReport > 0 ? `+${it.movedAfterReport}` : it.movedAfterReport < 0 ? `−${-it.movedAfterReport}` : ""}
                        </td>
                        <td className={`py-1.5 pl-3 text-right font-mono font-black ${it.quantityChanged ? "text-slate-900" : "text-slate-400"}`}>
                          {it.targetQuantity ?? "—"}
                        </td>
                        <td className="py-1.5 pl-3 text-right font-mono font-bold whitespace-nowrap">
                          {it.priceChanged && it.priceBefore && it.priceAfter ? (
                            <>
                              <span className="text-slate-400 line-through mr-1">{formatBRL(it.priceBefore.cash)}</span>
                              <span className="text-indigo-700">{formatBRL(it.priceAfter.cash)}</span>
                            </>
                          ) : (
                            <span className="text-slate-500">{price ? formatBRL(price.cash) : "—"}</span>
                          )}
                        </td>
                        <td className="py-1.5 pl-3 text-right font-mono font-bold whitespace-nowrap">
                          {it.costChanged ? (
                            <>
                              <span className="text-slate-400 line-through mr-1">
                                {it.costBefore ? formatBRL(it.costBefore) : "—"}
                              </span>
                              <span className="text-emerald-700">{formatBRL(it.costAfter ?? 0)}</span>
                            </>
                          ) : (
                            <span className="text-slate-500">{it.costAfter ? formatBRL(it.costAfter) : "—"}</span>
                          )}
                        </td>
                        <td className="py-1.5 pl-3">
                          <span className={`inline-block px-1.5 py-0.5 rounded border text-[9px] font-black uppercase tracking-wider ${ERP_ACTION_STYLE[it.action].className}`}>
                            {ERP_ACTION_STYLE[it.action].label}
                          </span>
                          {it.notes.map(note => (
                            <span key={note} className="block mt-0.5 text-[10px] font-bold text-amber-700 leading-snug">{note}</span>
                          ))}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>

        <div className="px-5 py-4 border-t border-slate-100 flex flex-wrap gap-2 justify-end items-center shrink-0">
          <span className="text-[10px] font-bold text-slate-500 mr-auto max-w-md">
            Nos produtos que já existem mudam só saldo e preço — e o custo é preenchido apenas em quem está sem
            custo; custo digitado na loja não é alterado. Marca, modelo, medida e foto ficam como estão. Reserva
            nunca é solta. Cada alteração fica na Auditoria como "Ajuste", com o saldo de antes e o de depois.
          </span>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="px-4 py-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 text-[11px] font-black uppercase tracking-wider cursor-pointer transition-colors disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={busy || changes === 0}
            onClick={onConfirm}
            className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gold-600 hover:bg-gold-700 disabled:opacity-50 text-white text-[11px] font-black uppercase tracking-wider cursor-pointer transition-colors"
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
            {changes === 0 ? "Nada a aplicar" : `Aplicar ${changes} ${changes === 1 ? "alteração" : "alterações"}`}
          </button>
        </div>
      </div>
    </div>
  );
}

// Resultado, depois de gravado.
function ErpSyncDoneModal({ result, onClose }: { result: ErpSyncResult; onClose: () => void }) {
  const writes = result.items.filter(i => isErpSyncWrite(i.action)).length;
  return (
    <div className="fixed inset-0 z-60 bg-slate-900/70 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl w-full max-w-md p-5 space-y-3">
        <h3 className="text-sm font-black text-slate-900 uppercase tracking-wide">
          {result.mode === "SINCRONIZAR" ? "Sincronização concluída" : "Carga concluída"} — {result.companyName}
        </h3>
        <p className="text-[12px] font-bold text-slate-600">
          {result.created} produto(s) novo(s), {result.updated} atualizado(s), {result.zeroed} zerado(s)
          {result.costChanges > 0 ? ` · ${result.costChanges} com custo preenchido` : ""}
          {result.review + result.skipped > 0 ? ` · ${result.review + result.skipped} para conferir` : ""}.
          {" "}Saldo da loja: {result.unitsBefore} → {result.unitsAfter} un.
        </p>
        {result.conflicts.length > 0 && (
          <p className="text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            {result.conflicts.length} produto(s) mudaram de saldo durante a gravação e ficaram de fora
            ({result.conflicts.slice(0, 5).join(", ")}{result.conflicts.length > 5 ? "…" : ""}). Clique em
            sincronizar de novo para terminar — o que já foi aplicado não se repete.
          </p>
        )}
        <p className="text-[11px] font-bold text-slate-500">
          {writes > 0
            ? <>Cada alteração ficou registrada na Auditoria com o saldo de antes e o de depois (código <span className="font-mono text-slate-700">{result.syncId}</span>).</>
            : "Nada precisou ser alterado."}
        </p>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-slate-900 text-white text-[11px] font-black uppercase tracking-wider cursor-pointer"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}

export default function StockTable({
  items,
  allItems,
  movements = [],
  movementsTruncated = false,
  isAdmin, 
  user, 
  companies, 
  onUpdateItem, 
  onDeleteItem, 
  onAddItem,
  onClearStock,
  onRestoreBackup,
  onSyncStoreStock,
  onRegisterFlow
}: StockTableProps) {
  // Filtering & Search
  const [searchTerm, setSearchTerm] = useState("");
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const today = useToday();
  const [searchId, setSearchId] = useState(""); // Dedicated magnifying glass ID search
  const deferredSearchId = useDeferredValue(searchId);
  const [selectedBrand, setSelectedBrand] = useState("");
  const [selectedSize, setSelectedSize] = useState("");
  // "noprice": com saldo e sem preço à vista — aparece sem valor no catálogo e
  // a venda só passa com o preço digitado na hora (Venda por R$ 0,00 é recusada).
  const [stockFilter, setStockFilter] = useState<"all" | "low" | "normal" | "noprice">("all");
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(15);
  const [selectedCompanyId, setSelectedCompanyId] = useState("");
  const [formCompanyId, setFormCompanyId] = useState("");

  // Modals & Sliders
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingItem, setEditingItem] = useState<StockItem | null>(null);
  
  // Checkout Modal (Saída de Estoque)
  const [showCheckoutModal, setShowCheckoutModal] = useState(false);
  const [checkoutSearch, setCheckoutSearch] = useState("");
  const [checkoutSelectedItemId, setCheckoutSelectedItemId] = useState("");
  const [checkoutQuantityStr, setCheckoutQuantityStr] = useState<string>("");
  const [checkoutItems, setCheckoutItems] = useState<{
    id: string;
    quantity: number;
    priceUnit: number;
    itemRef: StockItem;
  }[]>([]);
  const [checkoutReason, setCheckoutReason] = useState("Venda");

  // Form Fields (Add/Edit)
  const [formSku, setFormSku] = useState("");
  const [formBrand, setFormBrand] = useState("");
  const [formModel, setFormModel] = useState("");
  const [formSize, setFormSize] = useState("");
  const [formQuantity, setFormQuantity] = useState(0);
  // Texto, não número: o campo precisa aceitar a vírgula dos centavos enquanto
  // a pessoa digita. Guardar `number` obrigava `type="number"`, que descarta a
  // vírgula e devolve string vazia — e o `parseFloat(...) || 0` que havia aqui
  // mandava ZERO para o banco. Ver parsePriceInput em utils.
  const [formPriceCash, setFormPriceCash] = useState("");
  const [formPriceInstallment, setFormPriceInstallment] = useState("");
  // Custo de compra. Fica em branco de proposito no cadastro: um valor sugerido
  // aqui seria gravado como verdade por quem so passou o olho, e custo chutado
  // e pior do que custo em branco.
  const [formPriceCost, setFormPriceCost] = useState("");

  // Confirmação do que FOI GRAVADO, mostrada fora do modal (que fecha no
  // sucesso). Sem ela, "salvou" e "não salvou" são visualmente idênticos: o
  // modal some nos dois casos e resta olhar a linha da tabela e confiar.
  const [savedMsg, setSavedMsg] = useState("");
  // Pneu recém-cadastrado: o aviso de sucesso ganha o botão "Colocar fotos".
  const [savedPhotoItemId, setSavedPhotoItemId] = useState<string | null>(null);
  const [formNotes, setFormNotes] = useState("");
  const [formDescription, setFormDescription] = useState("");
  // Linha escolhida na ficha ("" = automática, pela medida) e estoque mínimo
  // ("" = o padrão). Texto, e não número, pelo mesmo motivo dos preços: o campo
  // em branco tem significado próprio.
  const [formLine, setFormLine] = useState<ProductLine | "">("");
  const [formMinStock, setFormMinStock] = useState("");
  // Ficha do pneu de carga e DOT. Vazio = o que o sistema lê da descrição.
  const [formPosition, setFormPosition] = useState<TruckPosition | "">("");
  const [formPly, setFormPly] = useState("");
  const [formLoadIndex, setFormLoadIndex] = useState("");
  const [formTube, setFormTube] = useState<TubeType | "">("");
  const [formDot, setFormDot] = useState("");
  // Dados da compra (pneu de carga): pedido ou NF, fornecedor e observação.
  const [formPurchaseDoc, setFormPurchaseDoc] = useState("");
  const [formSupplier, setFormSupplier] = useState("");
  const [formPurchaseNote, setFormPurchaseNote] = useState("");
  const [movementReason, setMovementReason] = useState("");

  // Aba de linha (Passeio, Carga...), guardada no aparelho.
  const [lineFilter, setLineFilter] = usePersistentLineFilter("cadastros");
  // Posição (só na aba Carga): direcional, tração... ou "sem posição".
  const [positionFilter, setPositionFilter] = useState<PositionFilter>("ALL");

  // Produtos ou Fornecedores/Clientes: Cadastros e Ajustes abriga os dois.
  // Produtos é a tela de sempre; a outra é o cadastro salvo de quem fornece
  // e de quem compra (components/PartiesManager.tsx), sem sair desta aba.
  const [cadastroSection, setCadastroSection] = useState<"produtos" | "partes" | "ocorrencias">("produtos");
  const parties = useParties(user);
  // Fornecedores já escritos no campo de compra dos pneus — oferecidos no
  // cadastro para o nome digitado uma vez não se perder nem mudar de grafia.
  const historySupplierNames = useMemo(
    () => Array.from(new Set(items.map(item => (item.supplier || "").trim()).filter(Boolean))),
    [items]
  );

  // Janela de fotos aberta. Guarda o ID e não o objeto: o documento da lista
  // é atualizado em tempo real, e a janela tem que enxergar a versão de agora.
  const [photoItemId, setPhotoItemId] = useState<string | null>(null);
  // A ficha do pneu pode abrir as fotos do mesmo pneu em OUTRA loja (só ver).
  const photoItem = photoItemId
    ? items.find(i => i.id === photoItemId) || (allItems || []).find(i => i.id === photoItemId) || null
    : null;
  // Ficha do pneu aberta: o documento clicado (procurado a cada render).
  const [detailId, setDetailId] = useState<string | null>(null);
  // A ficha aberta na versão de agora: a contagem de fotos muda com a ficha
  // aberta, porque a janela de fotos grava na hora.
  const liveEditingItem = editingItem ? items.find(i => i.id === editingItem.id) || editingItem : null;

  // Ficha do pneu digitada → campos do produto. Texto = a mensagem de erro.
  // Em branco grava vazio/0, que as telas leem como "usar o que está escrito
  // na descrição" — por isso nada aqui é obrigatório.
  const parseTireSpecForm = ():
    | { truckPosition: TruckPosition | ""; plyRating: number; loadIndex: string; tubeType: TubeType | ""; dot: string[] }
    | string => {
    const plyRaw = formPly.trim();
    const plyRating = plyRaw === "" ? 0 : Number(plyRaw);
    if (!Number.isInteger(plyRating) || (plyRaw !== "" && (plyRating < 4 || plyRating > 30))) {
      return "Lonas: use um número inteiro de 4 a 30 (ex.: 16), ou deixe em branco.";
    }
    const loadIndex = formLoadIndex.trim().toUpperCase().replace(/\s+/g, "");
    if (loadIndex && !/^\d{2,3}(\/\d{2,3})?[A-Z]?$/.test(loadIndex)) {
      return "Índice de carga: use o formato da lateral do pneu, como 149/146L ou 135/133J.";
    }
    const { codes, invalid } = parseDotInput(formDot);
    if (invalid.length) {
      return `DOT inválido: ${invalid.join(", ")}. Use os 4 números da lateral do pneu (semana e ano), como 2125 = semana 21 de 2025.`;
    }
    return { truckPosition: formPosition, plyRating, loadIndex, tubeType: formTube, dot: codes };
  };

  // ── Dados da compra: pedido ou NF, fornecedor e observação ──
  // Pedido da loja de carga (Itabuna Pneus): todo pneu de carga entra com a
  // nota na mão. Sempre à vista, em todo cadastro: no começo o bloco só
  // aparecia com uma medida de carga digitada, e quem abria o formulário achava
  // que os campos não existiam. Não são obrigatórios: o estoque antigo
  // cadastrado do zero nem sempre tem a nota.
  const renderPurchaseFields = (mode: "add" | "edit") => {
    const inputClass =
      "w-full px-3 py-2 border border-amber-200 rounded text-xs outline-none focus:ring-1 focus:ring-amber-500 bg-white text-slate-900";
    return (
      <div className="rounded border border-amber-200 bg-amber-50/60 p-2.5 space-y-2">
        <p className="text-[11px] font-black uppercase tracking-wide text-amber-800">
          Dados da compra <span className="font-bold normal-case tracking-normal text-amber-700/80">(opcional)</span>
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Nº do pedido ou NF</label>
            <input
              type="text"
              placeholder="Ex: NF 12345 ou Pedido 778"
              value={formPurchaseDoc}
              onChange={(e) => setFormPurchaseDoc(e.target.value)}
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Fornecedor</label>
            <input
              type="text"
              placeholder="Ex: distribuidora ou fábrica"
              value={formSupplier}
              onChange={(e) => setFormSupplier(e.target.value)}
              list="cadastro-fornecedores"
              className={inputClass}
            />
          </div>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Observação</label>
          <textarea
            rows={2}
            placeholder="Ex: carcaça para recapar, DOT conferido na chegada, veio pela transportadora X"
            value={formPurchaseNote}
            onChange={(e) => setFormPurchaseNote(e.target.value)}
            className={inputClass}
          />
        </div>
        <p className="text-[10px] font-semibold text-amber-800/80 leading-snug">
          {mode === "add"
            ? "Ficam no cadastro do pneu e na entrada do histórico (Entradas e Saídas)."
            : "Ficam no cadastro do pneu. Se o saldo aumentar nesta edição, vão também para a entrada no histórico."}
        </p>
      </div>
    );
  };

  // Ficha do pneu de carga (só quando a linha é Carga) e DOT (qualquer pneu).
  // Cada campo mostra, como "Automático", o que o sistema leu da descrição —
  // a pessoa só preenche o que estiver errado ou faltando.
  const renderTireSpecFields = () => {
    const line = formLine || detectProductLine({ size: formSize, brand: formBrand, model: formModel, description: formDescription });
    if (line === "ACESSORIO") return null;
    const text = `${formModel} ${formDescription}`;
    const autoPosition = detectTruckPosition(text, formBrand);
    const autoPly = detectPlyRating(text);
    const autoIndex = detectLoadIndex(text);
    const autoTube = detectTubeType(formSize, text);
    const dotPreview = parseDotInput(formDot);
    const fieldClass =
      "w-full px-3 py-2 border border-slate-200 rounded text-xs font-semibold outline-none focus:ring-1 focus:ring-blue-500 bg-white text-slate-900";

    return (
      <div className="space-y-3">
        {line === "CARGA" && (
          <div className="rounded-lg border border-sky-200 bg-sky-50/50 p-3 space-y-3">
            <p className="text-[10px] font-black uppercase tracking-widest text-sky-800">Ficha do pneu de carga</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Posição</label>
                <select value={formPosition} onChange={(e) => setFormPosition(e.target.value as TruckPosition | "")} className={`${fieldClass} cursor-pointer`}>
                  <option value="">Automática ({autoPosition ? positionLabel(autoPosition) : "não identificada"})</option>
                  {TRUCK_POSITIONS.map(p => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Câmara</label>
                <select value={formTube} onChange={(e) => setFormTube(e.target.value as TubeType | "")} className={`${fieldClass} cursor-pointer`}>
                  <option value="">Automática ({autoTube ? TUBE_TYPES.find(t => t.id === autoTube)!.label : "não identificada"})</option>
                  {TUBE_TYPES.map(t => (
                    <option key={t.id} value={t.id}>{t.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Lonas</label>
                <input
                  type="number"
                  min={4}
                  max={30}
                  step={1}
                  inputMode="numeric"
                  placeholder={autoPly ? `${autoPly} (lido da descrição)` : "Ex.: 16"}
                  value={formPly}
                  onChange={(e) => setFormPly(e.target.value)}
                  className={`${fieldClass} text-center`}
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Índice de carga</label>
                <input
                  type="text"
                  placeholder={autoIndex ? `${autoIndex} (lido da descrição)` : "Ex.: 149/146L"}
                  value={formLoadIndex}
                  onChange={(e) => setFormLoadIndex(e.target.value)}
                  className={`${fieldClass} font-mono uppercase`}
                />
              </div>
            </div>
            <p className="text-[10px] text-slate-500 leading-snug">
              Em branco, vale o que está escrito na descrição (ex.: "DIR", "TRA", "16PR"). Preencha só o que estiver errado ou faltando.
            </p>
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">DOT (semana e ano de fabricação)</label>
          <input
            type="text"
            inputMode="numeric"
            placeholder="Ex.: 2125 — vários lotes: 2125, 3424"
            value={formDot}
            onChange={(e) => setFormDot(e.target.value)}
            className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-mono font-bold outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
          />
          {(dotPreview.codes.length > 0 || dotPreview.invalid.length > 0) && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {dotPreview.codes.map(code => {
                const months = dotAgeMonths(code);
                const tone =
                  months >= DOT_OLD_MONTHS
                    ? "border-red-300 bg-red-50 text-red-700"
                    : months >= DOT_WARN_MONTHS
                    ? "border-amber-300 bg-amber-50 text-amber-800"
                    : "border-emerald-200 bg-emerald-50 text-emerald-800";
                return (
                  <span key={code} className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-bold ${tone}`}>
                    {code}: {dotLabel(code)} · {dotAgeLabel(code)}
                    {months >= DOT_OLD_MONTHS ? " · antigo" : ""}
                  </span>
                );
              })}
              {dotPreview.invalid.map(bad => (
                <span key={`bad-${bad}`} className="inline-flex items-center rounded border border-red-300 bg-red-50 px-1.5 py-0.5 text-[10px] font-bold text-red-700">
                  {bad}: inválido
                </span>
              ))}
            </div>
          )}
          <p className="mt-0.5 text-[10px] text-slate-400 leading-tight">
            Os 4 números depois de "DOT" na lateral do pneu: 2125 = semana 21 de 2025. Vários lotes: separe por vírgula.
          </p>
        </div>
      </div>
    );
  };

  // Estoque mínimo digitado: em branco = padrão (grava 0); inválido = null.
  const parseMinStock = (): number | null => {
    const raw = formMinStock.trim();
    if (raw === "") return 0;
    const value = Number(raw);
    return Number.isInteger(value) && value >= 0 && value <= 999 ? value : null;
  };

  // Linha e estoque mínimo: o mesmo bloco no cadastro e na ficha. A opção
  // "Automática" mostra a linha que o sistema descobriu pela medida — é o que
  // vale enquanto ninguém escolher outra.
  const renderLineAndMinStock = () => {
    const detected = detectProductLine({ size: formSize, brand: formBrand, model: formModel, description: formDescription });
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Linha</label>
          <select
            value={formLine}
            onChange={(e) => setFormLine(e.target.value as ProductLine | "")}
            className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-semibold outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900 cursor-pointer"
          >
            <option value="">Automática ({lineLabel(detected)})</option>
            {PRODUCT_LINES.map(line => (
              <option key={line.id} value={line.id}>{line.label}</option>
            ))}
          </select>
          <p className="mt-0.5 text-[10px] text-slate-400 leading-tight">A aba em que o produto aparece.</p>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Estoque mínimo</label>
          <input
            type="number"
            min={0}
            max={999}
            step={1}
            inputMode="numeric"
            placeholder={`${DEFAULT_MIN_STOCK} (padrão)`}
            value={formMinStock}
            onChange={(e) => setFormMinStock(e.target.value)}
            className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-bold text-center outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
          />
          <p className="mt-0.5 text-[10px] text-slate-400 leading-tight">Avisa quando o saldo chegar nele.</p>
        </div>
      </div>
    );
  };
  
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  // Batch Clear & Restore States
  const [showClearConfirmModal, setShowClearConfirmModal] = useState(false);
  const [clearConfirmText, setClearConfirmText] = useState("");
  const [clearTargetCompanyId, setClearTargetCompanyId] = useState(""); // which company's stock to wipe (admin picks; alimentador is always their own)
  const [showBackupRestoreModal, setShowBackupRestoreModal] = useState(false);

  // Barcode Scanner Modal states
  const [showScannerModal, setShowScannerModal] = useState(false);
  const [scannerLoading, setScannerLoading] = useState(false);
  const [scannerError, setScannerError] = useState("");
  const [html5QrCodeInstance, setHtml5QrCodeInstance] = useState<any>(null);

  // Checkout client info & Receipt states
  const [checkoutClientName, setCheckoutClientName] = useState("");
  const [checkoutClientDoc, setCheckoutClientDoc] = useState("");
  const [checkoutClientVehicle, setCheckoutClientVehicle] = useState("");
  const [lastSaleReceipt, setLastSaleReceipt] = useState<any | null>(null);

  // Previa da restauracao: o que SERIA feito, antes de qualquer escrita.
  const [restorePreview, setRestorePreview] = useState<{ result: RestoreResult; items: any[] } | null>(null);
  const [restoreDone, setRestoreDone] = useState<RestoreResult | null>(null);

  const [isInjecting, setIsInjecting] = useState(false);

  // ── Estoque de uma loja a partir do arquivo do ERP ─────────────────
  //
  // Histórico: eram quatro funções quase idênticas que cadastravam o arquivo
  // INTEIRO a cada clique — clique duplo dobrava o estoque. Viraram uma função
  // idempotente que pulava todo código já existente. Isso resolvia a primeira
  // carga, mas um relatório ATUALIZADO não mudava nada do que já estava lá.
  //
  // AGORA o botão abre uma PRÉVIA calculada contra o estoque do servidor: o que
  // entra, o que muda de saldo ou preço, o que zera e o que precisa de
  // conferência — e só grava depois da confirmação. Com arquivo no formato
  // novo (com a hora do relatório) é uma sincronização; com arquivo antigo, só
  // cadastra o que falta, como antes. A conta está em utils/erpSync.ts.
  //
  // Clicar de novo é sempre seguro: o que já foi aplicado não se repete.
  //
  // O ref segura o clique duplo: as duas chamadas aconteceriam antes de o
  // estado `isInjecting` re-renderizar o botão como desabilitado.
  const injectingRef = useRef(false);

  // Arquivos do ERP: ~250 kB de JSON que só o administrador usa. Pedidos em
  // segundo plano, depois que a tela já abriu — e nunca para os outros papéis.
  const [erpFiles, setErpFiles] = useState<ErpFiles | null>(null);
  const [erpFilesError, setErpFilesError] = useState(false);
  React.useEffect(() => {
    if (user.role !== "admin") return;
    let alive = true;
    import("../erpFiles")
      .then(m => { if (alive) setErpFiles(m.ERP_FILES); })
      .catch(err => {
        console.error("Erro ao carregar os arquivos do ERP:", err);
        if (alive) setErpFilesError(true);
      });
    return () => { alive = false; };
  }, [user.role]);

  const [erpSync, setErpSync] = useState<{ company: Company; file: ErpStockFile; result: ErpSyncResult } | null>(null);
  const [erpSyncDone, setErpSyncDone] = useState<ErpSyncResult | null>(null);
  const [erpSyncFilter, setErpSyncFilter] = useState<ErpSyncFilter>("ALTERACOES");

  const openErpSync = async (
    label: string,
    matchesCompany: (upperName: string) => boolean,
    file: ErpStockFile | undefined
  ) => {
    if (injectingRef.current || !onSyncStoreStock || !file) return;

    // Sem os espaços: o relatório do ERP chama a loja de "CENTRAL AUTO CAR" e
    // o cadastro pode ter qualquer uma das duas grafias. Com o espaço no meio,
    // "AUTOCAR" não casava e o botão dizia que a empresa não existe.
    const company = companies.find(c => matchesCompany(c.name.toUpperCase().replace(/\s+/g, "")));
    if (!company) {
      alert(
        `Não encontrei a empresa ${label} no cadastro. Crie a empresa primeiro (coluna nova no ` +
        `Estoque Unificado) — sem ela, os pneus iriam para a empresa errada.`
      );
      return;
    }

    injectingRef.current = true;
    setIsInjecting(true);
    try {
      const result = await onSyncStoreStock(company, file, true);
      setErpSyncFilter(result.created + result.updated + result.zeroed > 0 ? "ALTERACOES" : "TUDO");
      setErpSync({ company, file, result });
    } catch (err: any) {
      alert(err?.message || "Não foi possível calcular a prévia da sincronização.");
    } finally {
      injectingRef.current = false;
      setIsInjecting(false);
    }
  };

  const confirmErpSync = async () => {
    if (!erpSync || !onSyncStoreStock || injectingRef.current) return;
    injectingRef.current = true;
    setIsInjecting(true);
    try {
      // A gravação refaz a conta com o estoque lido de novo do servidor.
      const done = await onSyncStoreStock(erpSync.company, erpSync.file, false);
      setErpSync(null);
      setErpSyncDone(done);
    } catch (err: any) {
      alert(
        `A sincronização parou: ${err?.message || err}\n\n` +
        `O que já foi gravado ficou. Clique de novo para terminar — o que já foi aplicado não se repete.`
      );
    } finally {
      injectingRef.current = false;
      setIsInjecting(false);
    }
  };

  const handleInjectSajEstoque = () =>
    openErpSync("SAJ", n => n.includes("SAJ"), erpFiles?.saj);

  const handleInjectAutocarEstoque = () =>
    openErpSync("Central Autocar", n => n.includes("AUTOCAR"), erpFiles?.autocar);

  const handleInjectValencaEstoque = () =>
    openErpSync("Valença", n => n.includes("VALENÇA") || n.includes("VALENCA"), erpFiles?.valenca);

  const handleInjectCentralAutocenterEstoque = () =>
    openErpSync("Central Autocenter", n => n.includes("AUTOCENTER"), erpFiles?.centralAutocenter);

  // Itabuna Pneus: relatório de estoque do ERP (saldo, preço e custo) embutido
  // em erpFiles.itabuna — o botão sincroniza a loja com ele.
  const handleInjectItabunaEstoque = () =>
    openErpSync("Itabuna Pneus", n => n.includes("ITABUNA"), erpFiles?.itabuna);

  // Helper to open print window for thermal receipt
  const handlePrintReceipt = (receipt: any) => {
    const printWindow = window.open("", "_blank");
    if (!printWindow) return;
    
    printWindow.document.write(`
      <html>
        <head>
          <title>Recibo - Central Estoque</title>
          <style>
            @media print {
              body { margin: 0; padding: 10px; font-family: monospace; font-size: 12px; line-height: 1.4; color: #000; }
            }
            body { max-width: 300px; margin: auto; padding: 20px; font-family: monospace; font-size: 12px; line-height: 1.4; color: #333; }
            .header { text-align: center; margin-bottom: 15px; border-bottom: 1px dashed #ccc; padding-bottom: 10px; }
            .company { font-weight: bold; font-size: 14px; }
            .title { text-transform: uppercase; font-weight: bold; margin-top: 5px; }
            .divider { border-top: 1px dashed #ccc; margin: 10px 0; }
            .item-row { display: flex; justify-content: space-between; }
            .total-row { display: flex; justify-content: space-between; font-weight: bold; font-size: 13px; margin-top: 5px; }
            .footer { text-align: center; margin-top: 20px; font-size: 10px; color: #666; border-top: 1px dashed #ccc; padding-top: 10px; }
            .btn-print { display: block; width: 100%; padding: 8px; background: #000; color: #fff; border: none; font-weight: bold; text-align: center; cursor: pointer; margin-top: 15px; text-transform: uppercase; }
            @media print {
              .btn-print { display: none; }
            }
          </style>
        </head>
        <body>
          <div class="header">
            <div class="company">\${receipt.companyName.toUpperCase()}</div>
            <div class="title">Comprovante de Saída</div>
            <div>Data: \${receipt.date}</div>
            <div>Op: \${receipt.userName}</div>
          </div>
          
          <div style="margin-bottom: 10px;"><strong>ITENS:</strong></div>
          \${receipt.items?.map((item: any) => \`
            <div style="margin-bottom: 8px;">
              [\${item.sku}] \${item.brand} \${item.model} (Medida: \${item.size})<br/>
              <div class="item-row" style="margin-top: 2px;">
                <span>\${item.quantity} un x R$ \${item.priceUnit.toFixed(2).replace(".", ",")}</span>
                <span>R$ \${item.total.toFixed(2).replace(".", ",")}</span>
              </div>
            </div>
          \`).join('')}
          <div class="divider"></div>
          <div class="total-row">
            <span>TOTAL GERAL:</span>
            <span>R$ \${receipt.totalAmount?.toFixed(2).replace(".", ",")}</span>
          </div>
          
          <div class="divider"></div>
          
          <div>
            <strong>CLIENTE:</strong><br/>
            Nome: \${receipt.clientName || "Não informado"}<br/>
            CPF/CNPJ: \${receipt.clientDoc || "Não informado"}<br/>
            Placa: \${receipt.clientVehicle || "Não informado"}
          </div>
          
          <div class="footer">
            Obrigado pela preferência!<br/>
            Central Estoque - Auditoria Garantida
          </div>
          
          <button class="btn-print" onclick="window.print()">Imprimir Recibo</button>
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  // Helper to load html5-qrcode dynamically from CDN
  const loadHtml5Qrcode = (): Promise<any> => {
    return new Promise((resolve, reject) => {
      if ((window as any).Html5Qrcode) {
        resolve((window as any).Html5Qrcode);
        return;
      }
      const script = document.createElement("script");
      script.src = "https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js";
      script.onload = () => {
        resolve((window as any).Html5Qrcode);
      };
      script.onerror = (e) => reject(new Error("Falha ao carregar o scanner de câmera. Verifique sua conexão."));
      document.body.appendChild(script);
    });
  };

  const handleOpenScanner = async () => {
    setShowScannerModal(true);
    setScannerLoading(true);
    setScannerError("");
    try {
      const Html5Qrcode = await loadHtml5Qrcode();
      setTimeout(() => {
        try {
          const qrCode = new Html5Qrcode("scanner-reader");
          setHtml5QrCodeInstance(qrCode);
          
          qrCode.start(
            { facingMode: "environment" },
            {
              fps: 10,
              qrbox: (width: number, height: number) => {
                const size = Math.min(width, height) * 0.7;
                return { width: size, height: size };
              }
            },
            (decodedText: string) => {
              setSearchId(decodedText.trim().toUpperCase());
              try {
                const context = new (window.AudioContext || (window as any).webkitAudioContext)();
                const osc = context.createOscillator();
                const gain = context.createGain();
                osc.type = "sine";
                osc.frequency.setValueAtTime(1000, context.currentTime);
                gain.gain.setValueAtTime(0.1, context.currentTime);
                osc.connect(gain);
                gain.connect(context.destination);
                osc.start();
                osc.stop(context.currentTime + 0.15);
              } catch (soundErr) {}
              
              qrCode.stop().then(() => {
                setShowScannerModal(false);
                setHtml5QrCodeInstance(null);
              }).catch(() => {
                setShowScannerModal(false);
                setHtml5QrCodeInstance(null);
              });
            },
            () => {}
          ).then(() => {
            setScannerLoading(false);
          }).catch((err: any) => {
            console.error("Camera error:", err);
            setScannerError("Permissão de câmera negada ou nenhuma câmera disponível.");
            setScannerLoading(false);
          });
        } catch (initErr: any) {
          setScannerError("Erro ao inicializar câmera: " + initErr.message);
          setScannerLoading(false);
        }
      }, 300);
    } catch (err: any) {
      setScannerError(err.message || "Erro de conexão.");
      setScannerLoading(false);
    }
  };

  const handleCloseScanner = async () => {
    if (html5QrCodeInstance) {
      try {
        await html5QrCodeInstance.stop();
      } catch (e) {}
    }
    setHtml5QrCodeInstance(null);
    setShowScannerModal(false);
  };

  // Marcas e medidas oferecidas nos filtros: só as da aba aberta — na aba
  // Carga, a lista de medidas é de caminhão, não as 300 medidas de carro.
  // O tipo vai na variável: o projeto não tem @types/react, e o useMemo
  // devolve `any` — sem a anotação, a lista de marcas abaixo perdia o tipo.
  const lineScopedItems: StockItem[] = useMemo(
    () => (lineFilter === "ALL" ? items : items.filter(item => productLineOf(item) === lineFilter)),
    [items, lineFilter]
  );

  // Unique Brands in existing stock for filters
  const availableBrands = useMemo(() => {
    const list = lineScopedItems.map(item => item.brand.trim());
    return Array.from(new Set(list)).filter(b => b.length > 0).sort();
  }, [lineScopedItems]);

  // Unique Sizes in existing stock for filters
  const availableSizes = useMemo(() => {
    const list = lineScopedItems.map(item => item.size.trim());
    return Array.from(new Set(list)).filter(s => s.length > 0).sort();
  }, [lineScopedItems]);

  // Combined Filtering (tudo, menos a aba de linha — ela vem logo abaixo,
  // separada, porque as abas contam a partir desta lista)
  const searchFilteredItems = useMemo(() => {
    const searchLower = deferredSearchTerm.trim().toLowerCase();
    const idLower = deferredSearchId.trim().toLowerCase();

    return items.filter(item => {
      // 1. Text Search (Brand, Model, Size, Description)
      const matchesSearchText = searchLower === "" || 
        item.brand.toLowerCase().includes(searchLower) ||
        item.model.toLowerCase().includes(searchLower) ||
        item.size.toLowerCase().includes(searchLower) ||
        matchesTireSize(item.size, searchLower) ||
        (item.description && item.description.toLowerCase().includes(searchLower)) ||
        // Dados da compra: achar o pneu pela nota/pedido ou pelo fornecedor.
        (item.purchaseDoc || "").toLowerCase().includes(searchLower) ||
        (item.supplier || "").toLowerCase().includes(searchLower) ||
        item.userEmail.toLowerCase().includes(searchLower);

      // 2. ID / SKU Search (Magnifier Dedicated Search)
      const matchesIdSearch = idLower === "" || 
        item.sku.toLowerCase().includes(idLower) ||
        item.id.toLowerCase().includes(idLower);

      // 3. Brand Filter
      const matchesBrand = selectedBrand === "" || item.brand === selectedBrand;

      // 4. Size Filter
      const matchesSize = selectedSize === "" || item.size === selectedSize;

      // 5. Alerta de reposição: no estoque mínimo do produto ou abaixo
      const matchesStock = stockFilter === "all" ||
        (stockFilter === "low" && isLowStock(item, item.quantity)) ||
        (stockFilter === "normal" && !isLowStock(item, item.quantity)) ||
        (stockFilter === "noprice" && item.quantity > 0 && !((item.priceCash || item.price) > 0));

      // 6. Company Filter
      const matchesCompany = selectedCompanyId === "" || item.companyId === selectedCompanyId;

      return matchesSearchText && matchesIdSearch && matchesBrand && matchesSize && matchesStock && matchesCompany;
    });
  }, [items, deferredSearchTerm, deferredSearchId, selectedBrand, selectedSize, stockFilter, selectedCompanyId]);

  const lineCounts: Record<LineFilter, number> = useMemo(
    () => countByLine<StockItem>(searchFilteredItems, productLineOf),
    [searchFilteredItems]
  );

  const lineFilteredItems: StockItem[] = useMemo(
    () => (lineFilter === "ALL" ? searchFilteredItems : searchFilteredItems.filter(item => productLineOf(item) === lineFilter)),
    [searchFilteredItems, lineFilter]
  );

  // Na aba Carga, o filtro de posição conta dentro do que a aba mostra.
  const positionCounts: Record<PositionFilter, number> = useMemo(
    () => countByPosition<StockItem>(lineFilteredItems, positionOf),
    [lineFilteredItems]
  );

  const filteredItems: StockItem[] = useMemo(
    () =>
      lineFilter === "CARGA" && positionFilter !== "ALL"
        ? lineFilteredItems.filter(item => positionOf(item) === positionFilter)
        : lineFilteredItems,
    [lineFilteredItems, lineFilter, positionFilter]
  );

  // Reset pagination to page 1 when filters change
  React.useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, searchId, selectedBrand, selectedSize, stockFilter, selectedCompanyId, lineFilter, positionFilter]);

  // Stats calculation
  const totalValue = useMemo(() => {
    return filteredItems.reduce((acc, item) => acc + (item.quantity * (item.priceCash || item.price || 0)), 0);
  }, [filteredItems]);

  const totalQuantity = useMemo(() => {
    return filteredItems.reduce((acc, item) => acc + item.quantity, 0);
  }, [filteredItems]);

  // Com saldo e sem preço, na aba aberta. O botão do filtro só aparece com algum.
  const noPriceCount = useMemo(
    () => lineScopedItems.filter(item => item.quantity > 0 && !((item.priceCash || item.price) > 0)).length,
    [lineScopedItems]
  );

  const lowStockCount = useMemo(() => {
    return filteredItems.filter(item => isLowStock(item, item.quantity)).length;
  }, [filteredItems]);

  // Paginated Items
  const paginatedItems = useMemo(() => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    return filteredItems.slice(startIndex, startIndex + itemsPerPage);
  }, [filteredItems, currentPage, itemsPerPage]);

  const totalPages = useMemo(() => {
    return Math.max(1, Math.ceil(filteredItems.length / itemsPerPage));
  }, [filteredItems, itemsPerPage]);

  // Export to CSV Function
  const exportToCSV = () => {
    if (filteredItems.length === 0) return;

    const headers = ["SKU", "Marca", "Modelo", "Medida", "Quantidade", "Preco de Custo", "Preco a Vista", "Preco a Prazo", "Empresa", "Anotacoes", "Descricao"];
    const rows = filteredItems.map(item => [
      item.sku,
      item.brand,
      item.model,
      item.size,
      item.quantity,
      item.costPrice || 0,
      item.priceCash || item.price || 0,
      item.priceInstallment || item.price || 0,
      item.companyName || "N/A",
      item.notes || "",
      item.description || ""
    ]);

    const csvContent = [
      headers.join(";"),
      ...rows.map(row => row.map(val => {
        const strVal = String(val).replace(/"/g, '""');
        return `"${strVal}"`;
      }).join(";"))
    ].join("\n");

    const blob = new Blob(["\ufeff" + csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `estoque_filtrado_${new Date().toISOString().slice(0,10)}.csv`);
    link.style.visibility = "hidden";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Open Edit Modals
  const handleOpenEdit = (item: StockItem) => {
    setSavedMsg("");
    setSavedPhotoItemId(null);
    setEditingItem(item);
    setFormSku(item.sku);
    setFormBrand(item.brand);
    setFormModel(item.model);
    setFormSize(item.size);
    setFormQuantity(item.quantity);
    setFormPriceCash(String(item.priceCash || item.price || 0).replace(".", ","));
    setFormPriceInstallment(String(item.priceInstallment || item.price || 0).replace(".", ","));
    // Custo ausente/zero volta como campo VAZIO, nao como "0,00": o pneu antigo
    // que nunca teve custo informado precisa parecer pendente, e nao custar zero.
    setFormPriceCost(Number(item.costPrice) > 0 ? String(item.costPrice).replace(".", ",") : "");
    setFormNotes(item.notes);
    setFormDescription(item.description || "");
    setFormLine(isProductLine(item.line) ? item.line : "");
    setFormMinStock(Number(item.minStock) > 0 ? String(item.minStock) : "");
    setFormPosition(isTruckPosition(item.truckPosition) ? item.truckPosition : "");
    setFormPly(Number(item.plyRating) > 0 ? String(item.plyRating) : "");
    setFormLoadIndex(item.loadIndex || "");
    setFormTube(isTubeType(item.tubeType) ? item.tubeType : "");
    setFormDot((item.dot || []).join(", "));
    setFormPurchaseDoc(item.purchaseDoc || "");
    setFormSupplier(item.supplier || "");
    setFormPurchaseNote(item.purchaseNote || "");
    setFormCompanyId(item.companyId || "");
    setMovementReason("Geral / Ajuste de cadastro");
    setShowEditModal(true);
    setErrorMsg("");
  };

  const handleOpenAdd = () => {
    // Generate automatic suggestive SKU
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    setFormSku(`PNEU-${randomSuffix}`);
    setFormBrand("");
    setFormModel("");
    setFormSize("");
    setFormQuantity(4);
    setFormPriceCash("399,00");
    setFormPriceInstallment("420,00");
    setFormPriceCost("");
    setFormNotes("");
    setFormDescription("");
    setFormPurchaseDoc("");
    setFormSupplier("");
    setFormPurchaseNote("");
    // Cadastrando com a aba Carga aberta, o produto novo já nasce em Carga.
    setFormLine(lineFilter === "ALL" ? "" : lineFilter);
    setFormMinStock("");
    // Cadastrando com o filtro "Tração" ligado, a posição já vem marcada.
    setFormPosition(lineFilter === "CARGA" && isTruckPosition(positionFilter) ? positionFilter : "");
    setFormPly("");
    setFormLoadIndex("");
    setFormTube("");
    setFormDot("");
    setFormCompanyId(user.companyId || "");
    setShowAddModal(true);
    setErrorMsg("");
  };

  const handleSaveAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formSku || !formBrand || !formModel || !formSize) {
      setErrorMsg("Por favor, preencha todos os campos obrigatórios.");
      return;
    }

    let matchedCompId = formCompanyId || user.companyId || "";
    let matchedCompName = "";
    if (matchedCompId) {
      const match = companies.find(c => c.id === matchedCompId);
      if (match) matchedCompName = match.name;
    }

    const priceCash = parsePriceInput(formPriceCash);
    const priceInstallment = parsePriceInput(formPriceInstallment);
    if (priceCash === null || priceInstallment === null) {
      setErrorMsg("Confira os preços: use apenas números, com vírgula nos centavos (ex: 375,50).");
      return;
    }
    // A prazo nunca é mais barato que à vista. Em 25/11/2026 havia um pneu com
    // à vista R$ 631 e a prazo R$ 357 — erro de digitação que vendia barato.
    if (priceInstallment > 0 && priceCash > 0 && priceInstallment < priceCash) {
      setErrorMsg("O preço a prazo está menor que o à vista. Confira os dois valores antes de gravar.");
      return;
    }

    // O custo e OBRIGATORIO no cadastro. Depois que o pneu entra na prateleira
    // ninguem volta para preencher, e um estoque sem custo nao responde quanto
    // dinheiro esta parado nem quanto se ganha na venda. E a unica hora em que
    // quem cadastra tem a nota do fornecedor na mao.
    const costPrice = parsePriceInput(formPriceCost);
    if (costPrice === null) {
      setErrorMsg("Informe o preço de custo (quanto a loja pagou neste produto). Ex: 289,90.");
      return;
    }

    const minStock = parseMinStock();
    if (minStock === null) {
      setErrorMsg(`Estoque mínimo: use um número inteiro de 0 a 999 (em branco = ${DEFAULT_MIN_STOCK}).`);
      return;
    }

    const tireSpec = parseTireSpecForm();
    if (typeof tireSpec === "string") {
      setErrorMsg(tireSpec);
      return;
    }

    setSubmitting(true);
    setErrorMsg("");

    try {
      const newId = await onAddItem({
        sku: formSku,
        brand: formBrand,
        model: formModel,
        size: formSize,
        quantity: Number(formQuantity),
        price: priceCash,
        priceCash,
        priceInstallment,
        costPrice,
        notes: formNotes,
        description: formDescription,
        imageUrl: "",
        line: formLine,
        minStock,
        ...tireSpec,
        purchaseDoc: formPurchaseDoc.trim(),
        supplier: formSupplier.trim(),
        purchaseNote: formPurchaseNote.trim(),
        companyId: matchedCompId,
        companyName: matchedCompName
      });
      setShowAddModal(false);
      // A foto entra logo depois do cadastro: o pneu precisa existir no banco
      // para a foto ter a quem pertencer. O aviso oferece o atalho.
      const canPhotograph = !!newId && canEditProductPhotos(user, { companyId: matchedCompId });
      setSavedPhotoItemId(canPhotograph ? newId || null : null);
      setSavedMsg(
        `${formBrand} ${formModel} (${formSize}) cadastrado — ${Number(formQuantity)} un.` +
          (canPhotograph ? " Quer colocar as fotos do pneu agora?" : "")
      );
    } catch (err: any) {
      setErrorMsg(err.message || "Erro ao adicionar produto.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;
    if (!formBrand || !formModel || !formSize) {
      setErrorMsg("Marcas, Modelos e Medidas são campos obrigatórios.");
      return;
    }

    let matchedCompId = formCompanyId || editingItem.companyId || user.companyId || "";
    let matchedCompName = "";
    if (matchedCompId) {
      const match = companies.find(c => c.id === matchedCompId);
      if (match) matchedCompName = match.name;
    }

    const priceCash = parsePriceInput(formPriceCash);
    const priceInstallment = parsePriceInput(formPriceInstallment);
    if (priceCash === null || priceInstallment === null) {
      setErrorMsg("Confira os preços: use apenas números, com vírgula nos centavos (ex: 375,50).");
      return;
    }
    // A prazo nunca é mais barato que à vista. Em 25/11/2026 havia um pneu com
    // à vista R$ 631 e a prazo R$ 357 — erro de digitação que vendia barato.
    if (priceInstallment > 0 && priceCash > 0 && priceInstallment < priceCash) {
      setErrorMsg("O preço a prazo está menor que o à vista. Confira os dois valores antes de gravar.");
      return;
    }

    // Na EDICAO o custo pode ficar em branco — e o que permite corrigir a nota
    // ou a prateleira de um pneu antigo sem ter que inventar um custo que
    // ninguem sabe. Branco grava 0, que as telas leem como "nao informado";
    // texto invalido continua sendo erro.
    const costRaw = formPriceCost.trim();
    const costPrice = costRaw === "" ? 0 : parsePriceInput(costRaw);
    if (costPrice === null) {
      setErrorMsg("Confira o preço de custo: use apenas números, com vírgula nos centavos (ex: 289,90).");
      return;
    }

    const minStock = parseMinStock();
    if (minStock === null) {
      setErrorMsg(`Estoque mínimo: use um número inteiro de 0 a 999 (em branco = ${DEFAULT_MIN_STOCK}).`);
      return;
    }

    const tireSpec = parseTireSpecForm();
    if (typeof tireSpec === "string") {
      setErrorMsg(tireSpec);
      return;
    }

    setSubmitting(true);
    setErrorMsg("");

    try {
      const updatedFields: Partial<StockItem> = {
        sku: formSku,
        brand: formBrand,
        model: formModel,
        size: formSize,
        quantity: Number(formQuantity),
        price: priceCash,
        priceCash,
        priceInstallment,
        costPrice,
        notes: formNotes,
        description: formDescription,
        // Sem imageUrl: a imagem do pneu agora é a FOTO, que tem janela própria
        // e grava na hora. Regravar aqui o link que estava na tela quando a
        // ficha abriu desfaria o que a janela de fotos fez nesse meio-tempo.
        line: formLine,
        minStock,
        ...tireSpec,
        companyId: matchedCompId,
        companyName: matchedCompName
      };

      // Dados da compra: só gravados quando mudaram — editar um pneu de passeio
      // não deve espalhar três campos vazios pelo cadastro dele.
      const purchase = {
        purchaseDoc: formPurchaseDoc.trim(),
        supplier: formSupplier.trim(),
        purchaseNote: formPurchaseNote.trim()
      };
      const purchaseChanged =
        purchase.purchaseDoc !== (editingItem.purchaseDoc || "") ||
        purchase.supplier !== (editingItem.supplier || "") ||
        purchase.purchaseNote !== (editingItem.purchaseNote || "");
      if (purchaseChanged) Object.assign(updatedFields, purchase);

      // CONTAGEM, nao delta: a pessoa digitou um total olhando para o saldo que
      // a tela mostrava. `editingItem.quantity` vai como `expectedQuantity` para
      // a transacao conferir — se alguem vendeu enquanto este formulario estava
      // aberto, a gravacao e recusada com o numero novo em vez de apagar a venda.
      const quantityDiff = Number(formQuantity) - editingItem.quantity;
      // Saldo que AUMENTOU com dados de compra informados: é uma entrada, e o
      // pedido/NF, o fornecedor e a observação vão para ela no histórico.
      const entryFields =
        quantityDiff > 0 && purchaseChanged
          ? Object.fromEntries(
              Object.entries({
                docNumber: purchase.purchaseDoc,
                partyName: purchase.supplier,
                observation: purchase.purchaseNote
              }).filter(([, value]) => value)
            )
          : undefined;
      await onUpdateItem(
        editingItem.id,
        updatedFields,
        movementReason || "Edição de cadastro",
        quantityDiff,
        entryFields,
        editingItem.quantity
      );
      setShowEditModal(false);
      setSavedPhotoItemId(null);
      // Se a quantidade DIMINUIU, ela não foi gravada: virou um pedido. Dizer
      // "gravado, 5 un" seria mentira — o cadastro mudou, o saldo não.
      setSavedMsg(
        quantityDiff < 0
          ? `Cadastro de ${formBrand} ${formModel} (${formSize}) gravado. A redução de ` +
            `${Math.abs(quantityDiff)} un virou um PEDIDO DE BAIXA: o saldo continua ` +
            `${editingItem.quantity} un e as unidades ficaram reservadas até o dono da loja ou um ` +
            `administrador aprovar, na aba "Aprovar Baixas".`
          : `${formBrand} ${formModel} (${formSize}) gravado — custo ${costPrice > 0 ? formatBRL(costPrice) : "não informado"}, ` +
            `à vista ${formatBRL(priceCash)}, a prazo ${formatBRL(priceInstallment)}, ${Number(formQuantity)} un.`
      );
    } catch (err: any) {
      setErrorMsg(err.message || "Erro ao atualizar dados.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenCheckout = (preselectedItem?: StockItem) => {
    setErrorMsg("");
    setCheckoutSearch("");
    setCheckoutSelectedItemId("");
    setCheckoutQuantityStr("");
    setCheckoutItems([]);
    setCheckoutReason("Venda");
    setCheckoutClientName("");
    setCheckoutClientDoc("");
    setCheckoutClientVehicle("");
    if (preselectedItem) {
      setCheckoutSelectedItemId(preselectedItem.id);
      setCheckoutQuantityStr("1");
    }
    setShowCheckoutModal(true);
  };

  const handleAddCheckoutItem = () => {
    if (!checkoutSelectedItemId) {
      setErrorMsg("Selecione um item para adicionar.");
      return;
    }
    const qty = parseInt(checkoutQuantityStr, 10);
    if (isNaN(qty) || qty <= 0) {
      setErrorMsg("Quantidade inválida.");
      return;
    }
    const item = items.find(i => i.id === checkoutSelectedItemId);
    if (!item) {
      setErrorMsg("Item não encontrado.");
      return;
    }
    // Uma saída é de UMA loja: o pedido de baixa leva a loja do pneu.
    const otherStore = checkoutItems.find(ci => (ci.itemRef.companyId || "") !== (item.companyId || ""));
    if (otherStore) {
      setErrorMsg(
        `Este pneu é da ${storeNameOf(item)}, e a lista já tem pneus da ${storeNameOf(otherStore.itemRef)}. ` +
        `Uma saída é de uma loja só — confirme esta e faça outra para a ${storeNameOf(item)}.`
      );
      return;
    }
    const free = availableQuantity(item);
    const reserved = reservedQuantityOf(item);
    if (qty > free) {
      setErrorMsg(
        `Quantidade insuficiente em estoque. Disponível para baixa: ${free}` +
        (reserved > 0 ? ` (${reserved} un reservadas para clientes ou transferências).` : ".")
      );
      return;
    }
    if (checkoutItems.some(i => i.id === item.id)) {
      setErrorMsg("Este item já foi adicionado à lista.");
      return;
    }
    
    setCheckoutItems(prev => [...prev, {
      id: item.id,
      quantity: qty,
      priceUnit: saleCashPrice(item, today),
      itemRef: item
    }]);
    
    setCheckoutSelectedItemId("");
    setCheckoutQuantityStr("");
    setCheckoutSearch("");
    setErrorMsg("");
  };

  // Um caminho só para os dois botões de restauração (cópia do navegador e
  // arquivo .json): calcula a prévia e abre a tela de conferência. Nada é
  // gravado aqui — quem grava é o botão de confirmar da prévia.
  const openRestorePreview = async (items: any[]) => {
    if (!onRestoreBackup) return;
    setSubmitting(true);
    try {
      const result = await onRestoreBackup(items, true);
      setRestorePreview({ result, items });
    } catch (err: any) {
      alert(err?.message || "Não foi possível ler este backup.");
    } finally {
      setSubmitting(false);
    }
  };

  const confirmRestore = async () => {
    if (!onRestoreBackup || !restorePreview) return;
    setSubmitting(true);
    try {
      const done = await onRestoreBackup(restorePreview.items, false);
      setRestorePreview(null);
      setRestoreDone(done);
      setShowBackupRestoreModal(false);
    } catch (err: any) {
      alert(err?.message || "Erro ao restaurar o backup.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoveCheckoutItem = (id: string) => {
    setCheckoutItems(prev => prev.filter(i => i.id !== id));
  };

  // ── VENDA DO BALCAO: uma operacao, uma transacao ───────────────────
  // ANTES: um laco `for (...) await onUpdateItem(...)`, uma gravacao por pneu.
  // Duas falhas moravam aqui.
  //
  // A primeira: o saldo novo saia de `checkoutItem.itemRef` — a copia do produto
  // guardada quando o item foi ADICIONADO a lista. Uma venda que ficasse cinco
  // minutos aberta enquanto o cliente decidia gravava por cima de tudo que
  // tivesse acontecido com aquele pneu nesse intervalo.
  //
  // A segunda: o laco nao era atomico. Se o terceiro pneu falhasse (rede,
  // permissao, saldo), os dois primeiros JA tinham sido baixados, mas a tela
  // mostrava erro e nao emitia recibo. O vendedor refazia a venda inteira e os
  // dois primeiros saiam de novo — quatro unidades para uma venda de tres.
  //
  // AGORA a lista inteira vai numa chamada so para `onRegisterFlow`, que le
  // todos os saldos, valida todos e so entao escreve — tudo ou nada. E o mesmo
  // caminho do modulo Entrada e Saida, entao a venda do balcao passa a aparecer
  // no historico com operationId, e pode ser estornada como qualquer outra.
  const handleSaveCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (checkoutItems.length === 0) {
      setErrorMsg("Adicione pelo menos um item à lista.");
      return;
    }
    if (!onRegisterFlow) {
      setErrorMsg("Seu perfil não tem permissão para dar baixa no estoque.");
      return;
    }
    // Venda por R$ 0,00 (pneu cadastrado sem preço) entraria no faturamento
    // valendo zero — mesma regra de Entradas e Saídas.
    if (checkoutReason === "Venda") {
      const unpriced = checkoutItems.filter(ci => !(Number(ci.priceUnit) > 0));
      if (unpriced.length) {
        setErrorMsg(
          `Informe o preço de venda de: ${unpriced.map(ci => `${ci.itemRef.size} ${ci.itemRef.brand}`.trim()).join(", ")} ` +
          `(está R$ 0,00 — o pneu não tem preço no cadastro).`
        );
        return;
      }
    }

    setSubmitting(true);
    setErrorMsg("");

    try {
      const reason = checkoutReason.trim() || "Saída / Baixa manual";
      const isSale = checkoutReason === "Venda";

      const result = await onRegisterFlow({
        type: "SAIDA",
        reason,
        items: checkoutItems.map(ci => ({
          stockItemId: ci.id,
          quantity: ci.quantity,
          unitPrice: ci.priceUnit
        })),
        partyName: isSale ? checkoutClientName.trim() : "",
        partyDoc: isSale ? checkoutClientDoc.trim() : "",
        vehiclePlate: isSale ? checkoutClientVehicle.trim().toUpperCase() : "",
        observation: ""
      });

      // O recibo passa a ser montado com o que o SERVIDOR gravou — sku, medida e
      // saldo vem da leitura feita dentro da transacao, nao da copia da tela.
      const receiptData = {
        pendingApproval: !!result.pendingApproval,
        items: result.items.map(i => ({
          sku: i.sku,
          brand: i.brand,
          model: i.model,
          size: i.size,
          quantity: i.quantity,
          priceUnit: i.unitPrice,
          total: i.totalAmount
        })),
        totalAmount: result.totalAmount,
        clientName: checkoutClientName.trim(),
        clientDoc: checkoutClientDoc.trim(),
        clientVehicle: checkoutClientVehicle.trim().toUpperCase(),
        companyName: result.companyName || user.companyName || "Central Estoque",
        userName: user.displayName,
        date: result.date
      };

      setLastSaleReceipt(receiptData);
      setShowCheckoutModal(false);
      setCheckoutItems([]);
      setCheckoutReason("Venda");
    } catch (err: any) {
      setErrorMsg(err.message || "Erro ao dar baixa nos itens.");
    } finally {
      setSubmitting(false);
    }
  };

  // ── Saída com pneus de mais de uma loja na lista ─────────────────
  // Para quem enxerga várias lojas, a lista desta saída mistura todas — e não
  // dizia de qual loja era cada pneu. Com o mesmo código em duas lojas (o
  // PNEU-8669, cadastrado na Central Autocar E na Central Autocenter em
  // 20/10), as linhas eram idênticas. Ver components/StoreChip.tsx.
  const checkoutMultiStore = useMemo(() => new Set(items.map(i => i.companyId || "")).size > 1, [items]);
  const storeNameOf = (item: StockItem) =>
    item.companyName || companies.find(c => c.id === item.companyId)?.name || "Sem loja";
  const isOwnStoreItem = (item: StockItem) => !!user.companyId && item.companyId === user.companyId;
  const storesBySku = useMemo(() => {
    const map = new Map<string, Set<string>>();
    items.forEach(item => {
      const key = (item.sku || "").trim().toUpperCase();
      if (!key) return;
      if (!map.has(key)) map.set(key, new Set());
      map.get(key)!.add(item.companyId || "");
    });
    return map;
  }, [items]);
  const storeCountOf = (item: StockItem) => storesBySku.get((item.sku || "").trim().toUpperCase())?.size || 1;

  const checkoutStockOptions = useMemo(() => {
    const lower = checkoutSearch.toLowerCase();
    return items
      // Pneu totalmente reservado para uma transferência não pode ser vendido.
      .filter(item => availableQuantity(item) > 0)
      .filter(item =>
        !lower ||
        item.sku.toLowerCase().includes(lower) ||
        item.brand.toLowerCase().includes(lower) ||
        item.model.toLowerCase().includes(lower) ||
        item.size.toLowerCase().includes(lower) ||
        matchesTireSize(item.size, lower)
      )
      // Mesmo código em duas lojas: a do usuário primeiro, depois pelo nome.
      .sort((a, b) =>
        a.sku.localeCompare(b.sku) ||
        (isOwnStoreItem(a) ? 0 : 1) - (isOwnStoreItem(b) ? 0 : 1) ||
        storeNameOf(a).localeCompare(storeNameOf(b))
      )
      .slice(0, 60);
  }, [items, checkoutSearch, companies, user.companyId]);

  const checkoutSelectedItemRef = items.find(i => i.id === checkoutSelectedItemId) || null;

  // Troca Produtos <-> Fornecedores/Clientes no alto de Cadastros e Ajustes.
  // O cadastro salvo mora na própria assinatura (useParties): trocar de
  // seção não desmonta a tela de produtos nem perde o que foi digitado nela.
  const sectionToggle = (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => setCadastroSection("produtos")}
        className={`px-4 py-2 rounded-xl border text-xs font-black uppercase tracking-wider cursor-pointer transition-all ${
          cadastroSection === "produtos"
            ? "bg-slate-900 border-slate-900 text-white shadow-md"
            : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
        }`}
      >
        Produtos
      </button>
      <button
        type="button"
        onClick={() => setCadastroSection("partes")}
        className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border text-xs font-black uppercase tracking-wider cursor-pointer transition-all ${
          cadastroSection === "partes"
            ? "bg-slate-900 border-slate-900 text-white shadow-md"
            : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
        }`}
      >
        Fornecedores e Clientes
        <span className={`font-mono ${cadastroSection === "partes" ? "text-gold-400" : "text-slate-400"}`}>
          {parties.suppliers.filter(p => p.active !== false).length + parties.customers.filter(p => p.active !== false).length}
        </span>
      </button>
      <button
        type="button"
        onClick={() => setCadastroSection("ocorrencias")}
        className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border text-xs font-black uppercase tracking-wider cursor-pointer transition-all ${
          cadastroSection === "ocorrencias"
            ? "bg-slate-900 border-slate-900 text-white shadow-md"
            : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
        }`}
      >
        Avarias e Garantias
        <span className={`font-mono ${cadastroSection === "ocorrencias" ? "text-gold-400" : "text-slate-400"}`}>
          {movements.filter(m => m.damageType || m.operationReason === "Perda / Avaria" || m.warrantyProtocol || m.operationReason === "Garantia / Troca" || m.operationReason === "Retorno de garantia").length}
        </span>
      </button>
      <span className="text-[10px] font-bold text-slate-400">
        Cadastros salvos no banco — continuam aqui ao fechar o sistema.
      </span>
    </div>
  );

  // Autocomplete dos campos de texto livre que já existiam (fornecedor na
  // compra, cliente na saída): sugere os cadastrados da loja, mas texto
  // livre continua aceito — cadastrar é o caminho para o nome parar de ser
  // redigitado, não uma trava nova.
  const supplierOptions = parties.suppliers.filter(
    p => p.active !== false && (!formCompanyId || p.companyId === formCompanyId)
  );
  const checkoutCompanyId = checkoutItems[0]?.itemRef.companyId || user.companyId || "";
  const customerOptions = parties.customers.filter(
    p => p.active !== false && (!checkoutCompanyId || p.companyId === checkoutCompanyId)
  );
  const partiesDatalists = (
    <>
      <datalist id="cadastro-fornecedores">
        {supplierOptions.map(p => (
          <option key={p.id} value={p.name}>{p.document || p.companyName}</option>
        ))}
      </datalist>
      <datalist id="cadastro-clientes">
        {customerOptions.map(p => (
          <option key={p.id} value={p.name}>{p.document || p.companyName}</option>
        ))}
      </datalist>
    </>
  );

  if (cadastroSection === "ocorrencias") {
    return (
      <div className="space-y-5 animate-fadeIn">
        {sectionToggle}
        <OccurrencesManager
          movements={movements}
          movementsTruncated={movementsTruncated}
          companies={companies}
          user={user}
        />
      </div>
    );
  }

  if (cadastroSection === "partes") {
    return (
      <div className="space-y-5 animate-fadeIn">
        {sectionToggle}
        <PartiesManager
          user={user}
          companies={companies}
          suppliers={parties.suppliers}
          customers={parties.customers}
          loading={parties.loading}
          loadError={parties.error}
          onSave={parties.save}
          onSetActive={parties.setActive}
          historySupplierNames={historySupplierNames}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5 animate-fadeIn">
      {sectionToggle}
      {partiesDatalists}
      {/* Abas de linha: tudo abaixo (indicadores, filtros, tabela) mostra só a
          linha escolhida — "capital estimado" na aba Carga é o capital em
          pneu de caminhão. */}
      <ProductLineTabs
        counts={lineCounts}
        value={lineFilter}
        onChange={(value) => {
          setLineFilter(value);
          // As medidas de uma linha não existem na outra.
          setSelectedSize("");
          setPositionFilter("ALL");
        }}
      />

      {/* Aba Carga: posição do pneu. "Sem posição" é a lista do que falta
          completar na ficha. */}
      {lineFilter === "CARGA" && (
        <TruckPositionFilter counts={positionCounts} value={positionFilter} onChange={setPositionFilter} />
      )}

      {/* Indicadores Financeiros e Estatísticos em tempo real */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {/* Card 1: Capital Estimado */}
        <div className="bg-white p-4.5 rounded-2xl border border-slate-200 shadow-[0_4px_15px_rgba(0,0,0,0.015)] flex items-center justify-between">
          <div>
            <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-widest block">Capital Estimado</span>
            <span className="text-xl font-black text-slate-900 mt-1 block">
              {formatBRL(totalValue)}
            </span>
            <span className="text-[9px] text-slate-500 font-bold block mt-1">Valor total de pneus/peças ativos</span>
          </div>
          <div className="h-10 w-10 rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-100 flex items-center justify-center shrink-0">
            <TrendingUp size={20} className="stroke-[2.2]" />
          </div>
        </div>

        {/* Card 2: Quantidade Total */}
        <div className="bg-white p-4.5 rounded-2xl border border-slate-200 shadow-[0_4px_15px_rgba(0,0,0,0.015)] flex items-center justify-between">
          <div>
            <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-widest block">Volume de Estoque</span>
            <span className="text-xl font-black text-slate-900 mt-1 block">
              {totalQuantity} <span className="text-xs font-bold text-slate-450 uppercase">unidades</span>
            </span>
            <span className="text-[9px] text-slate-500 font-bold block mt-1">Total de itens no filtro atual</span>
          </div>
          <div className="h-10 w-10 rounded-xl bg-blue-50 text-blue-600 border border-blue-100 flex items-center justify-center shrink-0">
            <ShoppingBag size={18} className="stroke-[2.2]" />
          </div>
        </div>

        {/* Card 3: Alertas Críticos */}
        <div className="bg-white p-4.5 rounded-2xl border border-slate-200 shadow-[0_4px_15px_rgba(0,0,0,0.015)] flex items-center justify-between">
          <div>
            <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-widest block">Alertas de Reposição</span>
            <span className={`text-xl font-black mt-1 block ${lowStockCount > 0 ? "text-red-600" : "text-slate-900"}`}>
              {lowStockCount} <span className="text-xs font-bold uppercase">críticos</span>
            </span>
            <span className="text-[9px] text-slate-500 font-bold block mt-1">No estoque mínimo ou abaixo (padrão {DEFAULT_MIN_STOCK} un)</span>
          </div>
          <div className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 ${lowStockCount > 0 ? "bg-red-50 text-red-600 border border-red-100 animate-pulse" : "bg-slate-50 text-slate-400 border border-slate-200"}`}>
            <AlertTriangle size={18} className="stroke-[2.2]" />
          </div>
        </div>
      </div>

      {/* Search and Filters Hub */}
      <div className="bg-white p-5 rounded-2xl border-t-4 border-t-gold-500 border-x border-b border-slate-200/85 shadow-[0_10px_25px_rgba(0,0,0,0.02)] space-y-4">
        
        {/* SEARCH ROW */}
        <div className="flex flex-col lg:flex-row gap-3.5 items-stretch justify-between">
          
          {/* Main search bar */}
          <div className="relative flex-1">
            <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
              <Search size={16} className="stroke-[2.2px] text-gold-600" />
            </div>
            <input
              type="text"
              placeholder="Filtre por marca, modelo, medida (ex: 225/65R17) ou descrição..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-10 pr-4 py-2.5 w-full border border-slate-200 rounded-xl bg-slate-50/50 text-slate-900 font-semibold text-xs focus:bg-white focus:ring-4 focus:ring-gold-500/10 focus:border-gold-500 hover:border-slate-350 transition-all placeholder-slate-400 outline-none"
            />
          </div>

          {/* DEDICATED ID / SKU SEARCH (With a specific search layout - Magnifying glass focus) */}
          <div className="relative w-full lg:w-72 flex gap-1 bg-slate-50 p-1 rounded-xl border border-slate-200 items-center">
            <button
              type="button"
              onClick={handleOpenScanner}
              className="p-1.5 text-gold-700 bg-gold-400/10 hover:bg-gold-400/20 border border-gold-300/30 rounded-lg transition-colors flex items-center justify-center shrink-0 cursor-pointer"
              title="Escanear Código de Barras"
            >
              <Camera size={14} className="stroke-[2.2px]" />
            </button>
            <div className="relative flex-1">
              <div className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none text-slate-400">
                <Search size={14} className="stroke-[2.5px] text-gold-600" />
              </div>
              <input
                type="text"
                placeholder="PROCURAR ID / SKU..."
                value={searchId}
                onChange={(e) => setSearchId(e.target.value)}
                className="pl-8 pr-3 py-1.5 w-full bg-white border border-slate-200/80 rounded-lg text-slate-800 font-mono text-[11px] font-bold outline-none focus:ring-2 focus:ring-gold-500/20 focus:border-gold-400 tracking-wider placeholder:text-slate-355 uppercase"
              />
            </div>
            {searchId && (
              <button 
                type="button"
                onClick={() => setSearchId("")} 
                className="px-2 py-1 text-[9px] uppercase font-black text-slate-500 hover:text-red-650 transition-colors cursor-pointer"
              >
                Limpar
              </button>
            )}
          </div>
        </div>

        {/* ACTION BUTTONS ROW */}
        <div className="flex flex-wrap items-center gap-3">
          {/* Checkout product action trigger */}
          <button
            type="button"
            onClick={() => handleOpenCheckout()}
            className="flex items-center justify-center gap-1.5 px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-extrabold rounded-xl text-xs shadow-md border border-slate-700/30 transition-all cursor-pointer whitespace-nowrap shrink-0 hover:scale-[1.02] active:scale-[0.98]"
          >
            <TrendingDown size={15} className="stroke-[2.5px] text-red-400" /> Saída de Pneus
          </button>

          {/* Export to CSV Button */}
          <button
            type="button"
            onClick={exportToCSV}
            disabled={filteredItems.length === 0}
            className="flex items-center justify-center gap-1.5 px-5 py-2.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-bold rounded-xl text-xs shadow-sm hover:scale-[1.02] active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
          >
            <FileSpreadsheet size={15} className="text-emerald-600" /> Exportar CSV
          </button>

          {/* INJETAR ESTOQUE SAJ PNEUS */}
          {user.role === "admin" && (
            <button
              type="button"
              onClick={handleInjectSajEstoque}
              disabled={isInjecting || !erpFiles}
              title={erpButtonTitle(erpFiles?.saj, erpFilesError)}
              className="flex items-center justify-center gap-1.5 px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white border border-indigo-700 font-bold rounded-xl text-xs shadow-sm hover:scale-[1.02] active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
            >
              {isInjecting || (!erpFiles && !erpFilesError) ? <Loader2 size={15} className="animate-spin" /> : <Activity size={15} />} {erpButtonLabel(erpFiles?.saj, "SAJ")}
            </button>
          )}

          {/* INJETAR ESTOQUE AUTOCAR */}
          {user.role === "admin" && (
            <button
              type="button"
              onClick={handleInjectAutocarEstoque}
              disabled={isInjecting || !erpFiles}
              title={erpButtonTitle(erpFiles?.autocar, erpFilesError)}
              className="flex items-center justify-center gap-1.5 px-5 py-2.5 bg-fuchsia-600 hover:bg-fuchsia-700 text-white border border-fuchsia-700 font-bold rounded-xl text-xs shadow-sm hover:scale-[1.02] active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
            >
              {isInjecting || (!erpFiles && !erpFilesError) ? <Loader2 size={15} className="animate-spin" /> : <Activity size={15} />} {erpButtonLabel(erpFiles?.autocar, "Autocar")}
            </button>
          )}

          {/* INJETAR ESTOQUE VALENÇA */}
          {user.role === "admin" && (
            <button
              type="button"
              onClick={handleInjectValencaEstoque}
              disabled={isInjecting || !erpFiles}
              title={erpButtonTitle(erpFiles?.valenca, erpFilesError)}
              className="flex items-center justify-center gap-1.5 px-5 py-2.5 bg-cyan-600 hover:bg-cyan-700 text-white border border-cyan-700 font-bold rounded-xl text-xs shadow-sm hover:scale-[1.02] active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
            >
              {isInjecting || (!erpFiles && !erpFilesError) ? <Loader2 size={15} className="animate-spin" /> : <Activity size={15} />} {erpButtonLabel(erpFiles?.valenca, "Valença")}
            </button>
          )}

          {/* INJETAR ESTOQUE CENTRAL AUTOCENTER */}
          {user.role === "admin" && (
            <button
              type="button"
              onClick={handleInjectCentralAutocenterEstoque}
              disabled={isInjecting || !erpFiles}
              title={erpButtonTitle(erpFiles?.centralAutocenter, erpFilesError)}
              className="flex items-center justify-center gap-1.5 px-5 py-2.5 bg-orange-600 hover:bg-orange-700 text-white border border-orange-700 font-bold rounded-xl text-xs shadow-sm hover:scale-[1.02] active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
            >
              {isInjecting || (!erpFiles && !erpFilesError) ? <Loader2 size={15} className="animate-spin" /> : <Activity size={15} />} {erpButtonLabel(erpFiles?.centralAutocenter, "Central Autocenter")}
            </button>
          )}

          {/* INJETAR ESTOQUE ITABUNA PNEUS (cadastro inicial, sem saldo) */}
          {user.role === "admin" && (
            <button
              type="button"
              onClick={handleInjectItabunaEstoque}
              disabled={isInjecting || !erpFiles}
              title={erpButtonTitle(erpFiles?.itabuna, erpFilesError)}
              className="flex items-center justify-center gap-1.5 px-5 py-2.5 bg-orange-600 hover:bg-orange-700 text-white border border-orange-700 font-bold rounded-xl text-xs shadow-sm hover:scale-[1.02] active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
            >
              {isInjecting || (!erpFiles && !erpFilesError) ? <Loader2 size={15} className="animate-spin" /> : <Activity size={15} />} {erpButtonLabel(erpFiles?.itabuna, "Itabuna")}
            </button>
          )}

          {/* Admin/Owner Actions: Clear & Restore Backups */}
          {(user.role === "admin" || user.role === "alimentador") && (
            <>
              {/* Clear Stock Button */}
              <button
                type="button"
                onClick={() => {
                  setClearConfirmText("");
                  // Default to whatever company the table is currently filtered to (if any) —
                  // never defaults to "all companies", that requires an explicit pick below.
                  setClearTargetCompanyId(isAdmin ? selectedCompanyId : (user.companyId || ""));
                  setShowClearConfirmModal(true);
                }}
                className="flex items-center justify-center gap-1.5 px-5 py-2.5 bg-red-50 hover:bg-red-100 text-red-650 border border-red-200 font-bold rounded-xl text-xs shadow-sm hover:scale-[1.02] active:scale-[0.98] transition-all cursor-pointer shrink-0"
              >
                <Trash2 size={15} className="stroke-[2.5px]" /> Apagar Estoque
              </button>

              {/* Restore Backup Button */}
              <button
                type="button"
                onClick={() => setShowBackupRestoreModal(true)}
                className="flex items-center justify-center gap-1.5 px-5 py-2.5 bg-blue-50 hover:bg-blue-100 text-blue-600 border border-blue-200 font-bold rounded-xl text-xs shadow-sm hover:scale-[1.02] active:scale-[0.98] transition-all cursor-pointer shrink-0"
              >
                <Archive size={15} className="stroke-[2.5px]" /> Restaurar Backup
              </button>
            </>
          )}

          {/* Add product action trigger */}
          <button
            type="button"
            onClick={handleOpenAdd}
            className="flex items-center justify-center gap-1.5 px-5 py-2.5 bg-gradient-to-r from-gold-600 via-gold-500 to-amber-500 text-white font-extrabold rounded-xl text-xs shadow-md shadow-gold-600/10 hover:shadow-gold-600/20 border border-gold-400/30 transition-all cursor-pointer whitespace-nowrap shrink-0 hover:scale-[1.02] active:scale-[0.98] hover:brightness-105"
          >
            <Plus size={15} className="stroke-[2.5px]" /> Cadastrar Peça / Pneu
          </button>
        </div>

        {/* Dynamic Filters Section */}
        <div className="flex flex-wrap items-center gap-3.5 border-t border-slate-100 pt-4 text-[11px] font-sans">
          
          {/* Brand filtering */}
          <div className="flex items-center gap-1.5 text-slate-700 font-medium">
            <Filter size={13} className="text-gold-600 shrink-0" />
            <span className="text-slate-500 font-semibold">Marca:</span>
            <select
              value={selectedBrand}
              onChange={(e) => setSelectedBrand(e.target.value)}
              className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-slate-900 focus:outline-none focus:ring-2 focus:ring-gold-500/15 focus:border-gold-500 font-semibold cursor-pointer"
            >
              <option value="">Todas</option>
              {availableBrands.map(brand => (
                <option key={brand} value={brand}>{brand}</option>
              ))}
            </select>
          </div>

          {/* Size filtering */}
          <div className="flex items-center gap-1.5 text-slate-700 font-medium">
            <Filter size={13} className="text-gold-600 shrink-0" />
            <span className="text-slate-500 font-semibold">Tamanho:</span>
            <select
              value={selectedSize}
              onChange={(e) => setSelectedSize(e.target.value)}
              className="bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-slate-900 focus:outline-none focus:ring-2 focus:ring-gold-500/15 focus:border-gold-500 font-semibold max-w-[180px] truncate cursor-pointer"
            >
              <option value="">Todas</option>
              {availableSizes.map(size => (
                <option key={size} value={size}>{size}</option>
              ))}
            </select>
          </div>

          {/* Stock inventory filters — quebram de linha no celular estreito em
              vez de empurrar a página para o lado. */}
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100/60 rounded-xl border border-slate-200/80 max-w-full">
            <span className="text-slate-500 font-bold px-2 text-[9px] uppercase tracking-wider">Estoque:</span>
            <button
              type="button"
              onClick={() => setStockFilter("all")}
              className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer ${
                stockFilter === "all" ? "bg-white text-gold-700 shadow-xs border border-slate-200 font-black" : "text-slate-500 hover:text-slate-800"
              }`}
            >
              Todos ({items.length})
            </button>
            <button
              type="button"
              onClick={() => setStockFilter("low")}
              className={`px-3 py-1 rounded-lg font-extrabold transition-all flex items-center gap-1 cursor-pointer ${
                stockFilter === "low" ? "bg-red-650 text-white shadow-xs" : "text-red-700 hover:bg-red-50"
              }`}
            >
              Estoque Baixo (no mínimo)
            </button>
            <button
              type="button"
              onClick={() => setStockFilter("normal")}
              className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer ${
                stockFilter === "normal" ? "bg-white text-gold-700 shadow-xs border border-slate-200 font-black" : "text-slate-500 hover:text-slate-700"
              }`}
            >
              Normal
            </button>
            {(noPriceCount > 0 || stockFilter === "noprice") && (
              <button
                type="button"
                onClick={() => setStockFilter("noprice")}
                title="Produtos com saldo e sem preço à vista: aparecem sem valor no catálogo, e a venda só passa se o preço for digitado na hora."
                className={`px-3 py-1 rounded-lg font-extrabold transition-all cursor-pointer ${
                  stockFilter === "noprice" ? "bg-amber-500 text-white shadow-xs" : "text-amber-700 hover:bg-amber-50"
                }`}
              >
                Sem preço ({noPriceCount})
              </button>
            )}
          </div>

          {/* Company filtering (Admins only) */}
          {isAdmin && companies.length > 0 && (
            <div className="flex items-center gap-1.5 text-slate-700 font-medium">
              <Filter size={13} className="text-gold-600 shrink-0" />
              <span className="text-slate-500 font-semibold">Empresa:</span>
              <select
                value={selectedCompanyId}
                onChange={(e) => setSelectedCompanyId(e.target.value)}
                className="bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-slate-900 focus:outline-none focus:ring-2 focus:ring-gold-500/15 focus:border-gold-500 font-semibold max-w-[180px] truncate cursor-pointer"
              >
                <option value="">Todas</option>
                {companies.map(comp => (
                  <option key={comp.id} value={comp.id}>{comp.name}</option>
                ))}
              </select>
            </div>
          )}

          {/* Quick Clear filters */}
          {(searchTerm !== "" || searchId !== "" || selectedBrand !== "" || selectedSize !== "" || stockFilter !== "all" || selectedCompanyId !== "") && (
            <button
              type="button"
              onClick={() => {
                setSearchTerm("");
                setSearchId("");
                setSelectedBrand("");
                setSelectedSize("");
                setStockFilter("all");
                setSelectedCompanyId("");
              }}
              className="text-[10px] font-bold text-red-650 hover:text-red-700 flex items-center gap-1 bg-red-50 px-2 py-1.5 rounded-lg border border-red-100 transition-colors cursor-pointer"
            >
              Limpar Filtros
            </button>
          )}

          {/* Dynamic counter logs */}
          <div className="ml-auto text-slate-400 font-extrabold text-[10px] uppercase tracking-widest hidden sm:block">
            Auditados: <span className="text-slate-800 font-extrabold text-xs">{filteredItems.length}</span> / {items.length} itens
          </div>
        </div>
      </div>

      {savedMsg && (
        <div className="mb-3 flex items-start gap-2 bg-emerald-50 border-l-4 border-emerald-500 text-emerald-800 px-3.5 py-2.5 rounded-xl text-xs font-semibold leading-relaxed animate-fadeIn">
          <Check size={14} className="shrink-0 mt-0.5 stroke-[3px]" />
          <span className="flex-1">{savedMsg}</span>
          {savedPhotoItemId && items.some(i => i.id === savedPhotoItemId) && (
            <button
              type="button"
              onClick={() => {
                setPhotoItemId(savedPhotoItemId);
                setSavedMsg("");
                setSavedPhotoItemId(null);
              }}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black cursor-pointer"
            >
              <Camera size={12} className="stroke-[2.5px]" /> Colocar fotos
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setSavedMsg("");
              setSavedPhotoItemId(null);
            }}
            className="shrink-0 text-emerald-600 hover:text-emerald-900 cursor-pointer"
            title="Fechar"
          >
            <X size={14} className="stroke-[2.5px]" />
          </button>
        </div>
      )}

      {/* Main Stock Container */}
      <div className="bg-transparent overflow-hidden font-sans">
        {filteredItems.length === 0 ? (
          <div className="bg-white rounded-lg border border-slate-200 shadow-sm flex flex-col items-center justify-center py-12 text-center text-slate-400">
            <Archive size={48} className="stroke-[1.5px] mb-3 text-slate-200" />
            <p className="font-bold text-slate-800 text-base">Nenhum produto encontrado</p>
            <p className="text-xs text-slate-500 max-w-sm mt-1 px-4">
              {items.length === 0 
                ? "Seu estoque está vazio. Comece clicando em 'Cadastrar Produto' ou faça uma importação inteligente de PDF de compras no botão acima."
                : "Ajuste os filtros de busca para visualizar outros resultados cadastrados."
              }
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            
            {/* ====== DESKTOP TABLE VIEW: Visible on tablets and PCs ====== */}
            <div className="hidden md:block bg-white rounded-2xl border-t-2 border-t-gold-500/80 border-x border-b border-slate-200/80 shadow-[0_4px_25px_rgba(0,0,0,0.015)] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-100 text-left text-sm table-fixed">
                  <thead className="bg-slate-50 text-slate-400 text-[10px] uppercase tracking-widest font-extrabold sticky top-0">
                    <tr>
                      <th className="py-3 px-2 border-b border-slate-100 w-[60px] text-center font-black">Foto</th>
                      <th className="py-3 px-2 border-b border-slate-100 w-[110px] font-black">ID / SKU</th>
                      <th className="py-3 px-2 border-b border-slate-100 font-black">Produto & Especificações</th>
                      {isAdmin && <th className="py-3 px-2 border-b border-slate-100 w-[120px] font-black">Proprietário</th>}
                      <th className="py-3 px-2 border-b border-slate-100 w-[90px] text-center font-black">Estoque</th>
                      <th className="py-3 px-2 border-b border-slate-100 w-[85px] text-right font-black">Custo</th>
                      <th className="py-3 px-2 border-b border-slate-100 w-[85px] text-right font-black">À Vista</th>
                      <th className="py-3 px-2 border-b border-slate-100 w-[85px] text-right font-black">A Prazo</th>
                      <th className="py-3 px-2 border-b border-slate-100 w-[150px] font-black">Anotações</th>
                      <th className="py-3 px-2 border-b border-slate-100 w-[90px] text-center font-black">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white text-slate-800">
                    {paginatedItems.map(item => {
                      // Pneu com reserva ativa ganha a linha inteira em ambar e uma
                      // barra na lateral. O selo pequeno na coluna de quantidade
                      // continua dizendo QUANTO esta preso; a cor da linha e o que
                      // faz a pessoa notar de longe, passando o olho pela tabela.
                      const rowReserved = reservedQuantityOf(item);
                      
                      return (
                        <tr
                          key={item.id}
                          title={rowReserved > 0
                            ? `${rowReserved} un reservadas — livre para venda: ${availableQuantity(item)} un.`
                            : undefined}
                          className={`text-slate-800 transition-all border-b ${
                            rowReserved > 0
                              ? "bg-amber-50/70 hover:bg-amber-100/70 border-amber-200/70 border-l-4 border-l-amber-400"
                              : "hover:bg-gold-50/10 border-slate-100/60"
                          }`}
                        >
                          
                          {/* Foto: a capa do pneu. Clicar abre as fotos — e, para
                              o dono da loja, é por aqui que ele coloca as fotos. */}
                          <td className="py-2 px-2 text-center align-middle">
                            <ProductPhotoThumb
                              item={item}
                              canEdit={canEditProductPhotos(user, item)}
                              onOpen={() => setPhotoItemId(item.id)}
                              className="h-10 w-10 mx-auto shadow-sm hover:scale-[1.08]"
                            />
                          </td>

                          {/* ID column with high density styling */}
                          <td className="py-2 px-2 font-semibold text-xs align-middle">
                            <span className="inline-block px-2 py-0.5 text-gold-700 bg-gold-400/10 rounded-lg border border-gold-500/20 font-mono tracking-wider font-extrabold uppercase shadow-xs">
                              {item.sku}
                            </span>
                          </td>

                          {/* Brand, Model, Size, and Description Column */}
                          <td className="py-2 px-2 align-middle">
                            <div className="flex flex-col">
                              <span className="font-bold text-slate-900 uppercase text-xs sm:text-sm">
                                <span className="text-gold-600 font-extrabold mr-1.5">{item.size}</span>
                                {item.brand} <span className="font-normal text-slate-650">{item.model}</span>
                              </span>
                              <TireSpecBadges item={item} className="mt-1" />
                              {item.description && (
                                <p className="text-[11px] text-slate-405 truncate max-w-md mt-0.5" title={item.description}>
                                  {item.description}
                                </p>
                              )}
                            </div>
                          </td>

                          {/* Owner column (Visible to admin only) */}
                          {isAdmin && (
                            <td className="py-2 px-2 text-xs truncate align-middle max-w-[100px]" title={item.companyName || item.userEmail}>
                              {item.companyName ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[10px] font-black bg-[#1e1a12] text-gold-400 border border-gold-500/30 uppercase tracking-widest leading-none">
                                  {item.companyName}
                                </span>
                              ) : (
                                <>
                                  <span className="font-semibold text-slate-700 block max-w-full truncate">
                                    {item.userEmail.split('@')[0]}
                                  </span>
                                  <span className="text-[10px] text-slate-400 tracking-wider font-semibold block truncate">
                                    {item.userEmail}
                                  </span>
                                </>
                              )}
                            </td>
                          )}

                          {/* Quantity column */}
                          <td className="py-2 px-2 text-center align-middle">
                            <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-bold text-xs ${
                              isLowStock(item, item.quantity) 
                                ? "bg-red-55 text-red-700 border border-red-200 ring-4 ring-red-100/30 animate-pulse font-extrabold" 
                                : "bg-emerald-50 text-emerald-800 border border-emerald-100"
                            }`}>
                              {isLowStock(item, item.quantity) && <AlertTriangle size={12} className="text-red-600 shrink-0" />}
                              {item.quantity} un
                            </span>
                            {rowReserved > 0 && (
                              <span
                                className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500 text-white border border-amber-600 text-[9px] font-black uppercase tracking-wider whitespace-nowrap shadow-sm"
                                title={`${rowReserved} un reservadas para clientes ou transferências — livre: ${availableQuantity(item)} un.`}
                              >
                                <Lock size={9} className="stroke-[3px]" /> {rowReserved} reservado{rowReserved > 1 ? "s" : ""}
                              </span>
                            )}
                          </td>

                          {/* Cost column — só existe nesta tela, que é de quem
                              responde pela loja. Não vai para o catálogo público
                              nem para o estoque unificado, que o vendedor abre. */}
                          <td className="py-2 px-2 text-right font-bold text-amber-700 align-middle whitespace-nowrap text-xs">
                            {Number(item.costPrice) > 0
                              ? formatBRL(item.costPrice as number)
                              : <span className="text-slate-300 font-normal" title="Custo ainda não informado — abra a ficha do produto para preencher.">—</span>}
                          </td>

                          {/* Unit Price columns */}
                          <td className="py-2 px-2 text-right font-bold text-emerald-700 align-middle whitespace-nowrap text-xs">
                            {(item.priceCash || item.price) > 0 ? formatBRL(item.priceCash || item.price) : <span className="text-slate-300 font-normal">—</span>}
                            {/* A coluna é o preço NORMAL (o que a ficha edita); a
                                promoção, quando vale, aparece embaixo. */}
                            {activePromo(item, today) && (
                              <span className="block text-[9px] font-black text-rose-600" title="Em promoção — gerencie no Estoque Unificado, aba Valor promocional.">
                                promo {formatBRL(activePromo(item, today)!.cash)}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-2 text-right font-bold text-slate-900 align-middle whitespace-nowrap text-xs">
                            {(item.priceInstallment || item.price) > 0 ? formatBRL(item.priceInstallment || item.price) : <span className="text-slate-300 font-normal">—</span>}
                          </td>

                          {/* Shelf Location or generic notes */}
                          <td className="py-2 px-2 text-[11px] text-slate-500 align-middle truncate max-w-[150px]" title={item.notes}>
                            {item.notes || <span className="text-slate-305 italic">Sem notas</span>}
                          </td>

                          {/* Actions column */}
                          <td className="py-2 px-2 text-center align-middle">
                            <div className="flex items-center justify-center gap-1.5">
                              <button
                                type="button"
                                data-open-detail={item.id}
                                onClick={() => setDetailId(item.id)}
                                className="p-1.5 text-gold-700 hover:bg-gold-50 rounded transition-colors border border-transparent hover:border-gold-200 cursor-pointer"
                                title="Ver a ficha completa deste pneu"
                              >
                                <Info size={13} className="stroke-[2.5px]" />
                              </button>
                              <button
                                onClick={() => handleOpenCheckout(item)}
                                className="p-1.5 text-red-550 hover:bg-red-50 rounded transition-colors border border-transparent hover:border-red-200 cursor-pointer"
                                title="Registrar saída deste pneu (Baixa)"
                              >
                                <TrendingDown size={13} className="stroke-[2.5px]" />
                              </button>
                              <button
                                onClick={() => handleOpenEdit(item)}
                                className="p-1.5 text-blue-600 hover:bg-slate-100 rounded transition-colors border border-transparent hover:border-slate-200 cursor-pointer"
                                title="Ajustar estoque ou dados"
                              >
                                <Edit size={13} className="stroke-[2.5px]" />
                              </button>
                              <button
                                onClick={() => {
                                  if (window.confirm(`Tem certeza que deseja DELETAR do estoque o produto ${item.brand} ${item.model} (${item.size})?`)) {
                                    onDeleteItem(item.id).catch((err: any) => alert(err?.message || "Erro ao excluir produto."));
                                  }
                                }}
                                className="p-1.5 text-red-600 hover:bg-red-50 rounded transition-colors border border-transparent hover:border-red-200 cursor-pointer"
                                title="Deletar permanentemente"
                              >
                                <Trash2 size={13} className="stroke-[2.5px]" />
                              </button>
                            </div>
                          </td>

                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* ====== MOBILE CARD VIEW: Visible only on cellphones ====== */}
            <div className="block md:hidden space-y-3">
              {paginatedItems.map(item => {
                return (
                  <div 
                    key={item.id} 
                    className={`bg-white rounded-xl p-3.5 border shadow-xs transition-all flex flex-col space-y-3 ${
                      isLowStock(item, item.quantity) ? "border-l-4 border-l-red-500 border-y border-r border-slate-200 bg-red-50/15" : "border-l-4 border-l-gold-500 border-y border-r border-slate-200"
                    }`}
                  >
                    
                    {/* Header line of product Card */}
                    <div className="flex items-center justify-between">
                      <span className="px-2.5 py-0.5 text-[10px] text-gold-700 bg-gold-400/10 rounded-md border border-gold-300/30 font-mono font-black tracking-wider uppercase">
                        {item.sku}
                      </span>
                      {isLowStock(item, item.quantity) ? (
                        <span className="flex items-center gap-1 bg-red-100/90 text-red-800 text-[9px] font-black uppercase px-2 py-0.5 rounded-full animate-pulse">
                          <AlertTriangle size={10} /> Alerta Crítico
                        </span>
                      ) : (
                        <span className="text-[10px] text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-full font-extrabold">
                          Estoque Seguro
                        </span>
                      )}
                    </div>

                    {/* Main item details row */}
                    <div className="flex gap-3">
                      
                      {/* Foto do pneu: toque para ver ou, se a loja for sua, fotografar */}
                      <ProductPhotoThumb
                        item={item}
                        canEdit={canEditProductPhotos(user, item)}
                        onOpen={() => setPhotoItemId(item.id)}
                        className="h-16 w-16 self-center"
                      />

                      {/* Info details */}
                      <div className="flex-1 min-w-0">
                        <h4 className="font-extrabold text-slate-900 leading-tight truncate text-xs uppercase">
                          <span className="text-gold-600 font-extrabold mr-1.5">{item.size}</span>
                          {item.brand} <span className="font-semibold text-slate-700">{item.model}</span>
                        </h4>
                        <TireSpecBadges item={item} className="mt-1" />
                        {item.description ? (
                          <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">
                            {item.description}
                          </p>
                        ) : (
                          <p className="text-[10px] text-slate-300 italic mt-0.5">
                            Sem descrição cadastrada
                          </p>
                        )}
                        {item.notes && (
                          <p className="text-[10px] text-slate-400 mt-1 font-semibold">
                            Localização: {item.notes}
                          </p>
                        )}
                        {isAdmin && (
                          <div className="mt-1">
                            {item.companyName ? (
                              <span className="inline-block text-[10px] font-black bg-[#1e1a12] text-gold-400 px-2 py-0.5 rounded border border-gold-500/20 uppercase tracking-widest leading-none">
                                {item.companyName}
                              </span>
                            ) : (
                              <span className="text-[9px] text-[#1a5fb4] font-extrabold uppercase tracking-widest">
                                User: {item.userEmail.split('@')[0]}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Touch Quick Price and Inventory Adjuster */}
                    <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                      
                      <div className="flex gap-4">
                        <div>
                          <span className="text-[9px] text-amber-600 block font-bold uppercase leading-none">Custo</span>
                          <span className="font-black text-amber-700 text-sm">
                            {Number(item.costPrice) > 0 ? formatBRL(item.costPrice as number) : "—"}
                          </span>
                        </div>
                        <div>
                          <span className="text-[9px] text-emerald-600 block font-bold uppercase leading-none">À Vista</span>
                          <span className="font-black text-emerald-700 text-sm">
                            {(item.priceCash || item.price) > 0 ? formatBRL(item.priceCash || item.price) : "—"}
                          </span>
                          {activePromo(item, today) && (
                            <span className="block text-[9px] font-black text-rose-600">
                              promo {formatBRL(activePromo(item, today)!.cash)}
                            </span>
                          )}
                        </div>
                        <div>
                          <span className="text-[9px] text-slate-400 block font-bold uppercase leading-none">A Prazo</span>
                          <span className="font-black text-slate-900 text-sm">
                            {(item.priceInstallment || item.price) > 0 ? formatBRL(item.priceInstallment || item.price) : "—"}
                          </span>
                        </div>
                      </div>

                      {/* Interactive direct mobile quick amount adjusters */}
                      <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200">
                        <button
                          type="button"
                          title="Remover 1 unidade"
                          onClick={() => {
                            if (availableQuantity(item) <= 0) {
                              alert(
                                reservedQuantityOf(item) > 0
                                  ? `Todas as ${reservedQuantityOf(item)} un deste pneu estão reservadas para clientes ou transferências.`
                                  : "Este pneu está com saldo zerado."
                              );
                            } else {
                              // Delta puro: manda so o -1. O saldo base e lido
                              // dentro da transacao, entao dois toques ao mesmo
                              // tempo em aparelhos diferentes tiram 2, nao 1.
                              // O 7o argumento e a ORIGEM do pedido: e o que
                              // faz a fila mostrar "Baixa rapida" em vez de
                              // "Contagem" para quem vai aprovar.
                              onUpdateItem(item.id, {}, "Baixa rápida via celular", -1, undefined, undefined, "RAPIDA")
                                // O contador ao lado NAO desce agora: a unidade
                                // fica reservada ate alguem aprovar. Sem dizer
                                // isso, o operador aperta o botao cinco vezes
                                // achando que nao funcionou — e abre cinco
                                // pedidos para a mesma baixa.
                                .then(() => alert(
                                  `Pedido de baixa enviado: 1 un de ${item.sku}.

` +
                                  `O saldo continua ${item.quantity} un de propósito — a unidade ficou RESERVADA. ` +
                                  `A baixa acontece quando o dono da loja ou um administrador aprovar, na aba "Aprovar Baixas".`
                                ))
                                .catch((err: any) => alert(err?.message || "Erro ao dar baixa."));
                            }
                          }}
                          className="h-8 w-8 text-red-600 active:bg-slate-200 font-extrabold hover:text-red-700 flex items-center justify-center cursor-pointer select-none rounded text-lg transition-colors border border-transparent"
                        >
                          -
                        </button>
                        
                        <div className="px-2 text-center min-w-[2.5rem]">
                          <span className="block text-[11px] font-extrabold text-slate-900 font-mono">
                            {item.quantity}
                          </span>
                          <span className="text-[8px] text-slate-400 font-bold block uppercase leading-none">Unidade</span>
                        </div>

                        <button
                          type="button"
                          title="Adicionar 1 unidade"
                          onClick={() => {
                            onUpdateItem(item.id, {}, "Entrada rápida via celular", 1)
                              .catch((err: any) => alert(err?.message || "Erro ao lançar entrada."));
                          }}
                          className="h-8 w-8 text-emerald-600 active:bg-slate-200 font-extrabold hover:text-emerald-700 flex items-center justify-center cursor-pointer select-none rounded text-lg transition-colors border border-transparent"
                        >
                          +
                        </button>
                      </div>

                    </div>

                    {/* Additional standard actions for edit/delete */}
                    <div className="flex flex-wrap justify-end gap-2 pt-1 border-t border-slate-50">
                      <button
                        type="button"
                        data-open-detail={item.id}
                        onClick={() => setDetailId(item.id)}
                        className="py-1 px-3 text-[10px] font-bold text-gold-800 bg-gold-50 hover:bg-gold-100 rounded border border-gold-200 transition-colors flex items-center gap-1 cursor-pointer"
                      >
                        <Info size={10} /> Ver ficha
                      </button>
                      <button
                        onClick={() => handleOpenCheckout(item)}
                        className="py-1 px-3 text-[10px] font-bold text-red-650 bg-red-50 hover:bg-red-100 rounded border border-red-150 transition-colors flex items-center gap-1 cursor-pointer"
                      >
                        <TrendingDown size={10} /> Registrar Saída
                      </button>
                      <button
                        onClick={() => handleOpenEdit(item)}
                        className="py-1 px-3 text-[10px] font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded border border-slate-200 transition-colors flex items-center gap-1 cursor-pointer"
                      >
                        <Edit size={10} /> Ajustar Cadastro
                      </button>
                      <button
                        onClick={() => {
                          if (window.confirm(`Deseja deletar ${item.brand} ${item.model} permanentemente?`)) {
                            onDeleteItem(item.id).catch((err: any) => alert(err?.message || "Erro ao excluir produto."));
                          }
                        }}
                        className="py-1 px-3 text-[10px] font-bold text-red-650 bg-red-50 hover:bg-red-150 rounded border border-red-150 transition-colors flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 size={10} /> Remover
                      </button>
                    </div>

                  </div>
                );
              })}
            </div>

            {/* Paginação do Estoque */}
            {totalPages > 1 && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-4 bg-white p-4 rounded-xl border border-slate-200/80 shadow-xs mt-4 text-xs font-semibold text-slate-700">
                <div className="flex items-center gap-2">
                  <span>Itens por página:</span>
                  <select
                    value={itemsPerPage}
                    onChange={(e) => {
                      setItemsPerPage(Number(e.target.value));
                      setCurrentPage(1);
                    }}
                    className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1 text-slate-800 focus:outline-none focus:ring-2 focus:ring-gold-500/10 cursor-pointer font-bold"
                  >
                    {[10, 15, 25, 50].map(size => (
                      <option key={size} value={size}>{size}</option>
                    ))}
                  </select>
                  <span className="text-slate-400 font-normal">
                    | Mostrando {Math.min(filteredItems.length, (currentPage - 1) * itemsPerPage + 1)} - {Math.min(filteredItems.length, currentPage * itemsPerPage)} de {filteredItems.length} itens
                  </span>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={currentPage === 1}
                    onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 font-bold transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    Anterior
                  </button>
                  
                  {/* Page Numbers */}
                  {Array.from({ length: totalPages }, (_, i) => i + 1)
                    .filter(page => page === 1 || page === totalPages || Math.abs(page - currentPage) <= 1)
                    .map((page, idx, arr) => {
                      const showEllipsis = idx > 0 && page - arr[idx - 1] > 1;
                      return (
                        <React.Fragment key={page}>
                          {showEllipsis && <span className="px-2 text-slate-400 font-normal">...</span>}
                          <button
                            type="button"
                            onClick={() => setCurrentPage(page)}
                            className={`px-3 py-1.5 rounded-lg font-bold transition-all cursor-pointer ${
                              currentPage === page
                                ? "bg-slate-900 text-white font-extrabold shadow-sm"
                                : "border border-slate-200 hover:bg-slate-50 text-slate-700"
                            }`}
                          >
                            {page}
                          </button>
                        </React.Fragment>
                      );
                    })}

                  <button
                    type="button"
                    disabled={currentPage === totalPages}
                    onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 font-bold transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    Próximo
                  </button>
                </div>
              </div>
            )}

          </div>
        )}
      </div>

      {/* MODAL: ADD PRODUCT MANUAL */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl w-full max-w-md p-4 sm:p-6 border border-slate-200 shadow-2xl animate-scaleUp overflow-y-auto max-h-[95vh] sm:max-h-[90vh]">
            <div className="flex items-center justify-between border-b border-slate-105 pb-3">
              <h3 className="text-lg font-bold text-slate-900">Cadastrar Novo Produto</h3>
              <button onClick={() => setShowAddModal(false)} className="p-1 text-slate-400 hover:text-slate-900 rounded">
                <X size={18} />
              </button>
            </div>

            {errorMsg && (
              <div className="mt-3 bg-red-50 text-red-700 text-xs p-2.5 rounded border border-red-100">
                {errorMsg}
              </div>
            )}

            <form onSubmit={handleSaveAdd} className="mt-4 space-y-3 font-sans text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Identificador / SKU *</label>
                  <input
                    type="text"
                    required
                    value={formSku}
                    onChange={(e) => setFormSku(e.target.value.toUpperCase())}
                    className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-mono font-bold uppercase outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Marca / Fabricante *</label>
                  <input
                    type="text"
                    required
                    placeholder="Ex: Michelin / Bosch"
                    value={formBrand}
                    onChange={(e) => setFormBrand(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-bold outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Modelo / Nome *</label>
                  <input
                    type="text"
                    required
                    placeholder="Ex: Primacy 4 / H7"
                    value={formModel}
                    onChange={(e) => setFormModel(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded text-xs outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Medida / Especificações *</label>
                  <input
                    type="text"
                    required
                    placeholder="Ex: 205/55R16 ou 12V 55W"
                    value={formSize}
                    onChange={(e) => setFormSize(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-mono font-bold outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                  />
                </div>
              </div>

              {renderLineAndMinStock()}

              {/* Ficha técnica recolhida: no celular a janela não vira uma lista interminável */}
              <details className="rounded-lg border border-slate-200 bg-slate-50/60 open:bg-white">
                <summary className="cursor-pointer select-none px-3 py-2 text-[11px] font-black uppercase tracking-wider text-slate-700">
                  Ficha técnica <span className="font-semibold normal-case tracking-normal text-slate-400">(opcional — abrir)</span>
                </summary>
                <div className="px-3 pb-3 pt-1">
                  {renderTireSpecFields()}
                </div>
              </details>

              {renderPurchaseFields("add")}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Estoque Inicial *</label>
                  <input
                    type="number"
                    required
                    min={0}
                    value={formQuantity}
                    onChange={(e) => setFormQuantity(parseInt(e.target.value) || 0)}
                    className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-bold text-center outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-amber-700 mb-1">Preço de Custo (R$) *</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    placeholder="Ex: 289,90"
                    value={formPriceCost}
                    onChange={(e) => setFormPriceCost(e.target.value)}
                    className="w-full px-3 py-2 border border-amber-200 rounded text-xs font-bold text-right outline-none focus:ring-1 focus:ring-amber-500 bg-amber-50 text-amber-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-emerald-700 mb-1">À Vista (R$)</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={formPriceCash}
                    onChange={(e) => setFormPriceCash(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-bold text-right outline-none focus:ring-1 focus:ring-emerald-500 bg-emerald-50 text-emerald-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">A Prazo (R$)</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={formPriceInstallment}
                    onChange={(e) => setFormPriceInstallment(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-bold text-right outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                  />
                </div>
              </div>

              <MarginHint cost={formPriceCost} cash={formPriceCash} />

              {/* Field: Company Selector (Visible to Admin only) */}
              {isAdmin && companies.length > 0 && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1 font-sans">Empresa Proprietária *</label>
                  <select
                    value={formCompanyId}
                    onChange={(e) => setFormCompanyId(e.target.value)}
                    required
                    className="w-full px-3 py-2 border border-slate-205 rounded text-xs font-bold font-sans outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                  >
                    <option value="">Selecione uma Empresa...</option>
                    {companies.map(comp => (
                      <option key={comp.id} value={comp.id}>{comp.name}</option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Descrição Detalhada</label>
                <textarea
                  rows={2}
                  placeholder="Escreva detalhes do produto, compatibilidade, lote, etc."
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded text-xs outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                />
              </div>

              {/* Fotos: entram depois do cadastro — a foto pertence a um pneu que
                  ainda não existe no banco. Ao gravar, o aviso oferece o atalho. */}
              <div className="flex items-start gap-2 p-2.5 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-600 leading-snug">
                <Camera size={14} className="shrink-0 mt-0.5 text-gold-600" />
                <span>
                  <strong className="text-slate-800">Fotos do pneu:</strong> depois de cadastrar, aparece o botão{" "}
                  <strong>Colocar fotos</strong>. Também dá para fotografar a qualquer hora tocando na foto do produto na lista.
                </span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Anotações Internas / Prateleira</label>
                <textarea
                  rows={1}
                  placeholder="Ex: Corredor B, Prateleira 4"
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded text-xs outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                />
              </div>

              <div className="pt-3 border-t border-slate-100 flex gap-2 justify-end">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-750 hover:bg-slate-50 rounded border border-slate-200 transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {submitting ? "Cadastrando..." : "Cadastrar Produto"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: EDIT PRODUCT + MANAGE QUANTITY INPUT (Logs actual entry/exit movements) */}
      {showEditModal && editingItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-lg w-full max-w-md p-6 border border-slate-200 shadow-2xl animate-scaleUp overflow-y-auto max-h-[90vh]">
            <div className="flex items-center justify-between border-b border-slate-105 pb-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Ficha e Ajuste do Produto</h3>
                <span className="text-[10px] text-slate-500 font-mono font-semibold tracking-wider">SKU: {editingItem.sku}</span>
              </div>
              <button onClick={() => setShowEditModal(false)} className="p-1 text-slate-400 hover:text-slate-900 rounded">
                <X size={18} />
              </button>
            </div>

            {errorMsg && (
              <div className="mt-3 bg-red-50 text-red-700 text-xs p-2.5 rounded border border-red-100">
                {errorMsg}
              </div>
            )}

            <form onSubmit={handleSaveEdit} className="mt-4 space-y-3 font-sans text-sm">
              
              {/* Core Attributes */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Marca</label>
                  <input
                    type="text"
                    required
                    value={formBrand}
                    onChange={(e) => setFormBrand(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-bold outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Modelo</label>
                  <input
                    type="text"
                    required
                    value={formModel}
                    onChange={(e) => setFormModel(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded text-xs outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Medida</label>
                  <input
                    type="text"
                    required
                    value={formSize}
                    onChange={(e) => setFormSize(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-mono font-bold outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-amber-700 mb-1">Preço de Custo (R$)</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Não informado"
                    value={formPriceCost}
                    onChange={(e) => setFormPriceCost(e.target.value)}
                    className="w-full px-3 py-2 border border-amber-200 rounded text-xs font-bold text-right outline-none focus:ring-1 focus:ring-amber-500 bg-amber-50 text-amber-900"
                  />
                </div>
              </div>

              {renderLineAndMinStock()}

              {renderTireSpecFields()}

              {renderPurchaseFields("edit")}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-emerald-700 mb-1">À Vista (R$)</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={formPriceCash}
                    onChange={(e) => setFormPriceCash(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-bold text-right outline-none focus:ring-1 focus:ring-emerald-500 bg-emerald-50 text-emerald-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">A Prazo (R$)</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={formPriceInstallment}
                    onChange={(e) => setFormPriceInstallment(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded text-xs font-bold text-right outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                  />
                </div>
              </div>

              <MarginHint cost={formPriceCost} cash={formPriceCash} />

              {/* Field: Company Selector (Visible to Admin only) */}
              {isAdmin && companies.length > 0 && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1 font-sans">Empresa Proprietária *</label>
                  <select
                    value={formCompanyId}
                    onChange={(e) => setFormCompanyId(e.target.value)}
                    required
                    className="w-full px-3 py-2 border border-slate-205 rounded text-xs font-bold font-sans outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                  >
                    <option value="">Selecione uma Empresa...</option>
                    {companies.map(comp => (
                      <option key={comp.id} value={comp.id}>{comp.name}</option>
                    ))}
                  </select>
                </div>
              )}

              {/* Advanced Movement update section - super user friendly */}
              <div className="bg-slate-50 p-3.5 rounded border border-slate-205 space-y-2.5">
                <span className="block text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                  <Activity size={14} className="text-blue-600" /> Movimentar Estoque
                </span>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-0.5">Qtd Atual: <strong className="text-slate-900 font-bold">{editingItem.quantity} un</strong></label>
                    <input
                      type="number"
                      required
                      min={0}
                      value={formQuantity}
                      onChange={(e) => setFormQuantity(parseInt(e.target.value) || 0)}
                      className="w-full px-3 py-2 border border-slate-200 bg-white rounded text-xs font-bold text-center text-slate-900 focus:ring-1 focus:ring-blue-500 outline-none"
                    />
                  </div>
                  
                  {/* Dynamic calculation of entry/exit to make it perfectly safe */}
                  <div className="text-center">
                    <span className="block text-[10px] font-semibold text-slate-400 uppercase">Ajuste de Saldo</span>
                    {formQuantity - editingItem.quantity > 0 ? (
                      <span className="inline-flex items-center gap-1.5 mt-1 px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-700 text-xs font-bold">
                        <TrendingUp size={12} /> +{formQuantity - editingItem.quantity} un (Entrada)
                      </span>
                    ) : formQuantity - editingItem.quantity < 0 ? (
                      <span className="inline-flex items-center gap-1.5 mt-1 px-2.5 py-1 rounded-md bg-red-50 text-red-700 text-xs font-bold">
                        <TrendingDown size={12} /> {formQuantity - editingItem.quantity} un (Saída)
                      </span>
                    ) : (
                      <span className="inline-block mt-2 text-xs font-semibold text-slate-400">
                        Nenhum impacto físico
                      </span>
                    )}
                  </div>
                </div>

                {formQuantity - editingItem.quantity !== 0 && (
                  <div>
                    <label className="block text-[10px] font-bold text-slate-700 uppercase tracking-wide mb-1">Motivo da Movimentação *</label>
                    <select
                      required
                      value={movementReason}
                      onChange={(e) => setMovementReason(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-205 bg-white rounded text-xs outline-none focus:ring-1 focus:ring-blue-500 text-slate-900"
                    >
                      <option value="">Selecione o motivo...</option>
                      <option value="Venda">Venda</option>
                      <option value="Transferência">Transferência</option>
                      <option value="Ajuste">Ajuste de Estoque</option>
                      <option value="Perda">Perda / Avaria</option>
                      <option value="Outros">Outros</option>
                    </select>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Descrição Detalhada</label>
                <textarea
                  rows={2}
                  placeholder="Escreva detalhes do produto, compatibilidade, lote, etc."
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded text-xs outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                />
              </div>

              {/* Fotos do pneu. Têm janela própria e gravam na hora — não esperam o
                  "Salvar Alterações", que cuida só dos dados da ficha. */}
              {liveEditingItem && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Fotos do pneu</label>
                  <div className="flex items-center gap-3 p-2 bg-slate-50 border border-slate-200 rounded">
                    <ProductPhotoThumb
                      item={liveEditingItem}
                      canEdit={canEditProductPhotos(user, liveEditingItem)}
                      onOpen={() => setPhotoItemId(liveEditingItem.id)}
                      className="h-12 w-12"
                    />
                    <span className="flex-1 min-w-0 text-[11px] text-slate-600 leading-snug">
                      {(liveEditingItem.photoCount || 0) > 0
                        ? `${liveEditingItem.photoCount} foto${(liveEditingItem.photoCount || 0) > 1 ? "s" : ""}. A primeira é a capa da lista.`
                        : "Nenhuma foto ainda."}
                    </span>
                    {((liveEditingItem.photoCount || 0) > 0 || canEditProductPhotos(user, liveEditingItem)) && (
                      <button
                        type="button"
                        onClick={() => setPhotoItemId(liveEditingItem.id)}
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-bold text-slate-700 cursor-pointer"
                      >
                        <Camera size={13} />
                        {canEditProductPhotos(user, liveEditingItem)
                          ? (liveEditingItem.photoCount || 0) > 0 ? "Ver e editar" : "Colocar fotos"
                          : "Ver fotos"}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Anotações Internas / Prateleira</label>
                <input
                  type="text"
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded text-xs outline-none focus:ring-1 focus:ring-blue-500 bg-slate-50 text-slate-900"
                />
              </div>

              <div className="pt-3 border-t border-slate-100 flex gap-2 justify-end">
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-750 hover:bg-slate-50 rounded border border-slate-200 transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {submitting ? "Gravando..." : "Salvar Alterações"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: BAIXA DE ESTOQUE (SAÍDA DE PNEUS) */}
      {showCheckoutModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md p-6 border border-slate-200/85 shadow-2xl animate-scaleUp overflow-y-auto max-h-[90vh] font-sans">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-red-50 text-red-650 flex items-center justify-center border border-red-100/50 shadow-inner">
                  <TrendingDown size={16} className="stroke-[2.5px]" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900 uppercase tracking-wide">Saída de Pneus</h3>
                  <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest leading-none">Baixa de estoque</p>
                </div>
              </div>
              <button 
                type="button" 
                onClick={() => setShowCheckoutModal(false)} 
                className="p-1.5 text-slate-400 hover:text-slate-900 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {errorMsg && (
              <div className="mt-3 bg-red-50 text-red-750 text-xs p-2.5 rounded-xl border border-red-100/80 font-semibold">
                {errorMsg}
              </div>
            )}

            <form onSubmit={handleSaveCheckout} className="mt-4 space-y-4 text-sm text-left">
              <div className="space-y-4">
                <div>
                  <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1.5">
                    Selecionar Pneu / Peça
                  </label>
                  {checkoutSelectedItemRef ? (
                    <div className="flex flex-col gap-3 p-3 rounded-xl border border-gold-300/40 bg-gold-50/30">
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs">
                          <span className="font-mono font-extrabold text-gold-700">{checkoutSelectedItemRef.sku}</span>{" "}
                          <span className="font-bold text-slate-800">{checkoutSelectedItemRef.brand} {checkoutSelectedItemRef.model}</span>{" "}
                          <span className="text-slate-400 font-mono">({checkoutSelectedItemRef.size})</span>
                          {checkoutMultiStore && (
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider">Sai de</span>
                              <StoreChip name={storeNameOf(checkoutSelectedItemRef)} own={isOwnStoreItem(checkoutSelectedItemRef)} />
                            </div>
                          )}
                          {checkoutMultiStore && storeCountOf(checkoutSelectedItemRef) > 1 && (
                            <div className="mt-1 flex items-center gap-1 text-[10px] font-black text-amber-800">
                              <AlertTriangle size={11} className="shrink-0" />
                              Este código está cadastrado em {storeCountOf(checkoutSelectedItemRef)} lojas — confira se é esta.
                            </div>
                          )}
                          <div className="text-[10px] text-slate-500 font-semibold mt-0.5">Saldo disponível: {checkoutSelectedItemRef.quantity} un</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setCheckoutSelectedItemId("")}
                          className="text-[10px] font-black text-red-600 hover:underline cursor-pointer shrink-0 mt-0.5"
                        >
                          Alterar
                        </button>
                      </div>
                      
                      <div className="flex items-end gap-3 mt-2">
                        <div className="w-1/3">
                          <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1.5">
                            Qtd *
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={checkoutSelectedItemRef.quantity}
                            value={checkoutQuantityStr}
                            onChange={e => setCheckoutQuantityStr(e.target.value)}
                            placeholder={`Máx. ${checkoutSelectedItemRef.quantity}`}
                            className="w-full px-3 py-2 text-xs text-slate-800 bg-white border border-slate-200 rounded-xl outline-none focus:ring-4 focus:ring-gold-500/10 focus:border-gold-500 transition-all font-semibold"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={handleAddCheckoutItem}
                          className="flex-1 py-2 bg-emerald-600 text-white rounded-xl text-xs font-extrabold hover:bg-emerald-700 transition-colors shadow-sm flex justify-center items-center gap-1 cursor-pointer"
                        >
                          <Plus size={14} /> Confirmar Item na Lista
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                          <Search size={14} />
                        </div>
                        <input
                          type="text"
                          placeholder="Pesquise por SKU, marca, modelo ou medida..."
                          value={checkoutSearch}
                          onChange={e => setCheckoutSearch(e.target.value)}
                          className="w-full pl-8 pr-3 py-2 text-xs text-slate-800 bg-white border border-slate-200 rounded-xl outline-none focus:ring-4 focus:ring-gold-500/10 focus:border-gold-500 transition-all font-semibold"
                        />
                      </div>
                      <div className="max-h-44 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100 bg-white">
                        {checkoutStockOptions.length === 0 ? (
                          <div className="p-3 text-xs text-slate-400 font-semibold text-center">Nenhum item com saldo disponível encontrado.</div>
                        ) : (
                          checkoutStockOptions.map(item => (
                            <button
                              type="button"
                              key={item.id}
                              onClick={() => {
                                setCheckoutSelectedItemId(item.id);
                                setCheckoutQuantityStr("1");
                              }}
                              className="w-full text-left p-2.5 hover:bg-gold-50/40 transition-colors cursor-pointer flex items-center justify-between gap-2"
                            >
                              <span className="text-xs min-w-0">
                                <span className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-mono font-extrabold text-gold-700 shrink-0">{item.sku}</span>
                                  {checkoutMultiStore && <StoreChip name={storeNameOf(item)} own={isOwnStoreItem(item)} />}
                                </span>
                                <span className="block truncate">
                                  <span className="font-bold text-slate-800">{item.brand} {item.model}</span>{" "}
                                  <span className="text-slate-400 font-mono">({item.size})</span>
                                </span>
                                {checkoutMultiStore && storeCountOf(item) > 1 && (
                                  <span className="block text-[9px] font-black text-amber-800">
                                    Código em {storeCountOf(item)} lojas — confira a loja
                                  </span>
                                )}
                              </span>
                              <span className="text-[10px] font-mono font-bold text-slate-500 shrink-0 text-right">
                                {availableQuantity(item)} un
                                {reservedQuantityOf(item) > 0 && (
                                  <span className="block text-[9px] text-amber-700 font-bold">{reservedQuantityOf(item)} reserv.</span>
                                )}
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-2 border border-slate-200 rounded-xl p-3 bg-slate-50">
                  <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-2">
                    Lista de Itens para Baixa ({checkoutItems.length})
                  </label>
                  
                  {checkoutItems.length === 0 ? (
                    <div className="text-center py-6 border-2 border-dashed border-slate-200 rounded-lg bg-white">
                      <p className="text-xs text-slate-500 font-bold">Nenhum item adicionado ainda.</p>
                      <p className="text-[10px] text-slate-400 mt-1">Pesquise um produto acima e clique em "Confirmar Item na Lista".</p>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2 max-h-48 overflow-y-auto pr-1">
                      {checkoutItems.map(cItem => (
                        <div key={cItem.id} className="flex justify-between items-center p-2.5 bg-white border border-slate-200 rounded-lg shadow-sm">
                          <div className="flex flex-col min-w-0 pr-2">
                            <span className="flex items-center gap-1.5 min-w-0">
                              <span className="font-mono text-xs font-extrabold text-gold-700 truncate">{cItem.itemRef.sku}</span>
                              {checkoutMultiStore && <StoreChip name={storeNameOf(cItem.itemRef)} own={isOwnStoreItem(cItem.itemRef)} />}
                            </span>
                            <span className="text-xs font-bold text-slate-800 truncate">{cItem.itemRef.brand} {cItem.itemRef.model} <span className="font-mono text-slate-400">({cItem.itemRef.size})</span></span>
                          </div>
                          <div className="flex items-center gap-3 shrink-0">
                            <span className="font-mono font-bold text-slate-900 bg-slate-100 px-2 py-0.5 rounded">{cItem.quantity} un</span>
                            <button
                              type="button"
                              onClick={() => handleRemoveCheckoutItem(cItem.id)}
                              className="text-red-500 hover:text-red-700 p-1 cursor-pointer hover:bg-red-50 rounded"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">Motivo da Saída</label>
                <select
                  value={checkoutReason}
                  onChange={(e) => setCheckoutReason(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-gold-500/20 focus:border-gold-500 bg-slate-50 text-slate-900 font-semibold cursor-pointer"
                >
                  <option value="Venda">Venda</option>
                  <option value="Ajuste de Estoque">Ajuste de Estoque</option>
                  <option value="Defeito / Descarte">Defeito / Descarte</option>
                  <option value="Uso Interno">Uso Interno</option>
                  <option value="Outro">Outro</option>
                </select>
              </div>

              {checkoutReason === "Outro" && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">Especificar Outro Motivo</label>
                  <input
                    type="text"
                    placeholder="Ex: Doação, brinde, etc..."
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-gold-500/20 focus:border-gold-500 bg-slate-50 text-slate-900 font-semibold"
                    onChange={(e) => setCheckoutReason(e.target.value)}
                    required
                  />
                </div>
              )}

              {checkoutReason === "Venda" && (
                <div className="bg-slate-50/50 p-3.5 rounded-xl border border-slate-200/80 space-y-3">
                  <span className="block text-[10px] font-black text-slate-500 uppercase tracking-widest font-sans">Identificação do Cliente (Opcional)</span>
                  <div className="space-y-2 font-sans">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-700 uppercase tracking-wide mb-0.5">Nome do Cliente</label>
                      <input
                        type="text"
                        placeholder="Ex: João da Silva"
                        value={checkoutClientName}
                        onChange={(e) => setCheckoutClientName(e.target.value)}
                        list="cadastro-clientes"
                        className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gold-500/20 focus:border-gold-500 bg-white text-slate-900 font-semibold"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-700 uppercase tracking-wide mb-0.5">CPF / CNPJ</label>
                        <input
                          type="text"
                          placeholder="Ex: 000.000.000-00"
                          value={checkoutClientDoc}
                          onChange={(e) => setCheckoutClientDoc(e.target.value)}
                          className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gold-500/20 focus:border-gold-500 bg-white text-slate-900 font-semibold"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-700 uppercase tracking-wide mb-0.5">Placa do Veículo</label>
                        <input
                          type="text"
                          placeholder="Ex: ABC-1234"
                          value={checkoutClientVehicle}
                          onChange={(e) => setCheckoutClientVehicle(e.target.value)}
                          className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-gold-500/20 focus:border-gold-500 bg-white text-slate-900 font-mono font-bold uppercase placeholder:font-normal"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div className="pt-3 border-t border-slate-100 flex gap-2 justify-end">
                <button
                  type="button"
                  onClick={() => setShowCheckoutModal(false)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 rounded-xl border border-slate-200 transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting || checkoutItems.length === 0}
                  className="px-5 py-2 text-xs font-extrabold text-white bg-slate-900 hover:bg-slate-800 rounded-xl disabled:opacity-50 transition-colors cursor-pointer shadow-md flex items-center gap-1.5"
                >
                  {submitting ? "Processando..." : "Confirmar Saída"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: COMPROVANTE / RECIBO DE VENDA */}
      {/* ── Prévia da restauração ────────────────────────────────────
          A tela que faltava. Antes, restaurar era um window.confirm com a
          contagem de itens e um "isso adicionará os registros ao banco" — que
          era literalmente verdade: adicionava, duplicando o estoque inteiro.
          Agora a pessoa vê, item a item, o que vai ser criado, o que vai ser
          atualizado (de quanto para quanto) e o que fica de fora, e só então
          confirma. */}
      {restorePreview && (
        <div className="fixed inset-0 z-60 bg-slate-900/70 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100">
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-wide">
                Conferir antes de restaurar
              </h3>
              <p className="text-[11px] font-bold text-slate-500 mt-1">
                Nada foi gravado ainda. Confira o que vai acontecer com cada pneu.
              </p>
            </div>

            <div className="px-5 py-3 grid grid-cols-3 gap-3 border-b border-slate-100 shrink-0">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
                <span className="block text-[9px] font-black uppercase tracking-widest text-emerald-700">Criar</span>
                <span className="block text-lg font-black font-mono text-emerald-800">{restorePreview.result.created}</span>
              </div>
              <div className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2">
                <span className="block text-[9px] font-black uppercase tracking-widest text-blue-700">Atualizar</span>
                <span className="block text-lg font-black font-mono text-blue-800">{restorePreview.result.updated}</span>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                <span className="block text-[9px] font-black uppercase tracking-widest text-slate-500">Ignorar</span>
                <span className="block text-lg font-black font-mono text-slate-700">{restorePreview.result.skipped}</span>
              </div>
            </div>

            <div className="flex-1 overflow-auto px-5 py-3">
              <table className="w-full text-[11px] min-w-[520px]">
                <thead className="sticky top-0 bg-white">
                  <tr className="text-[9px] uppercase tracking-widest text-slate-400 font-black border-b border-slate-200">
                    <th className="text-left py-2">Código</th>
                    <th className="text-left py-2">Empresa</th>
                    <th className="text-right py-2">Hoje</th>
                    <th className="text-right py-2">Backup</th>
                    <th className="text-left py-2 pl-3">O que acontece</th>
                  </tr>
                </thead>
                <tbody>
                  {restorePreview.result.items.map((it, idx) => (
                    <tr key={`${it.sku}-${idx}`} className="border-b border-slate-50">
                      <td className="py-1.5 font-mono font-bold text-slate-900">{it.sku}</td>
                      <td className="py-1.5 font-bold text-slate-600">{it.companyName || "—"}</td>
                      <td className="py-1.5 text-right font-mono font-bold text-slate-700">
                        {it.currentQuantity === null ? "—" : it.currentQuantity}
                      </td>
                      <td className="py-1.5 text-right font-mono font-bold text-slate-700">{it.backupQuantity}</td>
                      <td className="py-1.5 pl-3">
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wider ${
                            it.action === "CRIAR"
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              : it.action === "ATUALIZAR"
                              ? "bg-blue-50 text-blue-700 border border-blue-200"
                              : "bg-slate-100 text-slate-500 border border-slate-200"
                          }`}
                        >
                          {it.action}
                        </span>
                        {it.note && <span className="ml-2 text-[10px] font-bold text-amber-700">{it.note}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="px-5 py-4 border-t border-slate-100 flex flex-wrap gap-2 justify-end items-center">
              <span className="text-[10px] font-bold text-slate-500 mr-auto max-w-sm">
                Pneus reservados não são soltos: se o backup pedir menos do que está prometido a um
                cliente ou pedido, o saldo para na reserva.
              </span>
              <button
                type="button"
                onClick={() => setRestorePreview(null)}
                className="px-4 py-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 text-[11px] font-black uppercase tracking-wider cursor-pointer transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={submitting || (restorePreview.result.created + restorePreview.result.updated) === 0}
                onClick={confirmRestore}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gold-600 hover:bg-gold-700 disabled:opacity-50 text-white text-[11px] font-black uppercase tracking-wider cursor-pointer transition-colors"
              >
                {submitting ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                Restaurar {restorePreview.result.created + restorePreview.result.updated} itens
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Resultado, depois de gravado. */}
      {restoreDone && (
        <div className="fixed inset-0 z-60 bg-slate-900/70 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-sm p-5 space-y-3">
            <h3 className="text-sm font-black text-slate-900 uppercase tracking-wide">Restauração concluída</h3>
            <p className="text-[12px] font-bold text-slate-600">
              {restoreDone.created} cadastro(s) recriado(s), {restoreDone.updated} atualizado(s)
              {restoreDone.skipped > 0 ? `, ${restoreDone.skipped} ignorado(s)` : ""}. Cada alteração
              ficou registrada na Auditoria com o saldo de antes e o de depois.
            </p>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setRestoreDone(null)}
                className="px-4 py-2 rounded-lg bg-slate-900 text-white text-[11px] font-black uppercase tracking-wider cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {erpSync && (
        <ErpSyncPreviewModal
          result={erpSync.result}
          companyName={erpSync.company.name}
          filter={erpSyncFilter}
          onFilter={setErpSyncFilter}
          busy={isInjecting}
          onCancel={() => setErpSync(null)}
          onConfirm={confirmErpSync}
        />
      )}

      {erpSyncDone && <ErpSyncDoneModal result={erpSyncDone} onClose={() => setErpSyncDone(null)} />}

      {lastSaleReceipt && (
        <div className="fixed inset-0 z-55 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-white rounded-3xl w-full max-w-sm p-6 border border-slate-200 shadow-2xl relative flex flex-col space-y-4 font-sans text-slate-800 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className={`text-xs font-black uppercase tracking-widest flex items-center gap-1.5 ${
                lastSaleReceipt.pendingApproval ? "text-gold-700" : "text-emerald-700"
              }`}>
                <ShoppingBag size={16} />
                {lastSaleReceipt.pendingApproval ? "Pedido enviado" : "Saída Confirmada!"}
              </h3>
              <button 
                onClick={() => setLastSaleReceipt(null)}
                className="p-1 text-slate-400 hover:text-slate-900 rounded-lg transition-colors cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {/* Enquanto o pedido não for aprovado, NADA saiu do estoque — o
                bloco abaixo é a lista do que foi pedido, não um comprovante. */}
            {lastSaleReceipt.pendingApproval && (
              <div className="bg-gold-50 border border-gold-300 text-gold-900 rounded-xl px-3 py-2.5 text-[11px] font-bold leading-relaxed">
                Os pneus ficaram <b>reservados</b> e ninguém mais consegue vendê-los. A baixa só acontece
                quando o dono da loja ou um administrador conferir e liberar, na aba{" "}
                <b>Aprovar Baixas</b>. Este papel ainda não vale como comprovante de saída.
              </div>
            )}

            {/* Thermal Receipt Visual Container */}
            <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200/80 font-mono text-[11px] leading-relaxed shadow-inner max-h-[350px] overflow-y-auto">
              <div className="text-center border-b border-dashed border-slate-300 pb-2.5 mb-2.5">
                <span className="font-bold text-xs uppercase tracking-wider block text-slate-900">{lastSaleReceipt.companyName}</span>
                <span className="text-[9px] text-slate-400 block mt-0.5">{lastSaleReceipt.pendingApproval ? "PEDIDO DE BAIXA — AGUARDANDO APROVAÇÃO" : "COMPROVANTE DE SAÍDA"}</span>
                <span className="text-[9px] text-slate-400 block">{lastSaleReceipt.date}</span>
              </div>

              <div className="space-y-2 text-slate-700">
                <p><strong>ITENS:</strong></p>
                {lastSaleReceipt.items?.map((item: any, idx: number) => (
                  <div key={idx} className="pb-1.5 border-b border-dashed border-slate-200 last:border-0">
                    <div>[{item.sku}] {item.brand} {item.model} (Medida: {item.size})</div>
                    <div className="flex justify-between mt-0.5">
                      <span>{item.quantity} un x R$ {item.priceUnit.toFixed(2).replace(".", ",")}</span>
                      <span>R$ {item.total.toFixed(2).replace(".", ",")}</span>
                    </div>
                  </div>
                ))}
                <div className="flex justify-between font-bold text-xs text-slate-900 border-t border-dashed border-slate-300 pt-1.5 mt-1.5">
                  <span>TOTAL GERAL:</span>
                  <span>R$ {lastSaleReceipt.totalAmount?.toFixed(2).replace(".", ",") || "0,00"}</span>
                </div>
              </div>

              {(lastSaleReceipt.clientName || lastSaleReceipt.clientDoc || lastSaleReceipt.clientVehicle) && (
                <div className="border-t border-dashed border-slate-300 pt-2.5 mt-2.5 text-slate-700">
                  <strong>CLIENTE:</strong><br />
                  {lastSaleReceipt.clientName && <span>Nome: {lastSaleReceipt.clientName}<br /></span>}
                  {lastSaleReceipt.clientDoc && <span>Doc: {lastSaleReceipt.clientDoc}<br /></span>}
                  {lastSaleReceipt.clientVehicle && <span>Placa: {lastSaleReceipt.clientVehicle}<br /></span>}
                </div>
              )}

              <div className="text-center border-t border-dashed border-slate-300 pt-2.5 mt-2.5 text-[9px] text-slate-400">
                Operador: {lastSaleReceipt.userName}
              </div>
            </div>

            {/* Print trigger buttons */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setLastSaleReceipt(null)}
                className="px-4 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-50 border border-slate-200 rounded-xl transition-all cursor-pointer"
              >
                Concluir
              </button>
              <button
                type="button"
                onClick={() => handlePrintReceipt(lastSaleReceipt)}
                className="px-4 py-2.5 text-xs font-extrabold text-white bg-slate-900 hover:bg-slate-800 rounded-xl shadow-md transition-all cursor-pointer flex items-center justify-center gap-1.5"
              >
                Imprimir Recibo
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: CLEAR STOCK CONFIRMATION (admins pick which company; alimentadores are always scoped to their own) */}
      {showClearConfirmModal && (() => {
        const clearIsAllCompanies = isAdmin && clearTargetCompanyId === CLEAR_ALL_COMPANIES;
        const clearTargetCompanyName = companies.find(c => c.id === clearTargetCompanyId)?.name || "";
        const clearSelectionPending = isAdmin && !clearTargetCompanyId;
        const clearScopeDescription = !isAdmin
          ? "todos os pneus/peças pertencentes à sua filial"
          : clearIsAllCompanies
          ? "TODOS os pneus/peças de TODAS as empresas cadastradas no sistema"
          : clearTargetCompanyName
          ? `todos os pneus/peças da empresa "${clearTargetCompanyName}"`
          : "os pneus/peças da empresa que você selecionar abaixo";

        return (
        <div className="fixed inset-0 z-55 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md p-6 border border-slate-200 shadow-2xl animate-scaleUp max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-lg font-bold text-red-650 flex items-center gap-1.5">
                <AlertTriangle size={20} /> {isAdmin ? "Excluir Estoque de uma Empresa?" : "Excluir Todo o Estoque?"}
              </h3>
              <button
                onClick={() => setShowClearConfirmModal(false)}
                className="p-1 text-slate-400 hover:text-slate-900 rounded"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-4 py-4 text-xs text-slate-700">
              <p>
                <strong>ATENÇÃO!</strong> Esta ação irá apagar permanentemente {clearScopeDescription}.
              </p>
              <p className="bg-red-50 text-red-700 p-3 rounded-lg border border-red-100 font-semibold leading-relaxed">
                Todas as exclusões serão registradas individualmente no histórico de auditoria para segurança.
              </p>

              {isAdmin && (
                <div className="space-y-1.5">
                  <label className="block font-bold text-slate-800 uppercase tracking-wide">
                    Qual estoque você deseja apagar?
                  </label>
                  <select
                    value={clearTargetCompanyId}
                    onChange={(e) => setClearTargetCompanyId(e.target.value)}
                    className="w-full px-3.5 py-2 border border-slate-200 rounded-xl text-xs outline-none focus:ring-4 focus:ring-red-500/10 focus:border-red-500 font-bold bg-slate-50/50 cursor-pointer"
                  >
                    <option value="" disabled>Selecione uma empresa...</option>
                    {companies.map(comp => (
                      <option key={comp.id} value={comp.id}>{comp.name}</option>
                    ))}
                    <option value={CLEAR_ALL_COMPANIES}>⚠️ TODAS AS EMPRESAS (ação total)</option>
                  </select>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block font-bold text-slate-800 uppercase tracking-wide">
                  Digite <span className="font-mono text-red-650 bg-red-50/50 px-1 py-0.5 rounded font-black border border-red-200">APAGAR</span> abaixo para prosseguir:
                </label>
                <input
                  type="text"
                  placeholder="APAGAR"
                  value={clearConfirmText}
                  onChange={(e) => setClearConfirmText(e.target.value)}
                  className="w-full px-3.5 py-2 border border-slate-200 rounded-xl text-xs outline-none focus:ring-4 focus:ring-red-500/10 focus:border-red-500 font-bold uppercase tracking-wider bg-slate-50/50 placeholder:text-slate-300"
                />
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex gap-2 justify-end">
              <button
                type="button"
                onClick={() => setShowClearConfirmModal(false)}
                className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 rounded-xl border border-slate-200 transition-all cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={clearConfirmText.trim().toUpperCase() !== "APAGAR" || submitting || clearSelectionPending}
                onClick={async () => {
                  if (onClearStock) {
                    setSubmitting(true);
                    try {
                      const scopeCompanyId = isAdmin
                        ? (clearIsAllCompanies ? undefined : clearTargetCompanyId)
                        : undefined; // handleClearCompanyStock always scopes alimentadores to their own company
                      await onClearStock(scopeCompanyId);
                      setShowClearConfirmModal(false);
                    } catch (err: any) {
                      alert(err.message || "Erro ao apagar o estoque.");
                    } finally {
                      setSubmitting(false);
                    }
                  }
                }}
                className="px-5 py-2 text-xs font-extrabold text-white bg-red-650 hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed rounded-xl transition-all cursor-pointer shadow-md shadow-red-600/10"
              >
                {submitting ? "Excluindo..." : "Sim, Apagar Estoque"}
              </button>
            </div>
          </div>
        </div>
        );
      })()}

      {/* MODAL: BARCODE SCANNER VIA CAMERA */}
      {showScannerModal && (
        <div className="fixed inset-0 z-55 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-[#0b0f19] text-white rounded-3xl w-full max-w-sm p-6 border border-slate-800 shadow-2xl relative flex flex-col space-y-4 font-sans max-h-[90vh] overflow-y-auto">
            <style>{`
              @keyframes scanLaser {
                0% { top: 15%; opacity: 0.3; }
                50% { top: 85%; opacity: 1; }
                100% { top: 15%; opacity: 0.3; }
              }
              .animate-laserLine {
                animation: scanLaser 2s infinite linear;
              }
            `}</style>
            
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
              <h3 className="text-xs font-black text-gold-400 uppercase tracking-widest flex items-center gap-2">
                <Camera size={16} /> Escanear Código
              </h3>
              <button 
                onClick={handleCloseScanner}
                className="p-1 text-slate-400 hover:text-white hover:bg-slate-800/80 rounded-lg transition-colors cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 flex flex-col items-center justify-center min-h-[250px] relative rounded-2xl bg-slate-950 overflow-hidden border border-slate-800">
              {scannerLoading && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#0b0f19]/90 z-10 text-xs text-slate-300">
                  <Loader2 className="animate-spin text-gold-500" size={24} />
                  Iniciando câmera...
                </div>
              )}

              {scannerError && (
                <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center gap-3 bg-[#0b0f19]/95 z-10 text-xs text-red-400">
                  <AlertTriangle size={24} className="text-red-500" />
                  <p className="font-semibold leading-relaxed">{scannerError}</p>
                  <button 
                    onClick={handleOpenScanner}
                    className="px-3.5 py-1.5 bg-slate-850 hover:bg-slate-800 text-gold-400 rounded-xl font-bold uppercase tracking-wider text-[9px] border border-slate-700/50 cursor-pointer"
                  >
                    Tentar Novamente
                  </button>
                </div>
              )}

              <div id="scanner-reader" className="w-full h-full"></div>

              {/* Laser line overlay animation */}
              {!scannerLoading && !scannerError && (
                <div className="absolute left-0 right-0 top-1/2 h-0.5 bg-red-500/80 shadow-[0_0_8px_#ef4444] animate-laserLine z-10 pointer-events-none"></div>
              )}
            </div>

            <div className="text-center text-[10px] text-slate-400 font-bold leading-relaxed">
              Aponte a câmera traseira do celular para o código de barras do pneu. O sistema irá bipar e carregar o produto na busca.
            </div>
          </div>
        </div>
      )}

      {/* MODAL: BACKUP RESTORE */}
      {showBackupRestoreModal && (
        <div className="fixed inset-0 z-55 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md p-6 border border-slate-200 shadow-2xl animate-scaleUp max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-lg font-bold text-slate-900 flex items-center gap-1.5">
                <Archive size={20} className="text-gold-600" /> Restauração de Backup
              </h3>
              <button 
                onClick={() => setShowBackupRestoreModal(false)} 
                className="p-1 text-slate-400 hover:text-slate-900 rounded"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-4 py-4 text-xs text-slate-700">
              <p>
                Restaure os dados de estoque a partir de uma cópia de segurança local ou envie um arquivo JSON de backup.
              </p>

              {/* Action 1: Local Storage Backup */}
              <div className="p-3 border border-slate-200 rounded-xl hover:border-gold-300 transition-all space-y-2">
                <p className="font-bold text-slate-900">1. Cópia de Segurança Local (Local Storage)</p>
                {(() => {
                  const localDataStr = localStorage.getItem(`stock_backup_data_${user.uid}`);
                  if (!localDataStr) {
                    return <span className="text-[10px] text-slate-400 italic">Nenhum backup automático diário encontrado no navegador.</span>;
                  }
                  try {
                    const parsed = JSON.parse(localDataStr);
                    return (
                      <div className="space-y-2">
                        <div className="bg-slate-50 p-2 rounded border text-[10px] space-y-0.5">
                          <p>📅 <strong>Data:</strong> {new Date(parsed.date).toLocaleString()}</p>
                          <p>📦 <strong>Total de Itens:</strong> {parsed.items?.length || 0}</p>
                          <p>👤 <strong>Responsável:</strong> {parsed.userEmail}</p>
                        </div>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => openRestorePreview(parsed.items || [])}
                          className="w-full py-1.5 bg-gold-600 hover:bg-gold-700 text-white font-extrabold rounded-lg text-[10px] uppercase shadow-sm transition-all cursor-pointer"
                        >
                          Conferir e Restaurar Cópia do Navegador
                        </button>
                      </div>
                    );
                  } catch {
                    return <span className="text-[10px] text-red-500 font-bold">Erro ao processar backup do navegador.</span>;
                  }
                })()}
              </div>

              {/* Action 2: Upload JSON file */}
              <div className="p-3 border border-slate-200 rounded-xl hover:border-gold-300 transition-all space-y-2">
                <p className="font-bold text-slate-900 font-sans">2. Upload de Arquivo de Backup (.json)</p>
                <input
                  type="file"
                  accept=".json"
                  className="w-full text-[10px] file:mr-2 file:py-1 file:px-2.5 file:rounded-lg file:border file:border-slate-200 file:text-[10px] file:font-black file:bg-slate-50 file:text-slate-700 hover:file:bg-slate-100 cursor-pointer"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    
                    const reader = new FileReader();
                    reader.onload = async (event) => {
                      try {
                        const json = JSON.parse(event.target?.result as string);
                        // Aceita o arquivo do dia ({ items }), o do Fechamento e o
                        // backup completo do administrador ({ stock }).
                        const items = Array.isArray(json) ? json : (json.items ?? json.stock);
                        if (!Array.isArray(items)) {
                          throw new Error("Formato inválido. O arquivo JSON deve ser um array ou conter uma propriedade 'items' ou 'stock'.");
                        }
                        
                        await openRestorePreview(items);
                      } catch (err: any) {
                        alert("Erro ao ler JSON: " + (err.message || err));
                      }
                    };
                    reader.readAsText(file);
                  }}
                />
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex gap-2 justify-end">
              <button
                type="button"
                onClick={() => setShowBackupRestoreModal(false)}
                className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 rounded-xl border border-slate-200 transition-all cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Ficha do pneu: o clicado e o mesmo pneu (mesmo código) nas outras
          lojas. Custo e dados da compra só para admin e dono. */}
      {detailId && (() => {
        const clicked = items.find(i => i.id === detailId) || (allItems || []).find(i => i.id === detailId);
        if (!clicked) return null;
        const sameTire = (allItems || items).filter(i => i.id !== clicked.id && !!clicked.sku && i.sku === clicked.sku);
        return (
          <TireDetail
            docs={[clicked, ...sameTire]}
            focusDocId={clicked.id}
            companies={companies}
            viewer={user}
            showCost={isCostStaff(user)}
            movements={movements}
            onClose={() => setDetailId(null)}
            onOpenPhotos={(doc) => { setDetailId(null); setPhotoItemId(doc.id); }}
          />
        );
      })()}

      {/* Fotos do pneu — por cima de tudo, inclusive da ficha do produto. */}
      {photoItem && (
        <ProductPhotosModal item={photoItem} user={user} onClose={() => setPhotoItemId(null)} />
      )}

    </div>
  );
}
