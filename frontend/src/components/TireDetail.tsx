import React, { useEffect, useMemo, useState } from "react";
import { Camera, ClipboardList, FileText, History, Loader2, Lock, Package, Store, Tag, Wallet, X } from "lucide-react";
import type { Company, MovementLog, ProductPhoto, StockItem } from "../types";
import {
  availableQuantity,
  effectivePrices,
  formatBRL,
  minStockOf,
  promoUntilLabel,
  reservedQuantityOf,
  toMillis
} from "../utils";
import { useToday } from "../hooks/useToday";
import { loadProductPhotos, photoErrorMessage } from "../utils/productPhotos";
import { isProductLine, lineLabel, productLineOf } from "../utils/productLine";
import {
  DOT_OLD_MONTHS,
  DOT_WARN_MONTHS,
  TRUCK_POSITIONS,
  TUBE_TYPES,
  dotAgeLabel,
  dotAgeMonths,
  dotLabel,
  isHeavyTruckTire,
  isTubeType,
  tireSpecOf
} from "../utils/tireSpec";
import { TIRE_PLACEHOLDER } from "./ProductPhotos";
import StoreChip from "./StoreChip";

// ─────────────────────────────────────────────────────────────────
// FICHA DO PNEU
//
// Tudo o que o sistema sabe de UM pneu numa janela só: fotos grandes,
// descrição, ficha técnica, preço e saldo em cada loja que tem o cadastro e,
// para quem está logado, as últimas movimentações. Pedido do dono em
// 09/12/2026: "clicar em um pneu e ver as informações completas dele —
// evidenciar o pneu".
//
// O MESMO pneu é o mesmo código (SKU) em cada loja: é assim que o Estoque
// Unificado e o Catálogo já juntam as lojas. Quem chama entrega a lista.
//
// Quem vê o quê:
//   • consulta pública (sem login): fotos, descrição, ficha, preço e o saldo
//     LIVRE de cada loja — o mesmo que o cartão do catálogo já mostra;
//   • logado (vendedor, dono, admin): + reservado e saldo físico, DOT,
//     observações, estoque mínimo, cadastro e últimas movimentações;
//   • quem vê custo (admin e dono), nas telas internas: + custo, margem e os
//     dados da compra (NF/pedido, fornecedor). O valor das movimentações não
//     aparece aqui: o de uma entrada é custo.
// ─────────────────────────────────────────────────────────────────

interface TireDetailProps {
  // O mesmo pneu (mesmo código) em cada loja que tem cadastro dele.
  docs: StockItem[];
  // O que foi clicado; sem ele, o da loja de quem vê, ou o primeiro.
  focusDocId?: string;
  companies?: Company[];
  // Ausente/null = consulta pública.
  viewer?: { uid?: string; role?: string; companyId?: string } | null;
  // Custo, margem e dados da compra — só admin e dono, nas telas internas.
  showCost?: boolean;
  // Movimentos já carregados na tela (as mais recentes).
  movements?: MovementLog[];
  onClose: () => void;
  // "Fotos" — abre a janela de fotos de sempre (para colocar/tirar).
  onOpenPhotos?: (doc: StockItem) => void;
}

const MOVEMENT_LABEL: Record<string, string> = {
  ENTRADA: "Entrada",
  SAIDA: "Saída",
  IMPORTACAO: "Importação",
  AJUSTE: "Ajuste",
  TRANSFERENCIA_SAIDA: "Transferência (saída)",
  TRANSFERENCIA_ENTRADA: "Transferência (entrada)"
};

const fmtDateTime = (ms: number) =>
  ms ? new Date(ms).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
const fmtDay = (ms: number) => (ms ? new Date(ms).toLocaleDateString("pt-BR") : "—");

export default function TireDetail({
  docs,
  focusDocId,
  companies = [],
  viewer = null,
  showCost = false,
  movements = [],
  onClose,
  onOpenPhotos
}: TireDetailProps) {
  const today = useToday();
  const isPublic = !viewer;
  const ownCompanyId = viewer?.companyId || "";
  const companyName = (doc: StockItem) =>
    doc.companyName || companies.find(c => c.id === doc.companyId)?.name || "Loja";

  // O documento que manda no título e na ficha: o clicado, o da loja de quem
  // vê, ou o primeiro.
  const main: StockItem =
    docs.find(d => d.id === focusDocId) || docs.find(d => !!ownCompanyId && d.companyId === ownCompanyId) || docs[0];

  // Lojas: a de quem vê primeiro, depois por nome. Na consulta pública só as
  // que têm pneu livre — igual ao cartão do catálogo.
  const stores: StockItem[] = useMemo(() => {
    const list = docs.filter(d => !isPublic || availableQuantity(d) > 0);
    return [...list].sort((a, b) => {
      const ao = a.companyId === ownCompanyId ? 0 : 1;
      const bo = b.companyId === ownCompanyId ? 0 : 1;
      return ao - bo || companyName(a).localeCompare(companyName(b));
    });
  }, [docs, isPublic, ownCompanyId, companies]);

  const totalFree = docs.reduce((acc, d) => acc + availableQuantity(d), 0);
  const storesWithFree = docs.filter(d => availableQuantity(d) > 0).length;
  const promos = docs.map(d => ({ d, p: effectivePrices(d, today) })).filter(x => !!x.p.promo && availableQuantity(x.d) > 0);

  // ── Fotos: as do documento que tem foto (o principal, se tiver) ──
  const photoDoc: StockItem | null =
    [main, ...docs].find(d => !!d && (Number(d.photoCount) || 0) > 0) || null;
  const [photos, setPhotos] = useState<ProductPhoto[] | null>(photoDoc ? null : []);
  const [photoError, setPhotoError] = useState("");
  const [photoIndex, setPhotoIndex] = useState(0);
  useEffect(() => {
    if (!photoDoc) { setPhotos([]); return; }
    let cancelled = false;
    setPhotos(null);
    setPhotoError("");
    loadProductPhotos(photoDoc.id)
      .then(list => { if (!cancelled) { setPhotos(list); setPhotoIndex(0); } })
      .catch(err => { if (!cancelled) { setPhotoError(photoErrorMessage(err, false)); setPhotos([]); } });
    return () => { cancelled = true; };
  }, [photoDoc?.id]);
  // Sem foto carregada: a capa pequena da lista, a imagem antiga por link, ou
  // o pneu desenhado.
  const fallbackSrc = photoDoc?.photoThumb || main.imageUrl || "";
  const currentPhoto = photos && photos.length ? photos[Math.min(photoIndex, photos.length - 1)] : null;

  // Esc fecha.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // ── Ficha técnica ──
  // Posição, lonas, índice e câmara são do PNEU (iguais em toda loja), mas só
  // a loja que preencheu a ficha tem os campos: vale o documento mais
  // completo, com o principal desempatando. DOT, observação, estoque mínimo e
  // compra são de CADA loja (lotes e prateleiras diferentes) — saem por loja.
  const filled = (d: StockItem) =>
    (d.truckPosition ? 1 : 0) + (Number(d.plyRating) > 0 ? 1 : 0) + ((d.loadIndex || "").trim() ? 1 : 0) +
    (d.tubeType ? 1 : 0) + (isProductLine(d.line) ? 1 : 0) + ((d.description || "").trim() ? 1 : 0);
  const specDoc: StockItem = docs.reduce((best, d) => (filled(d) > filled(best) ? d : best), main);
  const spec = tireSpecOf(specDoc);
  const line = productLineOf(specDoc);
  const heavy = isHeavyTruckTire(specDoc) || spec.positionFromForm;
  const position = TRUCK_POSITIONS.find(p => p.id === spec.position)?.label || null;
  const tube = TUBE_TYPES.find(t => t.id === spec.tube)?.label || null;
  const construction =
    spec.construction === "RADIAL" ? "Radial" : spec.construction === "CONVENCIONAL" ? "Convencional (diagonal)" : null;
  type SpecRow = { label: string; value: string | null; fromForm?: boolean; hint?: string };
  const specRows: SpecRow[] = [
    { label: "Medida", value: main.size || null, fromForm: true },
    { label: "Linha", value: lineLabel(line), fromForm: isProductLine(specDoc.line), hint: "pela medida" },
    { label: "Construção", value: construction, fromForm: false, hint: "pela medida" },
    ...(heavy ? [{ label: "Posição", value: position, fromForm: spec.positionFromForm, hint: "lida da descrição" }] : []),
    { label: "Lonas", value: spec.ply ? `${spec.ply} lonas (${spec.ply}PR)` : null, fromForm: Number(specDoc.plyRating) > 0, hint: "lido da descrição" },
    { label: "Índice de carga", value: spec.loadIndex, fromForm: !!(specDoc.loadIndex || "").trim(), hint: "lido da descrição" },
    { label: "Câmara", value: tube, fromForm: isTubeType(specDoc.tubeType), hint: "pela medida" }
  ];
  const manyStores = docs.length > 1;
  // DOT e observações por loja (só as que têm).
  const dotsByStore = docs
    .map(d => ({ d, spec: tireSpecOf(d) }))
    .filter(x => x.spec.dots.length > 0);
  const notesByStore = docs.filter(d => (d.notes || "").trim());

  // ── Últimas movimentações (das já carregadas na tela) ──
  const recent: MovementLog[] = useMemo(() => {
    if (isPublic || movements.length === 0) return [];
    const ids = new Set(docs.map(d => d.id));
    const keys = new Set(docs.map(d => `${d.companyId || ""}|${(d.sku || "").toUpperCase()}`));
    return movements
      .filter(m =>
        (m.stockItemId && ids.has(m.stockItemId)) ||
        (!m.stockItemId && keys.has(`${m.companyId || ""}|${(m.sku || "").toUpperCase()}`))
      )
      .sort((a, b) => toMillis(b.timestamp) - toMillis(a.timestamp))
      .slice(0, 10);
  }, [isPublic, movements, docs]);

  const title = `${main.brand || ""} ${main.model || ""}`.trim();
  // A descrição é do pneu: a do principal, ou a de qualquer loja que tenha.
  const description = ((main.description || "").trim() || docs.map(d => (d.description || "").trim()).find(Boolean) || "");

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Ficha do pneu ${main.size} ${title}`}
        data-tire-detail
        className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[94vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        {/* Cabeçalho fixo: o fechar fica sempre ao alcance, mesmo rolando. */}
        <div className="sticky top-0 z-10 bg-white/95 backdrop-blur border-b border-slate-100 px-4 sm:px-5 py-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-black uppercase tracking-widest text-gold-700 flex items-center gap-1">
              <ClipboardList size={11} /> Ficha do pneu
            </p>
            <h2 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight leading-none mt-1">{main.size || "—"}</h2>
            <p className="text-sm font-black uppercase tracking-wide text-slate-600 mt-1 break-words">{title || "—"}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar a ficha"
            className="shrink-0 p-2 -mr-1 rounded-xl text-slate-400 hover:text-slate-800 hover:bg-slate-100 cursor-pointer"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-5">
          {/* ── Foto + resumo ── */}
          <div className="grid grid-cols-1 sm:grid-cols-[230px_1fr] gap-4">
            <div>
              <div className="relative aspect-square w-full max-w-[260px] mx-auto sm:mx-0 rounded-2xl border border-slate-200 bg-slate-50 overflow-hidden flex items-center justify-center">
                {photos === null ? (
                  <Loader2 size={22} className="animate-spin text-slate-300" />
                ) : currentPhoto ? (
                  <img src={currentPhoto.dataUrl} alt={`Foto do pneu ${main.size}`} className="h-full w-full object-contain bg-white" />
                ) : fallbackSrc ? (
                  <img src={fallbackSrc} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                ) : (
                  <div className="flex flex-col items-center gap-2 text-slate-300">
                    <img src={TIRE_PLACEHOLDER} alt="" className="h-20 w-20 opacity-60" />
                    <span className="text-[10px] font-black uppercase tracking-wider">Sem foto</span>
                  </div>
                )}
              </div>
              {photos && photos.length > 1 && (
                <div className="flex gap-1.5 mt-2 justify-center sm:justify-start">
                  {photos.map((p, i) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPhotoIndex(i)}
                      aria-label={`Foto ${i + 1}`}
                      className={`h-12 w-12 rounded-lg overflow-hidden border-2 cursor-pointer ${i === photoIndex ? "border-gold-500" : "border-slate-200 opacity-70 hover:opacity-100"}`}
                    >
                      <img src={p.dataUrl} alt="" className="h-full w-full object-cover" />
                    </button>
                  ))}
                </div>
              )}
              {photoError && <p className="mt-1 text-[10px] font-semibold text-amber-700">{photoError}</p>}
              {onOpenPhotos && !isPublic && (
                <button
                  type="button"
                  onClick={() => onOpenPhotos(photoDoc || main)}
                  className="mt-2 inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-slate-500 hover:text-gold-700 cursor-pointer"
                >
                  <Camera size={11} /> {photoDoc ? "Ver / mudar fotos" : "Colocar fotos"}
                </button>
              )}
            </div>

            <div className="space-y-3 min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                {main.sku && (
                  <span className="font-mono text-[11px] font-black text-gold-700 bg-gold-400/10 border border-gold-500/20 rounded-lg px-2 py-0.5 uppercase tracking-wider">
                    {main.sku}
                  </span>
                )}
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-600 bg-slate-100 border border-slate-200 rounded-lg px-2 py-0.5">
                  {lineLabel(line)}
                </span>
                {promos.length > 0 && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-white bg-rose-600 border border-rose-700 rounded-lg px-2 py-0.5">
                    <Tag size={10} /> Em promoção
                  </span>
                )}
              </div>

              <div className={`rounded-xl border p-3 ${totalFree > 0 ? "border-emerald-200 bg-emerald-50/60" : "border-slate-200 bg-slate-50"}`}>
                <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">Disponível agora</p>
                <p className={`text-xl font-black ${totalFree > 0 ? "text-emerald-800" : "text-slate-400"}`}>
                  {totalFree > 0 ? `${totalFree} un` : "Sem estoque livre"}
                  {totalFree > 0 && (
                    <span className="ml-2 text-xs font-bold text-emerald-700/80">em {storesWithFree} loja{storesWithFree > 1 ? "s" : ""}</span>
                  )}
                </p>
              </div>

              {description && (
                <div>
                  <p className="text-[10px] font-black uppercase tracking-wider text-slate-500 flex items-center gap-1"><FileText size={11} /> Descrição</p>
                  <p className="text-sm font-semibold text-slate-700 mt-0.5 whitespace-pre-line break-words">{description}</p>
                </div>
              )}
              {!isPublic && notesByStore.length > 0 && (
                <div data-detail="observacoes">
                  <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">Observações / localização</p>
                  <div className="mt-0.5 space-y-1">
                    {notesByStore.map(d => (
                      <p key={d.id} className="text-xs font-semibold text-slate-600 whitespace-pre-line break-words">
                        {manyStores && <span className="mr-1 font-black text-slate-500">{companyName(d)}:</span>}
                        {(d.notes || "").trim()}
                      </p>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* ── Preço e saldo por loja ── */}
          <section>
            <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-700 mb-1.5 flex items-center gap-1">
              <Store size={12} /> {isPublic ? "Onde tem e preço" : "Lojas: saldo e preço"}
            </h3>
            {stores.length === 0 ? (
              <p className="text-xs font-bold text-slate-400 py-2">Nenhuma loja com este pneu livre agora.</p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table data-detail="lojas" className="w-full text-xs">
                  <thead className="bg-slate-50 text-[9px] font-black uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="text-left px-2.5 py-2">Loja</th>
                      <th className="text-center px-2 py-2">Livre</th>
                      {!isPublic && <th className="text-center px-2 py-2">Reservado</th>}
                      {!isPublic && <th className="text-center px-2 py-2">Saldo</th>}
                      <th className="text-right px-2 py-2">À vista</th>
                      <th className="text-right px-2 py-2">A prazo</th>
                      {showCost && <th className="text-right px-2 py-2">Custo</th>}
                      {showCost && <th className="text-right px-2.5 py-2">Margem</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {stores.map(d => {
                      const { cash, installment, promo } = effectivePrices(d, today);
                      const free = availableQuantity(d);
                      const reserved = reservedQuantityOf(d);
                      const cost = Number(d.costPrice) > 0 ? Number(d.costPrice) : 0;
                      const margin = cost > 0 && cash > 0 ? ((cash - cost) / cash) * 100 : null;
                      return (
                        <tr key={d.id} className={reserved > 0 && !isPublic ? "bg-amber-50/60" : ""}>
                          <td className="px-2.5 py-2"><StoreChip name={companyName(d)} own={!!ownCompanyId && d.companyId === ownCompanyId} /></td>
                          <td className={`text-center px-2 py-2 font-black ${free > 0 ? "text-emerald-700" : "text-slate-300"}`}>{free}</td>
                          {!isPublic && (
                            <td className="text-center px-2 py-2">
                              {reserved > 0 ? (
                                <span className="inline-flex items-center gap-0.5 font-black text-amber-700"><Lock size={10} /> {reserved}</span>
                              ) : <span className="text-slate-300">—</span>}
                            </td>
                          )}
                          {!isPublic && <td className="text-center px-2 py-2 font-bold text-slate-600">{Number(d.quantity) || 0}</td>}
                          <td className="text-right px-2 py-2 whitespace-nowrap">
                            {cash > 0 ? (
                              <span className={`font-black ${promo ? "text-rose-600" : "text-emerald-700"}`}>
                                {promo && <span className="mr-1 text-[10px] font-semibold text-slate-400 line-through">{formatBRL(promo.normalCash)}</span>}
                                {formatBRL(cash)}
                              </span>
                            ) : <span className="text-slate-300">sem preço</span>}
                            {promo && <span className="block text-[9px] font-bold text-rose-500">{promoUntilLabel(promo.until, today).toLowerCase()}</span>}
                          </td>
                          <td className="text-right px-2 py-2 whitespace-nowrap font-bold text-slate-700">{installment > 0 ? formatBRL(installment) : "—"}</td>
                          {showCost && <td className="text-right px-2 py-2 whitespace-nowrap font-mono text-slate-700">{cost > 0 ? formatBRL(cost) : <span className="text-slate-300">—</span>}</td>}
                          {showCost && (
                            <td className={`text-right px-2.5 py-2 whitespace-nowrap font-black ${margin === null ? "text-slate-300" : margin < 10 ? "text-red-600" : "text-slate-700"}`}>
                              {margin === null ? "—" : `${margin.toFixed(1).replace(".", ",")}%`}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* ── Ficha técnica ── */}
          <section>
            <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-700 mb-1.5 flex items-center gap-1">
              <Package size={12} /> Ficha técnica
            </h3>
            <dl data-detail="ficha" className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {specRows.map(r => (
                <div key={r.label} className="rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2">
                  <dt className="text-[9px] font-black uppercase tracking-wider text-slate-400">{r.label}</dt>
                  <dd className="text-xs font-black text-slate-800 mt-0.5">
                    {r.value || <span className="font-semibold text-slate-300">não informado</span>}
                    {r.value && !r.fromForm && r.hint && <span className="block text-[9px] font-semibold italic text-slate-400">{r.hint}</span>}
                  </dd>
                </div>
              ))}
              {!isPublic && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2">
                  <dt className="text-[9px] font-black uppercase tracking-wider text-slate-400">
                    Estoque mínimo{manyStores ? ` · ${companyName(main)}` : ""}
                  </dt>
                  <dd className="text-xs font-black text-slate-800 mt-0.5">
                    {minStockOf(main)} un
                    {!(Number(main.minStock) > 0) && <span className="block text-[9px] font-semibold italic text-slate-400">padrão do sistema</span>}
                  </dd>
                </div>
              )}
            </dl>
            {/* DOT: a idade de cada lote, por loja (cada loja tem os seus) — só
                para quem está logado: a consulta pública não mostra. */}
            {!isPublic && (
              <div data-detail="dot" className="mt-2 rounded-xl border border-slate-200 px-3 py-2">
                <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">DOT (fabricação dos lotes)</p>
                {dotsByStore.length === 0 ? (
                  <p className="text-xs font-semibold text-slate-300 mt-0.5">não informado</p>
                ) : (
                  <div className="mt-1 space-y-1.5">
                    {dotsByStore.map(({ d, spec: s }) => (
                      <div key={d.id} className="flex flex-wrap items-center gap-1.5">
                        {manyStores && <StoreChip name={companyName(d)} own={!!ownCompanyId && d.companyId === ownCompanyId} />}
                        {s.dots.map(code => {
                          const months = dotAgeMonths(code);
                          const tone =
                            months >= DOT_OLD_MONTHS ? "bg-rose-50 text-rose-700 border-rose-200"
                            : months >= DOT_WARN_MONTHS ? "bg-amber-50 text-amber-800 border-amber-200"
                            : "bg-slate-50 text-slate-700 border-slate-200";
                          return (
                            <span key={code} className={`rounded-lg border px-2 py-0.5 text-[11px] font-black ${tone}`}>
                              {code} · {dotLabel(code)} <span className="font-semibold">({dotAgeLabel(code)})</span>
                            </span>
                          );
                        })}
                        {s.dotsFromNotes && <span className="text-[9px] font-semibold italic text-slate-400">lido das observações</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* ── Compra e cadastro (custo é privado: só admin e dono) ── */}
          {!isPublic && (
            <section>
              <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-700 mb-1.5 flex items-center gap-1">
                <Wallet size={12} /> Cadastro{showCost ? " e compra" : ""}{manyStores ? ` · ${companyName(main)}` : ""}
              </h3>
              <dl className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                {showCost && (
                  <>
                    <div className="rounded-xl border border-slate-200 px-3 py-2">
                      <dt className="text-[9px] font-black uppercase tracking-wider text-slate-400">NF / pedido</dt>
                      <dd className="font-bold text-slate-800 mt-0.5 break-words">{(main.purchaseDoc || "").trim() || <span className="text-slate-300">—</span>}</dd>
                    </div>
                    <div className="rounded-xl border border-slate-200 px-3 py-2">
                      <dt className="text-[9px] font-black uppercase tracking-wider text-slate-400">Fornecedor</dt>
                      <dd className="font-bold text-slate-800 mt-0.5 break-words">{(main.supplier || "").trim() || <span className="text-slate-300">—</span>}</dd>
                    </div>
                    {(main.purchaseNote || "").trim() && (
                      <div className="rounded-xl border border-slate-200 px-3 py-2 col-span-2 sm:col-span-1">
                        <dt className="text-[9px] font-black uppercase tracking-wider text-slate-400">Obs. da compra</dt>
                        <dd className="font-semibold text-slate-700 mt-0.5 break-words">{main.purchaseNote}</dd>
                      </div>
                    )}
                  </>
                )}
                <div className="rounded-xl border border-slate-200 px-3 py-2">
                  <dt className="text-[9px] font-black uppercase tracking-wider text-slate-400">Cadastrado em</dt>
                  <dd className="font-bold text-slate-800 mt-0.5">{fmtDay(toMillis(main.createdAt))}</dd>
                </div>
                <div className="rounded-xl border border-slate-200 px-3 py-2">
                  <dt className="text-[9px] font-black uppercase tracking-wider text-slate-400">Última alteração</dt>
                  <dd className="font-bold text-slate-800 mt-0.5">{fmtDay(toMillis(main.updatedAt))}</dd>
                </div>
                {showCost && main.userEmail && (
                  <div className="rounded-xl border border-slate-200 px-3 py-2">
                    <dt className="text-[9px] font-black uppercase tracking-wider text-slate-400">Cadastrado por</dt>
                    <dd className="font-semibold text-slate-700 mt-0.5 break-all">{main.userEmail}</dd>
                  </div>
                )}
              </dl>
            </section>
          )}

          {/* ── Últimas movimentações ── */}
          {!isPublic && (
            <section>
              <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-700 mb-1.5 flex items-center gap-1">
                <History size={12} /> Últimas movimentações
              </h3>
              {recent.length === 0 ? (
                <p className="text-xs font-semibold text-slate-400">Nenhuma entre as movimentações carregadas na tela.</p>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table data-detail="movimentos" className="w-full text-xs">
                    <thead className="bg-slate-50 text-[9px] font-black uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="text-left px-2.5 py-2">Quando</th>
                        <th className="text-left px-2 py-2">Loja</th>
                        <th className="text-left px-2 py-2">Movimento</th>
                        <th className="text-center px-2 py-2">Qtd</th>
                        <th className="text-left px-2.5 py-2">Quem</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {recent.map(m => {
                        const qty = Number(m.quantity) || 0;
                        const what = m.reversalOf
                          ? "Estorno"
                          : `${MOVEMENT_LABEL[m.type] || m.type}${m.operationReason ? ` · ${m.operationReason}` : ""}`;
                        return (
                          <tr key={m.id}>
                            <td className="px-2.5 py-1.5 whitespace-nowrap text-slate-600">{fmtDateTime(toMillis(m.timestamp))}</td>
                            <td className="px-2 py-1.5 whitespace-nowrap text-slate-600">{m.companyName || ""}</td>
                            <td className="px-2 py-1.5 font-bold text-slate-700">{what}</td>
                            <td className={`text-center px-2 py-1.5 font-black ${qty > 0 ? "text-emerald-700" : qty < 0 ? "text-red-600" : "text-slate-400"}`}>
                              {qty > 0 ? `+${qty}` : qty < 0 ? `−${-qty}` : "0"}
                            </td>
                            <td className="px-2.5 py-1.5 text-slate-600">{m.requestedByName || m.userEmail || "—"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="mt-1 text-[9px] font-semibold text-slate-400">
                As mais recentes já carregadas na tela. O histórico completo fica em Entradas e Saídas e na Central de Relatórios.
              </p>
            </section>
          )}
        </div>

        <div className="sticky bottom-0 bg-white/95 backdrop-blur border-t border-slate-100 px-4 sm:px-5 py-3 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-slate-900 text-white text-xs font-black uppercase tracking-wider hover:bg-slate-800 cursor-pointer"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
