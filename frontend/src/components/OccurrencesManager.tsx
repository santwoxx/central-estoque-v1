import React, { useEffect, useMemo, useState } from "react";
import { collection, doc, onSnapshot, query, serverTimestamp, setDoc, where } from "firebase/firestore";
import { AlertTriangle, Check, Download, Loader2, Search, ShieldAlert, Wrench, X } from "lucide-react";
import { db } from "../firebase";
import type { Company, MovementLog, UserRole, WarrantyCase, WarrantyCaseStatus } from "../types";
import { formatDate, matchesTireSize, toMillis } from "../utils";
import DateRangeFilter from "./DateRangeFilter";
import StoreChip from "./StoreChip";
import {
  ALL_DATE_RANGE,
  inDateRange,
  rangeMillis,
  type DateRangeValue
} from "../utils/dateRange";
import {
  WARRANTY_STATUSES,
  WARRANTY_STATUS_LABELS,
  occurrenceKindOf,
  warrantyCaseId,
  warrantyProtocolKey,
  warrantyStatusOf
} from "../utils/occurrences";

// ─────────────────────────────────────────────────────────────────
// Aba AVARIAS E GARANTIAS (dentro de Cadastros e Ajustes)
//
// O lançamento é a operação em Entradas e Saídas (motivo Perda/Avaria ou
// Garantia/Troca, com os campos estruturados de utils/occurrences.ts);
// esta tela é a LEITURA desse lançamento — o que avariou, por quê, para
// onde foi — mais o acompanhamento do processo de garantia, cujo status
// anda depois do lançamento e mora em `warranty_cases` (mutável, ao
// contrário da auditoria em `movements`).
//
// A lista de movimentos chega pela janela carregada do sistema (a mesma
// de Entradas e Saídas): o aviso de corte fica visível no topo quando ela
// está truncada, em vez de a tela fingir que lista o histórico inteiro.
// ─────────────────────────────────────────────────────────────────

interface OccurrencesManagerProps {
  movements: MovementLog[];
  movementsTruncated?: boolean;
  companies: Company[];
  user: { uid: string; email: string; displayName: string; role: UserRole; companyId?: string; companyName?: string };
}

type OccTab = "AVARIA" | "GARANTIA";

function caseErrorMessage(err: unknown): string {
  const code = (err as any)?.code;
  if (code === "permission-denied") {
    return "O banco não liberou os processos de garantia. Se esta tela acabou de entrar no sistema, " +
      "falta o administrador publicar as regras novas do banco (firestore.rules, bloco warranty_cases).";
  }
  if (code === "unavailable" || code === "deadline-exceeded") {
    return "Sem conexão com o banco para carregar/alterar os processos. Verifique a internet e tente de novo.";
  }
  return (err as any)?.message || "Não foi possível concluir a alteração do processo.";
}

export default function OccurrencesManager({
  movements,
  movementsTruncated = false,
  companies,
  user
}: OccurrencesManagerProps) {
  const isAdmin = user.role === "admin";
  const ownCompanyId = user.companyId || "";

  const [tab, setTab] = useState<OccTab>("AVARIA");
  const [search, setSearch] = useState("");
  const [companyFilter, setCompanyFilter] = useState(ownCompanyId);
  const [dateRange, setDateRange] = useState<DateRangeValue>({ ...ALL_DATE_RANGE });
  const [notice, setNotice] = useState("");
  const [busyKey, setBusyKey] = useState("");

  // ── Processos de garantia (status que anda) ────────────────────
  const [cases, setCases] = useState<WarrantyCase[]>([]);
  const [casesError, setCasesError] = useState("");

  useEffect(() => {
    if (!isAdmin && !ownCompanyId) {
      setCases([]);
      return;
    }
    const base = collection(db, "warranty_cases");
    const ref = isAdmin ? base : query(base, where("companyId", "==", ownCompanyId));
    const unsub = onSnapshot(
      ref,
      snap => {
        setCasesError("");
        setCases(snap.docs.map(d => ({ id: d.id, ...(d.data() as Omit<WarrantyCase, "id">) })));
      },
      err => {
        console.warn("[AVARIAS/GARANTIAS] warranty_cases não lido:", err);
        setCasesError(caseErrorMessage(err));
      }
    );
    return () => unsub();
  }, [isAdmin, ownCompanyId]);

  const caseById = useMemo(() => new Map(cases.map(c => [c.id, c])), [cases]);

  // ── Linhas das duas abas ────────────────────────────────────────
  const reversedOps = useMemo(
    () => new Set(movements.map(m => m.reversalOf).filter(Boolean) as string[]),
    [movements]
  );

  const rowsOf = (kind: OccTab) =>
    movements.filter(l => !l.reversalOf && occurrenceKindOf(l) === kind);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const range = rangeMillis(dateRange);
    return rowsOf(tab)
      .filter(l => {
        if (!inDateRange(toMillis(l.timestamp), range)) return false;
        if (isAdmin && companyFilter && l.companyId !== companyFilter) return false;
        if (!term) return true;
        const haystack = [
          l.sku, l.brand, l.model, l.size, l.partyName, l.partyDoc,
          l.damageType, l.damageDisposition, l.damageResponsible,
          l.warrantyProtocol, l.warrantySupplier, l.warrantyOutcome,
          l.operationReason, l.observation, l.userEmail, l.companyName
        ].filter(Boolean).join(" ").toLowerCase();
        return haystack.includes(term) || matchesTireSize(l.size, term);
      })
      .sort((a, b) => toMillis(b.timestamp) - toMillis(a.timestamp));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movements, tab, search, companyFilter, isAdmin, dateRange]);

  const kpis = useMemo(() => {
    const damageUnits = rowsOf("AVARIA").reduce((acc, l) => acc + Math.abs(l.quantity || 0), 0);
    const openCases = cases.filter(c => c.status === "ABERTO" || c.status === "ENVIADO").length;
    const closedCases = cases.filter(c => c.status === "CREDITADO" || c.status === "ENCERRADO" || c.status === "NEGADO").length;
    return { damageUnits, openCases, closedCases };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movements, cases]);

  const statusOfRow = (log: MovementLog): WarrantyCaseStatus => {
    const caseDoc = log.warrantyProtocol ? caseById.get(warrantyCaseId(log.companyId || "", log.warrantyProtocol)) : undefined;
    return warrantyStatusOf(caseDoc?.status, log.warrantyStatus);
  };

  const handleStatusChange = async (log: MovementLog, next: WarrantyCaseStatus) => {
    const protocol = (log.warrantyProtocol || "").trim();
    if (!protocol) return;
    const caseId = warrantyCaseId(log.companyId || "", protocol);
    const existing = caseById.get(caseId);
    setBusyKey(caseId);
    setNotice("");
    try {
      await setDoc(doc(db, "warranty_cases", caseId), {
        protocol,
        protocolKey: warrantyProtocolKey(protocol),
        status: next,
        supplierName: log.warrantySupplier || existing?.supplierName || "",
        customerName: log.partyName || existing?.customerName || "",
        tireLabel: existing?.tireLabel || `${log.brand || ""} ${log.model || ""} ${log.size || ""} (${log.sku || ""})`.trim(),
        companyId: log.companyId || "",
        companyName: log.companyName || "",
        ...(existing?.openedAt ? { openedAt: existing.openedAt } : { openedAt: serverTimestamp() }),
        ...(existing?.createdAt ? { createdAt: existing.createdAt } : { createdAt: serverTimestamp() }),
        updatedByUid: user.uid,
        updatedByName: user.displayName,
        updatedAt: serverTimestamp()
      }, { merge: true });
      setNotice(`Processo ${protocol}: status "${WARRANTY_STATUS_LABELS[next]}" salvo.`);
    } catch (err: any) {
      setNotice(caseErrorMessage(err));
    } finally {
      setBusyKey("");
    }
  };

  const exportCsv = () => {
    const headers = tab === "AVARIA"
      ? ["Data", "Loja", "Pneu", "Qtd", "Tipo de avaria", "Destino", "Responsável", "Observação", "Operador", "Operação"]
      : ["Data", "Loja", "Pneu", "Qtd", "Sentido", "Protocolo", "Fornecedor garantia", "Cliente", "Status", "Resultado", "Operação"];
    const rows = visible.map(l =>
      tab === "AVARIA"
        ? [
            formatDate(l.timestamp), l.companyName || "", `${l.brand} ${l.model} ${l.size} (${l.sku})`.trim(),
            Math.abs(l.quantity || 0), l.damageType || l.operationReason || "", l.damageDisposition || "",
            l.damageResponsible || "", l.observation || "", l.userEmail || "", l.operationId || ""
          ]
        : [
            formatDate(l.timestamp), l.companyName || "", `${l.brand} ${l.model} ${l.size} (${l.sku})`.trim(),
            Math.abs(l.quantity || 0), l.type === "ENTRADA" ? "Retorno" : "Saída", l.warrantyProtocol || "",
            l.warrantySupplier || "", l.partyName || "", WARRANTY_STATUS_LABELS[statusOfRow(l)],
            l.warrantyOutcome || "", l.operationId || ""
          ]
    );
    const csv = [headers, ...rows]
      .map(row => row.map(val => `"${String(val).replace(/"/g, '""')}"`).join(";"))
      .join("\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${tab === "AVARIA" ? "avarias" : "garantias"}_${new Date().toISOString().slice(0, 10)}.csv`;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const damageCount = rowsOf("AVARIA").length;
  const warrantyCount = rowsOf("GARANTIA").length;

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-[0_4px_15px_rgba(0,0,0,0.015)] p-4">
        <p className="text-[11px] font-bold text-slate-600 leading-relaxed">
          O lançamento é em <b>Entradas e Saídas</b> (motivo <b>Perda / Avaria</b> ou <b>Garantia / Troca</b>,
          com tipo, destino e nº do processo). Esta tela reúne o que foi lançado e acompanha cada
          <b> processo de garantia</b>: troque o status conforme o fornecedor responder — ele fica salvo
          no processo, e o retorno de garantia atualiza o mesmo caso.
        </p>
      </div>

      {movementsTruncated && (
        <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 text-amber-800 px-3.5 py-2.5 rounded-xl text-xs font-semibold leading-relaxed">
          <AlertTriangle size={14} className="shrink-0 mt-0.5" />
          <span>
            A lista cobre a <b>janela de movimentos carregada</b> (os mais recentes). Para enxergar
            avarias/garantias mais antigas, carregue mais histórico em Entradas e Saídas.
          </span>
        </div>
      )}

      {casesError && (
        <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 text-amber-800 px-3.5 py-2.5 rounded-xl text-xs font-semibold leading-relaxed">
          <AlertTriangle size={14} className="shrink-0 mt-0.5" />
          <span>{casesError} Os lançamentos abaixo continuam visíveis pelo histórico.</span>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-2 bg-emerald-50 border border-emerald-200 text-emerald-800 px-3.5 py-2.5 rounded-xl text-xs font-semibold leading-relaxed animate-fadeIn">
          <Check size={14} className="shrink-0 mt-0.5 stroke-[3px]" />
          <span className="flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice("")} className="shrink-0 text-emerald-600 hover:text-emerald-900 cursor-pointer" title="Fechar">
            <X size={14} />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-[0_4px_15px_rgba(0,0,0,0.015)]">
          <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-widest block">Pneus avariados (carregados)</span>
          <span className="text-xl font-black text-red-600 mt-1 block">{kpis.damageUnits} <span className="text-xs font-bold uppercase">un</span></span>
          <span className="text-[9px] text-slate-500 font-bold block mt-1">{damageCount} lançamento(s) na janela de movimentos</span>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-[0_4px_15px_rgba(0,0,0,0.015)]">
          <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-widest block">Garantias em aberto</span>
          <span className="text-xl font-black text-amber-600 mt-1 block">{kpis.openCases} <span className="text-xs font-bold uppercase">processos</span></span>
          <span className="text-[9px] text-slate-500 font-bold block mt-1">Status aberto ou enviado ao fornecedor</span>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-[0_4px_15px_rgba(0,0,0,0.015)]">
          <span className="text-[10px] text-slate-400 font-extrabold uppercase tracking-widest block">Garantias encerradas</span>
          <span className="text-xl font-black text-emerald-600 mt-1 block">{kpis.closedCases} <span className="text-xs font-bold uppercase">processos</span></span>
          <span className="text-[9px] text-slate-500 font-bold block mt-1">Creditado, negado ou encerrado</span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setTab("AVARIA")}
          className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border text-xs font-black uppercase tracking-wider cursor-pointer transition-all ${
            tab === "AVARIA"
              ? "bg-slate-900 border-slate-900 text-white shadow-md"
              : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
          }`}
        >
          <Wrench size={14} /> Avarias
          <span className={`font-mono ${tab === "AVARIA" ? "text-gold-400" : "text-slate-400"}`}>{damageCount}</span>
        </button>
        <button
          type="button"
          onClick={() => setTab("GARANTIA")}
          className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border text-xs font-black uppercase tracking-wider cursor-pointer transition-all ${
            tab === "GARANTIA"
              ? "bg-slate-900 border-slate-900 text-white shadow-md"
              : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
          }`}
        >
          <ShieldAlert size={14} /> Garantias
          <span className={`font-mono ${tab === "GARANTIA" ? "text-gold-400" : "text-slate-400"}`}>{warrantyCount}</span>
        </button>
      </div>

      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row gap-3 items-stretch">
          <div className="relative flex-1">
            <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
              <Search size={16} className="stroke-[2.2px] text-gold-600" />
            </div>
            <input
              type="text"
              placeholder={tab === "AVARIA"
                ? "Buscar por pneu, tipo de avaria, responsável, operador..."
                : "Buscar por protocolo, fornecedor, cliente, pneu..."}
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="pl-10 pr-4 py-2.5 w-full border border-slate-200 rounded-xl bg-slate-50/50 text-slate-900 font-semibold text-xs focus:bg-white focus:ring-4 focus:ring-gold-500/10 focus:border-gold-500 outline-none"
            />
          </div>
          {isAdmin && companies.length > 0 && (
            <select
              value={companyFilter}
              onChange={e => setCompanyFilter(e.target.value)}
              className="px-3 py-2.5 border border-slate-200 rounded-xl bg-white text-slate-900 text-xs font-semibold cursor-pointer outline-none focus:ring-2 focus:ring-gold-500/20 lg:w-56"
              title="Loja"
            >
              <option value="">Todas as lojas</option>
              {companies.map(c => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={exportCsv}
            disabled={visible.length === 0}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-bold rounded-xl text-xs shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
          >
            <Download size={15} className="text-emerald-600" /> Exportar CSV ({visible.length})
          </button>
        </div>
        <DateRangeFilter value={dateRange} onChange={setDateRange} label={tab === "AVARIA" ? "Avaria entre" : "Lançamento entre"} />
      </div>

      {visible.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 py-12 px-4 text-center text-slate-400">
          {tab === "AVARIA" ? <Wrench size={40} className="mx-auto stroke-[1.2]" /> : <ShieldAlert size={40} className="mx-auto stroke-[1.2]" />}
          <p className="font-bold text-slate-800 text-sm mt-3">
            {tab === "AVARIA" ? "Nenhuma avaria neste filtro" : "Nenhuma garantia neste filtro"}
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto mt-1 leading-relaxed">
            O lançamento é feito em Entradas e Saídas: motivo “Perda / Avaria” para pneu danificado,
            “Garantia / Troca” para enviar em processo e “Retorno de garantia” quando o fornecedor devolve.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {visible.map(log => {
            const isDamage = tab === "AVARIA";
            const reversed = !!log.operationId && reversedOps.has(log.operationId);
            const caseId = log.warrantyProtocol ? warrantyCaseId(log.companyId || "", log.warrantyProtocol) : "";
            const status = statusOfRow(log);
            return (
              <div
                key={log.id}
                className={`bg-white rounded-2xl border shadow-[0_4px_15px_rgba(0,0,0,0.015)] p-4 space-y-2 ${
                  isDamage ? "border-slate-200 border-t-2 border-t-red-400" : "border-slate-200 border-t-2 border-t-amber-400"
                } ${reversed ? "opacity-60" : ""}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-black text-slate-900 leading-tight">
                      {log.brand} {log.model}
                    </p>
                    <p className="text-[11px] font-bold text-slate-500 mt-0.5">
                      <span className="font-mono">{log.size}</span> · {log.sku} · {Math.abs(log.quantity || 0)} un
                    </p>
                  </div>
                  <span className={`shrink-0 px-1.5 py-0.5 rounded border text-[9px] font-black uppercase tracking-wider ${
                    isDamage
                      ? "bg-red-50 text-red-700 border-red-200"
                      : log.type === "ENTRADA"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : "bg-amber-50 text-amber-800 border-amber-200"
                  }`}>
                    {isDamage ? "Avaria" : log.type === "ENTRADA" ? "Retorno" : "Garantia"}
                  </span>
                </div>

                {isDamage ? (
                  <div className="space-y-1 text-[11px] font-semibold text-slate-600">
                    {log.damageType ? (
                      <p><span className="font-black text-red-700">{log.damageType}</span></p>
                    ) : (
                      <p className="italic text-slate-400">Tipo não informado (lançamento antigo)</p>
                    )}
                    {log.damageDisposition && <p>Destino: {log.damageDisposition}</p>}
                    {log.damageResponsible && <p>Responsável/onde: {log.damageResponsible}</p>}
                    {log.partyName && <p>Fornecedor/Cliente: {log.partyName}</p>}
                    {log.observation && <p className="text-slate-500 italic">{log.observation}</p>}
                  </div>
                ) : (
                  <div className="space-y-1.5 text-[11px] font-semibold text-slate-600">
                    <p>
                      Processo{" "}
                      <span className="font-mono font-black text-slate-900">{log.warrantyProtocol || "—"}</span>
                    </p>
                    {log.warrantySupplier && <p>Fornecedor da garantia: {log.warrantySupplier}</p>}
                    {log.partyName && <p>{log.type === "ENTRADA" ? "Fornecedor" : "Cliente"}: {log.partyName}</p>}
                    {log.warrantyOutcome && <p>Resultado: {log.warrantyOutcome}</p>}
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <label className="text-[9px] font-black uppercase tracking-wider text-slate-400" htmlFor={`occ-status-${log.id}`}>
                        Status do processo
                      </label>
                      <select
                        id={`occ-status-${log.id}`}
                        value={status}
                        disabled={busyKey === caseId || !log.warrantyProtocol}
                        onChange={e => handleStatusChange(log, e.target.value as WarrantyCaseStatus)}
                        className="px-2 py-1.5 rounded-lg border border-amber-200 bg-white text-[11px] font-bold text-slate-800 outline-none focus:ring-2 focus:ring-amber-400/30 cursor-pointer disabled:opacity-50"
                      >
                        {WARRANTY_STATUSES.map(s => (
                          <option key={s} value={s}>{WARRANTY_STATUS_LABELS[s]}</option>
                        ))}
                      </select>
                      {busyKey === caseId && <Loader2 size={13} className="animate-spin text-slate-400" />}
                    </div>
                  </div>
                )}

                <div className="space-y-1 pt-1 border-t border-slate-100 text-[10px] font-bold text-slate-400">
                  <div className="flex items-center gap-2 flex-wrap">
                    <StoreChip name={log.companyName || "—"} own={!!log.companyId && log.companyId === ownCompanyId} />
                    <span>{formatDate(log.timestamp)}</span>
                    <span>· {log.userEmail || "—"}</span>
                    {reversed && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 border border-slate-200 text-[9px] font-black uppercase">
                        Estornada
                      </span>
                    )}
                  </div>
                  {log.operationId && <p className="font-mono truncate">Operação: {log.operationId}</p>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
