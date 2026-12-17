import React, { useEffect, useMemo, useRef, useState } from "react";
import { Bot, Download, Loader2, Send, Settings2, Sparkles, Trash2, User as UserIcon } from "lucide-react";
import { Company, MovementLog, StockItem } from "../types";
import { useParties, type PartiesUser } from "../hooks/useParties";
import {
  AssistantReport, AssistantTable, answerQuestion, buildContextSummary, normalizeText, tableToText
} from "../utils/assistant";
import {
  chatWithLocalModel, DEFAULT_LOCAL_MODEL_URL, listLocalModels, LocalModelConfig, LocalModelMessage
} from "../utils/localModel";

// ─────────────────────────────────────────────────────────────────
// Aba "Assistente IA" do Estoque Unificado
//
// Duas camadas, e a de baixo nunca depende da de cima:
//   1. Assistente embutido (utils/assistant.ts): entende a pergunta,
//      calcula com os dados da tela e monta planilhas. Sempre funciona,
//      sem internet e sem baixar nada.
//   2. Modelo local opcional (Ollama, utils/localModel.ts): cobre as
//      perguntas livres, recebendo os números já calculados como contexto.
//      Se ele não estiver no ar, o chat continua funcionando na camada 1.
//
// Tudo roda no aparelho: nenhuma pergunta, venda ou cliente sai daqui.
// ─────────────────────────────────────────────────────────────────

interface AssistantChatProps {
  items: StockItem[];
  movements: MovementLog[];
  companies: Company[];
  user: {
    uid: string;
    email: string;
    displayName: string;
    role: string;
    companyId?: string;
    companyName?: string;
  };
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  table?: AssistantTable;
  report?: AssistantReport;
  suggestions?: string[];
  source?: "embutido" | "ollama";
}

const QUICK_QUESTIONS = [
  "Quantas vendas fiz hoje?",
  "Vendas do mês por loja",
  "Quanto tem em estoque?",
  "Produtos mais vendidos do mês",
  "Clientes que mais compraram",
  "Gerar planilha de vendas do mês"
];

const SYSTEM_PROMPT = [
  "Você é o assistente da Central Estoque, um sistema de estoque de pneus.",
  "Responda em português do Brasil, curto e direto, sem markdown pesado.",
  "Use SOMENTE os números dos dados fornecidos pelo sistema.",
  "Se o dado não estiver lá, diga que não tem e sugira a tela do sistema.",
  "NUNCA invente venda, preço, cliente ou saldo de estoque."
].join(" ");

// Preferências do modelo local ficam no aparelho, não no banco.
const readPref = (key: string, fallback = ""): string => {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
};
const writePref = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Sem armazenamento: vale só para esta sessão.
  }
};

const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function downloadReport(report: AssistantReport) {
  const blob = new Blob([report.csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = report.fileName;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function TableView({ table }: { table: AssistantTable }) {
  return (
    <div className="mt-2 space-y-1">
      {table.title && <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">{table.title}</p>}
      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="min-w-full text-[11px]">
          <thead>
            <tr className="bg-slate-900 text-white">
              {table.columns.map((c) => (
                <th key={c} className="px-2.5 py-1.5 text-left font-black uppercase tracking-wide whitespace-nowrap">{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, i) => (
              <tr key={i} className={i % 2 ? "bg-slate-50" : "bg-white"}>
                {row.map((cell, j) => (
                  <td key={j} className="px-2.5 py-1.5 text-slate-700 font-semibold whitespace-nowrap">{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function MessageBubble({ message, onSuggestion }: { message: ChatMessage; onSuggestion: (text: string) => void }) {
  const isUser = message.role === "user";
  return (
    <div className={`flex gap-2 ${isUser ? "justify-end" : "justify-start"}`}>
      {!isUser && (
        <div className="h-7 w-7 shrink-0 rounded-full bg-slate-900 text-gold-400 flex items-center justify-center">
          <Bot size={14} />
        </div>
      )}
      <div className={`max-w-[92%] sm:max-w-[80%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
        isUser ? "bg-gold-600 text-white rounded-br-sm" : "bg-white text-slate-700 border border-slate-200 rounded-bl-sm shadow-sm"
      }`}>
        <p className="whitespace-pre-line font-semibold">{message.text}</p>
        {message.table && <TableView table={message.table} />}
        {message.report && (
          <button
            type="button"
            onClick={() => downloadReport(message.report!)}
            className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black uppercase tracking-wide cursor-pointer"
          >
            <Download size={12} /> Baixar {message.report.fileName}
          </button>
        )}
        {!isUser && message.source === "ollama" && (
          <p className="mt-1.5 text-[9px] font-black uppercase tracking-wider text-slate-400">Modelo local · números conferidos pelo sistema</p>
        )}
        {message.suggestions && message.suggestions.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {message.suggestions.slice(0, 4).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => onSuggestion(s)}
                className="px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-600 text-[10px] font-bold cursor-pointer"
              >
                {s}
              </button>
            ))}
          </div>
        )}
      </div>
      {isUser && (
        <div className="h-7 w-7 shrink-0 rounded-full bg-gold-600 text-white flex items-center justify-center">
          <UserIcon size={14} />
        </div>
      )}
    </div>
  );
}

export default function AssistantChat({ items, movements, companies, user }: AssistantChatProps) {
  // Cadastro de contatos: é ele que responde "quantos clientes eu tenho?".
  // A leitura respeita as regras do banco (admin: tudo; dono: a loja dele;
  // vendedor: nada) e falha em silêncio, com o aviso dentro do assistente.
  const parties = useParties(user as PartiesUser);

  const ctx = useMemo(
    () => ({
      items,
      movements,
      companies,
      user,
      customers: parties.customers,
      suppliers: parties.suppliers,
      partiesError: parties.error
    }),
    [items, movements, companies, user, parties.customers, parties.suppliers, parties.error]
  );

  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    const welcome = answerQuestion("", ctx);
    return [{ id: "welcome", role: "assistant", text: welcome.text, suggestions: welcome.suggestions, source: "embutido" }];
  });
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  // ── Modelo local (opcional) ──────────────────────────────────
  const [showSettings, setShowSettings] = useState(false);
  const [useModel, setUseModel] = useState(() => readPref("cs.ai.ollama.enabled", "0") === "1");
  const [modelUrl, setModelUrl] = useState(() => readPref("cs.ai.ollama.url", DEFAULT_LOCAL_MODEL_URL));
  const [modelName, setModelName] = useState(() => readPref("cs.ai.ollama.model", ""));
  const [testState, setTestState] = useState<{ status: "idle" | "loading" | "ok" | "error"; text: string }>({ status: "idle", text: "" });

  useEffect(() => writePref("cs.ai.ollama.enabled", useModel ? "1" : "0"), [useModel]);
  useEffect(() => writePref("cs.ai.ollama.url", modelUrl), [modelUrl]);
  useEffect(() => writePref("cs.ai.ollama.model", modelName), [modelName]);

  // ── Descoberta automática ────────────────────────────────────
  // O Fechamento Central Estoque instala o Ollama e o modelo sozinho. Na
  // primeira vez que esta aba abre (sem preferência salva), ela procura a
  // IA e já liga tudo: ninguém precisa digitar nome de modelo.
  // Se não houver Ollama (ou a origem não estiver liberada), fica calado e
  // o assistente embutido continua.
  const hadSavedPreference = useRef(readPref("cs.ai.ollama.enabled", "") !== "");
  useEffect(() => {
    let alive = true;
    listLocalModels({ url: modelUrl, model: modelName })
      .then((models) => {
        if (!alive || models.length === 0) return;
        if (!modelName) {
          setModelName(models.find((m) => m.toLowerCase().startsWith("llama3.2:1b")) || models[0]);
        }
        if (!hadSavedPreference.current) setUseModel(true);
      })
      .catch(() => {
        // Sem IA local: o embutido responde tudo menos a conversa livre.
      });
    return () => {
      alive = false;
    };
    // Uma vez, ao abrir a aba.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  const testConnection = async () => {
    setTestState({ status: "loading", text: "Conectando ao modelo local…" });
    try {
      const models = await listLocalModels({ url: modelUrl, model: modelName });
      setTestState({
        status: "ok",
        text: models.length
          ? `Ollama no ar. Modelos baixados: ${models.slice(0, 6).join(", ")}${models.length > 6 ? "…" : ""}.`
          : "Ollama no ar, mas nenhum modelo baixado ainda. Rode: ollama pull llama3.2:3b"
      });
      if (!modelName && models.length > 0) {
        // Já preenche o campo com o modelo que o Fechamento Central Estoque
        // instala por padrão (ou o primeiro que existir na máquina), para
        // ninguém precisar digitar nome de modelo.
        setModelName(models.find((m) => m.toLowerCase().startsWith("llama3.2:1b")) || models[0]);
      }
    } catch (err: any) {
      setTestState({ status: "error", text: err?.message || String(err) });
    }
  };

  // ── Enviar ─────────────────────────────────────────────────
  const send = async (raw?: string) => {
    const text = (raw ?? input).trim();
    if (!text || busy) return;
    setInput("");
    const history: LocalModelMessage[] = messages
      .slice(-6)
      .map((m) => ({ role: m.role === "user" ? "user" : "assistant", content: m.text }));
    setMessages((prev) => [...prev, { id: uid(), role: "user", text }]);
    setBusy(true);

    const local = answerQuestion(text, ctx);
    let reply: ChatMessage = {
      id: uid(),
      role: "assistant",
      text: local.text,
      table: local.table,
      report: local.report,
      suggestions: local.suggestions,
      source: "embutido"
    };

    // O modelo entra: (a) quando o embutido não soube responder, ou (b)
    // quando a pergunta pede conversa (explicar, analisar, comparar...).
    // Pergunta de número pura continua só com a conta exata do sistema.
    const wantsConversation = /\b(explique|explica|por que|porque|como|resuma|resumo|analise|analisa|compare|comparar|sugira|sugestao|o que acha|me ajuda|ajude|converse|conversar|quem e voce|ola|oi)\b/.test(
      normalizeText(text)
    );
    const config: LocalModelConfig = { url: modelUrl, model: modelName };
    let extra: ChatMessage | null = null;

    if (useModel && modelName.trim() && (local.intent === "ajuda" || wantsConversation)) {
      try {
        const context =
          `DADOS DO SISTEMA AGORA:\n${buildContextSummary(ctx)}\n\n` +
          `O QUE A FERRAMENTA LOCAL JÁ CALCULOU:\n${local.text}\n${tableToText(local.table)}`;
        const answer = await chatWithLocalModel(config, [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "system", content: context },
          ...history,
          { role: "user", content: text }
        ]);
        if (local.intent === "ajuda") {
          // Sem resposta exata: o modelo é a resposta.
          reply = { ...reply, text: answer, source: "ollama", suggestions: undefined };
        } else {
          // Com números exatos na tela, o modelo vira um complemento em
          // bolha separada — nunca substitui a conta do sistema.
          extra = { id: uid(), role: "assistant", text: answer, source: "ollama" };
        }
      } catch (err: any) {
        if (local.intent === "ajuda") {
          reply = {
            ...reply,
            text: `${local.text}\n\n(Modelo local indisponível: ${err?.message || err}. Respondi pelo assistente embutido.)`
          };
        }
      }
    }

    setMessages((prev) => [...prev, reply, ...(extra ? [extra] : [])]);
    setBusy(false);
  };

  const statusLabel = useModel && modelName.trim()
    ? `Modelo local: ${modelName}`
    : "Assistente embutido · 100% no aparelho";

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
            <Sparkles size={16} className="text-gold-600" /> Assistente IA
          </h3>
          <p className="text-[11px] text-slate-500 font-semibold leading-relaxed">
            Pergunte sobre vendas, estoque e clientes, ou peça uma planilha. {statusLabel} — nada sai do seu computador.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-[11px] font-black uppercase tracking-wide cursor-pointer"
          >
            <Settings2 size={13} /> Modelo local
          </button>
          <button
            type="button"
            onClick={() => {
              const welcome = answerQuestion("", ctx);
              setMessages([{ id: "welcome", role: "assistant", text: welcome.text, suggestions: welcome.suggestions, source: "embutido" }]);
            }}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-[11px] font-black uppercase tracking-wide cursor-pointer"
          >
            <Trash2 size={13} /> Limpar
          </button>
        </div>
      </div>

      {showSettings && (
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-3">
          <label className="flex items-start gap-2 text-xs font-bold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={useModel}
              onChange={(e) => setUseModel(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-gold-600"
            />
            <span>
              Usar um modelo de IA local (Ollama) para perguntas livres
              <span className="block text-[10px] font-semibold text-slate-500">
                Opcional. O assistente embutido continua respondendo vendas, estoque, clientes e planilhas sem ele.
              </span>
            </span>
          </label>
          <div className="grid sm:grid-cols-2 gap-2">
            <div>
              <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Endereço do Ollama</label>
              <input
                type="text"
                value={modelUrl}
                onChange={(e) => setModelUrl(e.target.value)}
                placeholder={DEFAULT_LOCAL_MODEL_URL}
                className="w-full px-3 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-200 rounded-xl outline-none focus:ring-4 focus:ring-gold-500/10 focus:border-gold-500"
              />
            </div>
            <div>
              <label className="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Modelo</label>
              <input
                type="text"
                value={modelName}
                onChange={(e) => setModelName(e.target.value)}
                placeholder="ex.: llama3.2:1b"
                className="w-full px-3 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-200 rounded-xl outline-none focus:ring-4 focus:ring-gold-500/10 focus:border-gold-500"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={testConnection}
              disabled={testState.status === "loading"}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-black uppercase tracking-wide cursor-pointer disabled:opacity-50"
            >
              {testState.status === "loading" ? <Loader2 size={12} className="animate-spin" /> : null}
              Testar conexão
            </button>
            {testState.text && (
              <span className={`text-[11px] font-semibold ${testState.status === "ok" ? "text-emerald-700" : testState.status === "error" ? "text-red-600" : "text-slate-500"}`}>
                {testState.text}
              </span>
            )}
          </div>
          <p className="text-[10px] text-slate-500 font-semibold leading-relaxed">
            Se o programa <b>Fechamento Central Estoque</b> estiver instalado neste computador, a IA já vem pronta
            (ele baixa o Ollama e o modelo sozinho): basta clicar em <b>Testar conexão</b> e o modelo é preenchido.
            Para instalar à mão: baixe o Ollama em ollama.com, rode <b>ollama pull llama3.2:1b</b> e deixe o Ollama aberto.
            Se a conexão for recusada, abra o Ollama com a variável <b>OLLAMA_ORIGINS</b> apontando para este sistema
            (ou <b>*</b>). O modelo roda no seu computador; nenhum dado vai para a internet.
          </p>
        </div>
      )}

      <div
        ref={scrollRef}
        className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 sm:p-4 min-h-[380px] max-h-[520px] overflow-y-auto space-y-3"
      >
        {messages.map((message) => (
          <React.Fragment key={message.id}>
            <MessageBubble message={message} onSuggestion={(s) => send(s)} />
          </React.Fragment>
        ))}
        {busy && (
          <div className="flex items-center gap-2 text-slate-400 text-xs font-bold">
            <Loader2 size={14} className="animate-spin" /> Calculando…
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {QUICK_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            onClick={() => send(q)}
            disabled={busy}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-[10px] font-bold cursor-pointer disabled:opacity-50"
          >
            {q}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
        className="flex items-center gap-2"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ex.: quantas vendas fiz hoje? / gere a planilha do estoque"
          className="flex-1 px-3.5 py-2.5 text-xs font-semibold text-slate-800 bg-white border border-slate-200 rounded-xl outline-none focus:ring-4 focus:ring-gold-500/10 focus:border-gold-500"
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-gradient-to-r from-gold-600 to-amber-550 text-white text-xs font-extrabold shadow-sm hover:scale-[1.01] active:scale-[0.99] transition-all cursor-pointer disabled:opacity-50"
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Enviar
        </button>
      </form>
    </div>
  );
}
