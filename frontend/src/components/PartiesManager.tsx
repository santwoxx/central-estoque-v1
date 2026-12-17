import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Ban,
  Building2,
  Check,
  FileSpreadsheet,
  Loader2,
  Mail,
  MapPin,
  MessageCircle,
  Pencil,
  Phone,
  Plus,
  RotateCcw,
  Search,
  Truck,
  Upload,
  Users,
  X
} from "lucide-react";
import type { Company, ErpCustomerFile, Party, PartyInput, PartyKind, UserRole } from "../types";
import {
  findDuplicateParty,
  formatDocument,
  formatPhone,
  onlyDigits,
  partyErrorMessage,
  partyKindLabel,
  partyNameKey,
  validatePartyInput
} from "../utils/parties";
import { importParties, planPartyImport } from "../utils/partyImport";
import StoreChip from "./StoreChip";
import DateRangeFilter from "./DateRangeFilter";
import { toMillis } from "../utils";
import {
  ALL_DATE_RANGE,
  inDateRange,
  rangeMillis,
  type DateRangeValue
} from "../utils/dateRange";

// ─────────────────────────────────────────────────────────────────
// Cadastro de fornecedores e clientes — a sub-tela de Cadastros e Ajustes.
//
// A lista vem assinada de `suppliers`/`customers` (hooks/useParties.ts) e a
// gravação só é anunciada DEPOIS que o banco confirma: formulário fechado
// com "salvo" antes da resposta foi, durante muito tempo, como cadastro se
// perdia fingindo que tinha salvado. Erro de permissão (regra ainda não
// publicada) aparece como aviso persistente no topo — e nada é gravado.
//
// Inativar substitui excluir: o cadastro sai da lista e dos
// autocompletes, mas o documento fica. Quem precisar excluir de verdade é
// o administrador, direto no banco, sabendo que está apagando o registro
// de quem foi o fornecedor de uma compra / o cliente de uma venda.
// ─────────────────────────────────────────────────────────────────

interface PartiesManagerProps {
  user: { uid: string; email: string; displayName: string; role: UserRole; companyId?: string; companyName?: string };
  companies: Company[];
  suppliers: Party[];
  customers: Party[];
  loading: boolean;
  // Erro de leitura já traduzido (utils/parties.ts), "" = leu sem erro.
  loadError: string;
  onSave: (input: PartyInput, editingId?: string) => Promise<string>;
  onSetActive: (party: Party, active: boolean) => Promise<void>;
  // Nomes de fornecedor já escritos em cadastros de pneu (campo fornecedor
  // da compra) e ainda sem cadastro próprio — oferecidos para cadastrar
  // com um toque, para o histórico não se perder na troca.
  historySupplierNames?: string[];
}

const KINDS: PartyKind[] = ["FORNECEDOR", "CLIENTE"];

function fmtDate(value: any): string {
  if (!value) return "";
  const date = typeof value.toDate === "function" ? value.toDate() : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("pt-BR");
}

function whatsAppLink(phone: string | undefined): string {
  const digits = onlyDigits(phone);
  if (digits.length === 10 || digits.length === 11) return `https://wa.me/55${digits}`;
  return digits.length >= 12 ? `https://wa.me/${digits}` : "";
}

const emptyForm = (kind: PartyKind, companyId: string, companyName: string): PartyInput => ({
  kind,
  name: "",
  document: "",
  contactName: "",
  phone: "",
  email: "",
  address: "",
  city: "",
  state: "",
  notes: "",
  companyId,
  companyName,
  active: true
});

export default function PartiesManager({
  user,
  companies,
  suppliers,
  customers,
  loading,
  loadError,
  onSave,
  onSetActive,
  historySupplierNames = []
}: PartiesManagerProps) {
  const isAdmin = user.role === "admin";
  const ownCompanyId = user.companyId || "";

  const [kind, setKind] = useState<PartyKind>("FORNECEDOR");
  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [companyFilter, setCompanyFilter] = useState(ownCompanyId);
  // Período pela última atualização do cadastro — para achar "o que mudou
  // esta semana" sem varrer a lista inteira.
  const [dateRange, setDateRange] = useState<DateRangeValue>({ ...ALL_DATE_RANGE });

  const [form, setForm] = useState<PartyInput>(() => emptyForm("FORNECEDOR", ownCompanyId, user.companyName || ""));
  const [editing, setEditing] = useState<Party | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [formError, setFormError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState("");

  // ── Importação em massa de clientes do ERP ──────────────────────
  // O arquivo (frontend/src/itabuna_clientes.json, gerado por
  // tools/clientes-time-sistemas.py) é baixado só quando o botão é clicado
  // (import() dinâmico) e o plano é recalculado a cada mudança da lista: o
  // que já foi importado some da contagem sozinho.
  const [importOpen, setImportOpen] = useState(false);
  const [importFile, setImportFile] = useState<ErpCustomerFile | null>(null);
  const [importLoading, setImportLoading] = useState(false);
  const [importCompanyId, setImportCompanyId] = useState("");
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState({ written: 0, total: 0 });
  const [importError, setImportError] = useState("");
  const [importDone, setImportDone] = useState("");

  const companyNameOf = (companyId: string) => companies.find(c => c.id === companyId)?.name || "";

  const byKind = (k: PartyKind) => (k === "FORNECEDOR" ? suppliers : customers);

  const counts = useMemo(() => {
    const count = (rows: Party[]) => ({
      active: rows.filter(p => p.active !== false).length,
      inactive: rows.filter(p => p.active === false).length
    });
    return { FORNECEDOR: count(suppliers), CLIENTE: count(customers) };
  }, [suppliers, customers]);

  const visible = useMemo(() => {
    const term = partyNameKey(search);
    const digits = onlyDigits(search);
    const range = rangeMillis(dateRange);
    return byKind(kind).filter(p => {
      if (!inDateRange(toMillis(p.updatedAt) || toMillis(p.createdAt), range)) return false;
      if (isAdmin && companyFilter && p.companyId !== companyFilter) return false;
      if (!showInactive && p.active === false) return false;
      if (!term && !digits) return true;
      return (
        partyNameKey(p.name).includes(term) ||
        partyNameKey(p.contactName).includes(term) ||
        partyNameKey(p.city).includes(term) ||
        (digits !== "" && onlyDigits(p.document).includes(digits)) ||
        (digits !== "" && onlyDigits(p.phone).includes(digits))
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, suppliers, customers, search, showInactive, companyFilter, isAdmin, dateRange]);

  // Nomes do histórico (fornecedor escrito no cadastro da compra) que ainda
  // não viraram cadastro na loja filtrada. Cadastrar a partir daqui é o
  // caminho de quem já tem o nome digitado em dezenas de pneus.
  const missingFromHistory = useMemo(() => {
    if (kind !== "FORNECEDOR") return [];
    const registered = new Set(
      suppliers
        .filter(p => !companyFilter || p.companyId === companyFilter)
        .map(p => partyNameKey(p.name))
    );
    return historySupplierNames.filter(name => !registered.has(partyNameKey(name)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, suppliers, historySupplierNames, companyFilter]);

  const duplicate = useMemo(
    () => (showForm ? findDuplicateParty(byKind(form.kind), form, editing?.id) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [showForm, form, editing, suppliers, customers]
  );

  const setField = (field: keyof PartyInput, value: string | boolean) =>
    setForm(prev => ({ ...prev, [field]: value }));

  const openNew = (prefillName = "") => {
    const companyId = isAdmin ? companyFilter || ownCompanyId : ownCompanyId;
    setEditing(null);
    setFormError("");
    setForm({
      ...emptyForm(kind, companyId, companyNameOf(companyId) || (companyId === ownCompanyId ? user.companyName || "" : "")),
      name: prefillName
    });
    setShowForm(true);
  };

  const openEdit = (party: Party) => {
    setEditing(party);
    setFormError("");
    setForm({
      kind: party.kind,
      name: party.name || "",
      document: party.document || "",
      contactName: party.contactName || "",
      phone: party.phone || "",
      email: party.email || "",
      address: party.address || "",
      city: party.city || "",
      state: party.state || "",
      notes: party.notes || "",
      companyId: party.companyId || "",
      companyName: party.companyName || "",
      active: party.active !== false
    });
    setShowForm(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const invalid = validatePartyInput(form);
    if (invalid) {
      setFormError(invalid);
      return;
    }
    setSubmitting(true);
    setFormError("");
    try {
      await onSave(
        { ...form, companyName: companyNameOf(form.companyId) || form.companyName },
        editing?.id
      );
      // Só chega aqui com o banco dizendo que gravou. É o aviso que separa
      // "salvo" de verdade de formulário que apenas fechou.
      setShowForm(false);
      setNotice(
        `${partyKindLabel(form.kind)} "${form.name.trim()}" salvo na loja ` +
        `${companyNameOf(form.companyId) || form.companyName || "—"}. ` +
        `Fica guardado no banco, entra no backup completo e não some ao fechar o sistema.`
      );
    } catch (err: any) {
      setFormError(err?.message || "Não foi possível salvar o cadastro.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (party: Party) => {
    const activating = party.active === false;
    if (!activating && !window.confirm(
      `Inativar "${party.name}"?\n\nEle sai da lista e dos autocompletes, mas NÃO é apagado: ` +
      `o cadastro continua guardado (com o histórico ligado a ele) e pode ser reativado a qualquer momento.`
    )) return;
    setNotice("");
    try {
      await onSetActive(party, activating);
      setNotice(
        activating
          ? `${partyKindLabel(party.kind)} "${party.name}" reativado.`
          : `${partyKindLabel(party.kind)} "${party.name}" inativado — não apagado. Reative quando precisar.`
      );
    } catch (err: any) {
      setNotice(err?.message || "Não foi possível alterar o cadastro.");
    }
  };

  const exportCsv = () => {
    const headers = ["Nome", "CPF/CNPJ", "Contato", "Telefone/WhatsApp", "E-mail", "Endereço", "Cidade", "UF", "Loja", "Ativo", "Observações"];
    const rows = visible.map(p => [
      p.name, p.document || "", p.contactName || "", p.phone || "", p.email || "",
      p.address || "", p.city || "", p.state || "", p.companyName || companyNameOf(p.companyId),
      p.active === false ? "Não" : "Sim", p.notes || ""
    ]);
    const csv = [headers, ...rows]
      .map(row => row.map(val => `"${String(val).replace(/"/g, '""')}"`).join(";"))
      .join("\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${kind === "FORNECEDOR" ? "fornecedores" : "clientes"}_${new Date().toISOString().slice(0, 10)}.csv`;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  // Prévia da importação: recalculada a cada mudança da lista de clientes, de
  // modo que o que já foi gravado deixa de contar como "novo".
  const importPlan = useMemo(() => {
    const company = companies.find(c => c.id === importCompanyId);
    if (!importFile || !company) return null;
    return planPartyImport(importFile.customers, customers, company.id, company.name);
  }, [importFile, importCompanyId, customers, companies]);

  const openCustomerImport = () => {
    setImportOpen(true);
    setImportLoading(true);
    setImportError("");
    setImportDone("");
    setImportProgress({ written: 0, total: 0 });
    setImportFile(null);
    void (async () => {
      try {
        // O JSON (~1,9 MB) só chega aqui quando o botão é usado.
        const { ERP_CUSTOMER_FILES } = await import("../erpCustomerFiles");
        const file = ERP_CUSTOMER_FILES.itabuna;
        setImportFile(file);
        // O nome no relatório é o da loja dona dos clientes ("Itabuna Pneus").
        const storeKey = partyNameKey(file.source.store);
        const match =
          companies.find(c => partyNameKey(c.name) === storeKey) ||
          companies.find(c => partyNameKey(c.name).includes(storeKey.split(" ").filter(Boolean)[0] || "")) ||
          companies.find(c => partyNameKey(c.name).includes("itabuna"));
        setImportCompanyId(match?.id || companyFilter || ownCompanyId || companies[0]?.id || "");
      } catch (err: any) {
        setImportError("Não foi possível carregar o arquivo de clientes do ERP: " + (err?.message || err));
      } finally {
        setImportLoading(false);
      }
    })();
  };

  const handleImportConfirm = async () => {
    if (!importPlan || importing) return;
    setImporting(true);
    setImportError("");
    setImportDone("");
    try {
      const result = await importParties(importPlan, user, p => setImportProgress(p));
      setImportDone(
        `${result.written} cliente(s) importados para ${importPlan.companyName}. ` +
        `A lista atualiza sozinha (o cadastro vem do banco em tempo real).`
      );
      setKind("CLIENTE");
      if (isAdmin) setCompanyFilter(importPlan.companyId);
    } catch (err: any) {
      setImportError(partyErrorMessage(err, true));
    } finally {
      setImporting(false);
    }
  };

  const inputClass =
    "w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-semibold outline-none focus:ring-2 focus:ring-gold-500/20 focus:border-gold-500 bg-white text-slate-900";
  const labelClass = "block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1";

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-[0_4px_15px_rgba(0,0,0,0.015)] p-4">
        <p className="text-[11px] font-bold text-slate-600 leading-relaxed">
          Cadastro de <b>fornecedores</b> e <b>clientes</b> de cada loja. Fica salvo no banco
          (continua aqui ao fechar o sistema, em outro aparelho e depois de atualizar o sistema),
          entra no <b>backup completo</b> e aparece como sugestão ao digitar o fornecedor da compra
          e o cliente da venda. Inativar não apaga nada.
        </p>
      </div>

      {loadError && (
        <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 text-amber-800 px-3.5 py-2.5 rounded-xl text-xs font-semibold leading-relaxed">
          <AlertTriangle size={14} className="shrink-0 mt-0.5" />
          <span>{loadError}</span>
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

      {/* Abas Fornecedores / Clientes */}
      <div className="flex flex-wrap items-center gap-2">
        {KINDS.map(k => {
          const active = kind === k;
          return (
            <button
              key={k}
              type="button"
              onClick={() => { setKind(k); setNotice(""); }}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border text-xs font-black uppercase tracking-wider cursor-pointer transition-all ${
                active
                  ? "bg-slate-900 border-slate-900 text-white shadow-md"
                  : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
              }`}
            >
              {k === "FORNECEDOR" ? <Truck size={14} /> : <Users size={14} />}
              {k === "FORNECEDOR" ? "Fornecedores" : "Clientes"}
              <span className={`font-mono ${active ? "text-gold-400" : "text-slate-400"}`}>{counts[k].active}</span>
              {counts[k].inactive > 0 && (
                <span className="font-mono text-[9px] opacity-70">(+{counts[k].inactive} inativos)</span>
              )}
            </button>
          );
        })}
      </div>

      {/* Busca, loja, inativos, exportar, novo */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row gap-3 items-stretch">
          <div className="relative flex-1">
            <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
              <Search size={16} className="stroke-[2.2px] text-gold-600" />
            </div>
            <input
              type="text"
              placeholder={`Buscar ${kind === "FORNECEDOR" ? "fornecedor" : "cliente"} por nome, CPF/CNPJ, telefone ou cidade...`}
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
            onClick={() => openNew()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-gradient-to-r from-gold-600 via-gold-500 to-amber-500 text-white font-extrabold rounded-xl text-xs shadow-md hover:brightness-105 cursor-pointer shrink-0"
          >
            <Plus size={15} className="stroke-[2.5px]" />
            Novo {partyKindLabel(kind).toLowerCase()}
          </button>
        </div>
        <DateRangeFilter value={dateRange} onChange={setDateRange} label="Atualizado entre" />
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-bold text-slate-600">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={e => setShowInactive(e.target.checked)}
              className="w-3.5 h-3.5 accent-slate-900 cursor-pointer"
            />
            Mostrar inativos também
          </label>
          <button
            type="button"
            onClick={exportCsv}
            disabled={visible.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-bold rounded-lg text-[11px] shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <FileSpreadsheet size={14} className="text-emerald-600" /> Exportar CSV ({visible.length})
          </button>
          {isAdmin && kind === "CLIENTE" && (
            <button
              type="button"
              onClick={openCustomerImport}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-bold rounded-lg text-[11px] shadow-sm cursor-pointer"
              title="Cadastra em massa os clientes do relatório do ERP já embutido no sistema"
            >
              <Upload size={14} className="text-blue-600" /> Importar clientes do ERP
            </button>
          )}
          <span className="ml-auto text-slate-400 uppercase tracking-widest text-[10px] hidden sm:block">
            {visible.length} cadastro(s) na tela
          </span>
        </div>
      </div>

      {/* Nomes já usados no histórico, ainda sem cadastro */}
      {missingFromHistory.length > 0 && (
        <div className="bg-amber-50/70 rounded-2xl border border-amber-200 p-4 space-y-2">
          <p className="text-[11px] font-black uppercase tracking-wide text-amber-800">
            Já aparecem como fornecedor nos cadastros de pneus, mas ainda não têm cadastro próprio
          </p>
          <p className="text-[11px] font-semibold text-amber-700 leading-relaxed">
            Cadastre a partir daqui com um toque para o nome não se perder nem ser digitado diferente
            da próxima vez. O cadastro novo nasce só com o nome — documento e telefone você completa
            ao abrir.
          </p>
          <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto pr-1">
            {missingFromHistory.slice(0, 60).map(name => (
              <button
                key={name}
                type="button"
                onClick={() => openNew(name)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-amber-300 bg-white text-amber-900 text-[11px] font-bold hover:bg-amber-100 cursor-pointer"
                title={`Cadastrar ${name}`}
              >
                <Plus size={12} className="stroke-[2.5px]" /> {name}
              </button>
            ))}
          </div>
          {missingFromHistory.length > 60 && (
            <p className="text-[10px] font-bold text-amber-700">
              …e mais {missingFromHistory.length - 60}. Cadastre os primeiros e esta lista diminui sozinha.
            </p>
          )}
        </div>
      )}

      {/* Lista */}
      {loading && byKind(kind).length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 py-12 flex flex-col items-center gap-2 text-slate-400">
          <Loader2 size={22} className="animate-spin" />
          <p className="text-xs font-bold">Carregando cadastros salvos…</p>
        </div>
      ) : visible.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 py-12 px-4 text-center text-slate-400">
          {kind === "FORNECEDOR" ? <Truck size={40} className="mx-auto stroke-[1.2]" /> : <Users size={40} className="mx-auto stroke-[1.2]" />}
          <p className="font-bold text-slate-800 text-sm mt-3">
            {byKind(kind).length === 0
              ? `Nenhum ${partyKindLabel(kind).toLowerCase()} cadastrado ${isAdmin && companyFilter ? "nesta loja" : "ainda"}`
              : "Nenhum cadastro no filtro atual"}
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto mt-1 leading-relaxed">
            {byKind(kind).length === 0
              ? "Use o botão Novo acima. O cadastro fica salvo no banco e volta aqui em qualquer aparelho — ele não depende deste navegador."
              : "Ajuste a busca, a loja ou a opção de mostrar inativos."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {visible.map(party => {
            const inactive = party.active === false;
            const wa = whatsAppLink(party.phone);
            return (
              <div
                key={party.id}
                className={`bg-white rounded-2xl border shadow-[0_4px_15px_rgba(0,0,0,0.015)] p-4 space-y-2 ${
                  inactive ? "border-slate-200 opacity-70" : "border-slate-200 border-t-2 border-t-gold-500/80"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-black text-slate-900 leading-tight break-words">{party.name}</p>
                    {party.contactName && (
                      <p className="text-[11px] font-semibold text-slate-500 mt-0.5">Contato: {party.contactName}</p>
                    )}
                  </div>
                  <span className={`shrink-0 px-1.5 py-0.5 rounded border text-[9px] font-black uppercase tracking-wider ${
                    inactive ? "bg-slate-100 text-slate-500 border-slate-200" : "bg-emerald-50 text-emerald-700 border-emerald-200"
                  }`}>
                    {inactive ? "Inativo" : "Ativo"}
                  </span>
                </div>

                <div className="space-y-1 text-[11px] font-semibold text-slate-600">
                  {party.document && <p className="font-mono">{party.document}</p>}
                  {party.phone && (
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <a href={`tel:${onlyDigits(party.phone)}`} className="inline-flex items-center gap-1 text-slate-700 hover:text-gold-700">
                        <Phone size={12} /> {party.phone}
                      </a>
                      {wa && (
                        <a href={wa} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-emerald-700 hover:text-emerald-900">
                          <MessageCircle size={12} /> WhatsApp
                        </a>
                      )}
                    </p>
                  )}
                  {party.email && (
                    <p>
                      <a href={`mailto:${party.email}`} className="inline-flex items-center gap-1 text-slate-700 hover:text-gold-700 break-all">
                        <Mail size={12} className="shrink-0" /> {party.email}
                      </a>
                    </p>
                  )}
                  {(party.address || party.city) && (
                    <p className="inline-flex items-start gap-1">
                      <MapPin size={12} className="shrink-0 mt-px" />
                      <span>
                        {[party.address, party.city, party.state].filter(Boolean).join(" · ")}
                      </span>
                    </p>
                  )}
                  {party.notes && <p className="text-slate-500 leading-relaxed whitespace-pre-wrap">{party.notes}</p>}
                </div>

                <div className="flex items-center gap-2 pt-1 border-t border-slate-100">
                  <StoreChip name={party.companyName || companyNameOf(party.companyId) || "—"} own={!!party.companyId && party.companyId === ownCompanyId} />
                  <span className="text-[9px] font-bold text-slate-400 truncate">
                    {fmtDate(party.updatedAt || party.createdAt)}
                    {party.updatedByName ? ` · ${party.updatedByName}` : ""}
                  </span>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => openEdit(party)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-lg text-[11px] cursor-pointer"
                  >
                    <Pencil size={13} /> Editar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleActive(party)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-bold rounded-lg text-[11px] border cursor-pointer ${
                      inactive
                        ? "bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200"
                        : "bg-red-50 hover:bg-red-100 text-red-600 border-red-200"
                    }`}
                  >
                    {inactive ? <RotateCcw size={13} /> : <Ban size={13} />}
                    {inactive ? "Reativar" : "Inativar"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Importação em massa de clientes do ERP */}
      {importOpen && (
        <div className="fixed inset-0 z-60 bg-slate-900/70 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-2xl max-h-[92vh] overflow-y-auto shadow-2xl">
            <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3 sticky top-0 bg-white z-10">
              <div>
                <h3 className="text-sm font-black text-slate-900 uppercase tracking-wide">Importar clientes do ERP</h3>
                <p className="text-[11px] font-bold text-slate-500 mt-1">
                  Cadastro em massa a partir do relatório de clientes do Time Sistemas.
                </p>
              </div>
              <button type="button" onClick={() => setImportOpen(false)} disabled={importing} className="text-slate-400 hover:text-slate-700 cursor-pointer shrink-0 disabled:opacity-40" title="Fechar">
                <X size={18} />
              </button>
            </div>

            <div className="px-5 py-4 space-y-3">
              {importLoading && (
                <div className="flex items-center gap-2 text-slate-500 text-xs font-bold py-6 justify-center">
                  <Loader2 size={18} className="animate-spin" /> Carregando o arquivo de clientes do ERP…
                </div>
              )}

              {importError && (
                <div className="flex items-start gap-2 bg-red-50 border border-red-200 text-red-700 px-3 py-2.5 rounded-xl text-xs font-semibold leading-relaxed">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <span>{importError}</span>
                </div>
              )}

              {importDone && (
                <div className="flex items-start gap-2 bg-emerald-50 border border-emerald-200 text-emerald-800 px-3 py-2.5 rounded-xl text-xs font-semibold leading-relaxed">
                  <Check size={14} className="shrink-0 mt-0.5 stroke-[3px]" />
                  <span>{importDone}</span>
                </div>
              )}

              {importFile && (
                <>
                  <div className="bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-[11px] font-semibold text-slate-600 leading-relaxed">
                    Relatório de <b>{importFile.source.issuedAt}</b> · {importFile.source.total} clientes lidos ·{" "}
                    <b>{importFile.source.unique}</b> únicos no arquivo.
                  </div>

                  <div>
                    <label className={labelClass}>Loja de destino *</label>
                    <select
                      value={importCompanyId}
                      onChange={e => setImportCompanyId(e.target.value)}
                      disabled={importing}
                      className={`${inputClass} cursor-pointer`}
                    >
                      <option value="">Escolher a loja…</option>
                      {companies.map(c => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>

                  {importPlan ? (
                    <>
                      <div className="grid grid-cols-3 gap-2 text-center">
                        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-2 py-2.5">
                          <p className="text-lg font-black text-emerald-700">{importPlan.toCreate.length}</p>
                          <p className="text-[9px] font-black uppercase tracking-wider text-emerald-700/80">novos</p>
                        </div>
                        <div className="rounded-xl border border-slate-200 bg-slate-50 px-2 py-2.5">
                          <p className="text-lg font-black text-slate-700">{importPlan.skipped.length}</p>
                          <p className="text-[9px] font-black uppercase tracking-wider text-slate-500">já cadastrados</p>
                        </div>
                        <div className="rounded-xl border border-amber-200 bg-amber-50 px-2 py-2.5">
                          <p className="text-lg font-black text-amber-700">{importPlan.invalid.length}</p>
                          <p className="text-[9px] font-black uppercase tracking-wider text-amber-700/80">sem nome</p>
                        </div>
                      </div>

                      {importPlan.toCreate.length > 0 && (
                        <div className="border border-slate-200 rounded-xl p-3">
                          <p className="text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1.5">Primeiros nomes a cadastrar</p>
                          <ul className="text-[11px] font-semibold text-slate-700 space-y-0.5 max-h-32 overflow-y-auto pr-1">
                            {importPlan.toCreate.slice(0, 30).map((row, i) => (
                              <li key={i} className="truncate">{row.name}{row.city ? ` · ${row.city}` : ""}</li>
                            ))}
                          </ul>
                          {importPlan.toCreate.length > 30 && (
                            <p className="text-[10px] font-bold text-slate-400 mt-1">…e mais {importPlan.toCreate.length - 30}.</p>
                          )}
                        </div>
                      )}

                      {importPlan.toCreate.length === 0 && !importDone && (
                        <p className="text-[11px] font-bold text-slate-500">
                          Nada a importar: todos os clientes do arquivo já estão cadastrados nesta loja.
                        </p>
                      )}

                      <p className="text-[10px] font-semibold text-slate-400 leading-relaxed">
                        Os já cadastrados não são tocados (nem duplicados, nem inativados). A gravação é em lotes;
                        se uma falhar, os lotes anteriores ficam e dá para rodar de novo.
                      </p>
                    </>
                  ) : (
                    <p className="text-[11px] font-bold text-amber-700">Escolha a loja de destino para ver a prévia.</p>
                  )}

                  {importing && (
                    <div>
                      <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className="h-full bg-gold-500 transition-all"
                          style={{ width: `${importProgress.total ? Math.round((importProgress.written / importProgress.total) * 100) : 0}%` }}
                        />
                      </div>
                      <p className="text-[10px] font-bold text-slate-500 mt-1 text-center">
                        {importProgress.written} de {importProgress.total} gravados…
                      </p>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="px-5 py-4 border-t border-slate-100 flex items-center justify-end gap-2 sticky bottom-0 bg-white">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                disabled={importing}
                className="px-4 py-2 rounded-lg bg-white border border-slate-200 text-slate-700 text-[11px] font-black uppercase tracking-wider cursor-pointer disabled:opacity-50"
              >
                Fechar
              </button>
              <button
                type="button"
                onClick={handleImportConfirm}
                disabled={importing || !importPlan || importPlan.toCreate.length === 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white text-[11px] font-black uppercase tracking-wider cursor-pointer disabled:opacity-50"
              >
                {importing ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                {importing ? "Importando…" : `Importar ${importPlan?.toCreate.length ?? 0} cliente(s)`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Formulário */}
      {showForm && (
        <div className="fixed inset-0 z-60 bg-slate-900/70 flex items-center justify-center p-4">
          <form
            onSubmit={handleSave}
            className="bg-white rounded-2xl w-full max-w-2xl max-h-[92vh] overflow-y-auto shadow-2xl"
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3 sticky top-0 bg-white z-10">
              <div>
                <h3 className="text-sm font-black text-slate-900 uppercase tracking-wide">
                  {editing ? `Editar ${partyKindLabel(form.kind).toLowerCase()}` : `Novo ${partyKindLabel(form.kind).toLowerCase()}`}
                </h3>
                <p className="text-[11px] font-bold text-slate-500 mt-1">
                  Salvo no banco na hora — se a gravação falhar, o formulário fica aberto com o motivo.
                </p>
              </div>
              <button type="button" onClick={() => setShowForm(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer shrink-0" title="Fechar">
                <X size={18} />
              </button>
            </div>

            <div className="px-5 py-4 space-y-3">
              {formError && (
                <div className="flex items-start gap-2 bg-red-50 border border-red-200 text-red-700 px-3 py-2.5 rounded-xl text-xs font-semibold leading-relaxed">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <span>{formError}</span>
                </div>
              )}
              {duplicate && !formError && (
                <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 text-amber-800 px-3 py-2.5 rounded-xl text-xs font-semibold leading-relaxed">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <span className="flex-1">
                    Já existe “{duplicate.name}”
                    {duplicate.document ? ` (${duplicate.document})` : ""} nesta loja
                    {duplicate.active === false ? " (hoje inativo)" : ""}. Gravar assim criaria um segundo
                    cadastro da mesma pessoa.
                  </span>
                  <button
                    type="button"
                    onClick={() => openEdit(duplicate)}
                    className="shrink-0 px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-900 font-black text-[10px] uppercase tracking-wider cursor-pointer hover:bg-amber-100"
                  >
                    Editar o existente
                  </button>
                </div>
              )}

              <div>
                <label className={labelClass}>Loja *</label>
                {isAdmin ? (
                  <select
                    value={form.companyId}
                    onChange={e => setForm(prev => ({ ...prev, companyId: e.target.value, companyName: companyNameOf(e.target.value) }))}
                    className={`${inputClass} cursor-pointer`}
                  >
                    <option value="">Escolher a loja…</option>
                    {companies.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                ) : (
                  <p className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700">
                    <Building2 size={13} /> {companyNameOf(form.companyId) || form.companyName || user.companyName || "—"}
                  </p>
                )}
                {!ownCompanyId && !isAdmin && (
                  <p className="text-[10px] font-bold text-red-600 mt-1 leading-relaxed">
                    Seu acesso não tem loja vinculada, por isso o banco não aceita este cadastro.
                    Peça ao administrador para vincular sua loja ao seu operador.
                  </p>
                )}
              </div>

              <div>
                <label className={labelClass}>Nome / razão social *</label>
                <input
                  type="text"
                  value={form.name}
                  onChange={e => setField("name", e.target.value)}
                  placeholder={form.kind === "FORNECEDOR" ? "Ex: Distribuidora de Pneus Sul Ltda" : "Ex: João da Silva"}
                  className={inputClass}
                  autoFocus
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>CPF / CNPJ</label>
                  <input
                    type="text"
                    value={form.document}
                    onChange={e => setField("document", e.target.value)}
                    onBlur={e => setField("document", formatDocument(e.target.value))}
                    placeholder="Ex: 00.000.000/0001-00"
                    inputMode="numeric"
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div>
                  <label className={labelClass}>Pessoa de contato</label>
                  <input
                    type="text"
                    value={form.contactName}
                    onChange={e => setField("contactName", e.target.value)}
                    placeholder="Ex: Carlos (vendas)"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className={labelClass}>Telefone / WhatsApp</label>
                  <input
                    type="tel"
                    value={form.phone}
                    onChange={e => setField("phone", e.target.value)}
                    onBlur={e => setField("phone", formatPhone(e.target.value))}
                    placeholder="Ex: (75) 99999-0000"
                    inputMode="tel"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className={labelClass}>E-mail</label>
                  <input
                    type="email"
                    value={form.email}
                    onChange={e => setField("email", e.target.value)}
                    placeholder="Ex: vendas@empresa.com.br"
                    className={inputClass}
                  />
                </div>
              </div>

              <div>
                <label className={labelClass}>Endereço (rua, número, bairro)</label>
                <input
                  type="text"
                  value={form.address}
                  onChange={e => setField("address", e.target.value)}
                  className={inputClass}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_90px] gap-3">
                <div>
                  <label className={labelClass}>Cidade</label>
                  <input
                    type="text"
                    value={form.city}
                    onChange={e => setField("city", e.target.value)}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className={labelClass}>UF</label>
                  <input
                    type="text"
                    value={form.state}
                    onChange={e => setField("state", e.target.value.toUpperCase().slice(0, 2))}
                    placeholder="BA"
                    maxLength={2}
                    className={`${inputClass} text-center uppercase`}
                  />
                </div>
              </div>

              <div>
                <label className={labelClass}>Observações</label>
                <textarea
                  rows={3}
                  value={form.notes}
                  onChange={e => setField("notes", e.target.value)}
                  placeholder="Ex: prazo de pagamento, transportadora habitual, o que costuma comprar…"
                  className={inputClass}
                />
              </div>

              {editing && (
                <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.active}
                    onChange={e => setField("active", e.target.checked)}
                    className="w-4 h-4 accent-slate-900 cursor-pointer"
                  />
                  Cadastro ativo (inativo some da lista, mas não é apagado)
                </label>
              )}
            </div>

            <div className="px-5 py-4 border-t border-slate-100 flex items-center justify-end gap-2 sticky bottom-0 bg-white">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                disabled={submitting}
                className="px-4 py-2 rounded-lg bg-white border border-slate-200 text-slate-700 text-[11px] font-black uppercase tracking-wider cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white text-[11px] font-black uppercase tracking-wider cursor-pointer disabled:opacity-50"
              >
                {submitting ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                {submitting ? "Salvando…" : editing ? "Salvar alterações" : "Cadastrar"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
