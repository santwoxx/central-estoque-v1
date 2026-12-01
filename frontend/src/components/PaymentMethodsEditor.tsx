import React from "react";
import { Plus, Trash2, Wallet } from "lucide-react";
import { PaymentMethod, PaymentSplit } from "../types";
import { PAYMENT_METHODS } from "../utils/calculationAssumptions";
import { formatBRL, parsePriceInput } from "../utils";

// ─────────────────────────────────────────────────────────────────
// Forma de pagamento da venda
//
// Uma venda pode ser paga com MAIS DE UMA forma: cada linha diz a forma e
// o valor pago nela; somando tudo tem que fechar o total da venda. É esse
// registro que alimenta as Premissas de cálculo do relatório mensal
// (imposto + taxa por forma, média ponderada pelo valor em cada forma).
// Deixar em branco = venda sem forma de pagamento informada (os relatórios
// mostram esse valor separado, sem inventar taxa).
// ─────────────────────────────────────────────────────────────────

interface PaymentMethodsEditorProps {
  value: PaymentSplit[];
  onChange: (next: PaymentSplit[]) => void;
  totalAmount: number;                 // total da venda (R$), para conferência
  accentRingClass?: string;
}

const MONEY_EPS = 0.01;

export default function PaymentMethodsEditor({ value, onChange, totalAmount, accentRingClass = "" }: PaymentMethodsEditorProps) {
  const splits = value.length ? value : [{ method: "PIX_DINHEIRO" as PaymentMethod, amount: 0 }];
  const sum = value.reduce((acc, s) => acc + (Number(s.amount) || 0), 0);
  const remaining = Math.round((totalAmount - sum) * 100) / 100;
  const closes = Math.abs(remaining) < MONEY_EPS;
  const anyFilled = value.some(s => s.amount > 0);

  const update = (index: number, patch: Partial<PaymentSplit>) => {
    const base = value.length ? value : splits;
    const next = base.map((s, i) => (i === index ? { ...s, ...patch } : s));
    onChange(next);
  };

  const addSplit = () => {
    const base = value.length ? value : splits;
    const suggested = Math.max(0, Math.round(remaining * 100) / 100);
    onChange([...base, { method: "CARTAO_CREDITO", amount: base.length ? suggested : 0 }]);
  };

  const removeSplit = (index: number) => {
    const base = value.length ? value : splits;
    onChange(base.filter((_, i) => i !== index));
  };

  const fillRemaining = (index: number) => {
    const base = value.length ? value : splits;
    const others = base.reduce((acc, s, i) => acc + (i === index ? 0 : Number(s.amount) || 0), 0);
    const amount = Math.max(0, Math.round((totalAmount - others) * 100) / 100);
    update(index, { amount });
  };

  return (
    <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[10px] font-black text-sky-800 uppercase tracking-wider flex items-center gap-1.5">
          <Wallet size={12} /> Forma de pagamento <span className="font-bold normal-case tracking-normal text-sky-700/70">(opcional)</span>
        </p>
        <span className="text-[10px] font-bold text-sky-800/80">Total da venda {formatBRL(totalAmount)}</span>
      </div>

      {splits.map((split, index) => (
        <div key={index} className="flex items-center gap-2">
          <select
            value={split.method}
            onChange={e => update(index, { method: e.target.value as PaymentMethod })}
            className={`flex-1 min-w-0 px-2 py-1.5 text-xs text-slate-800 bg-white border border-sky-200 rounded-lg outline-none focus:ring-1 focus:ring-sky-500 font-semibold cursor-pointer ${accentRingClass}`}
          >
            {PAYMENT_METHODS.map(p => (
              <option key={p.method} value={p.method}>{p.label}</option>
            ))}
          </select>
          <div className="relative w-28 shrink-0">
            <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400">R$</span>
            <input
              type="text"
              inputMode="decimal"
              value={split.amount ? String(split.amount).replace(".", ",") : ""}
              onChange={e => update(index, { amount: parsePriceInput(e.target.value) ?? 0 })}
              placeholder="0,00"
              className={`w-full pl-7 pr-2 py-1.5 text-xs text-slate-800 bg-white border border-sky-200 rounded-lg outline-none focus:ring-1 focus:ring-sky-500 font-mono text-right ${accentRingClass}`}
            />
          </div>
          <button
            type="button"
            onClick={() => fillRemaining(index)}
            title="Preencher com o restante do total"
            className="shrink-0 px-2 py-1.5 text-[9px] font-black uppercase tracking-wider rounded-lg border border-sky-200 bg-white text-sky-700 hover:bg-sky-100 cursor-pointer"
          >
            restante
          </button>
          {splits.length > 1 && (
            <button
              type="button"
              onClick={() => removeSplit(index)}
              title="Remover esta forma"
              className="shrink-0 p-1.5 text-red-500 hover:bg-red-50 rounded-lg cursor-pointer"
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>
      ))}

      <div className="flex items-center justify-between gap-2 flex-wrap">
        <button
          type="button"
          onClick={addSplit}
          className="flex items-center gap-1 px-2 py-1 text-[10px] font-black uppercase tracking-wider rounded-lg border border-sky-200 bg-white text-sky-700 hover:bg-sky-100 cursor-pointer"
        >
          <Plus size={11} /> adicionar forma
        </button>
        {anyFilled && (
          <span className={`text-[10px] font-bold ${closes ? "text-emerald-700" : "text-amber-700"}`}>
            pago {formatBRL(sum)} {closes ? "✓ fecha o total" : `· ${remaining > 0 ? `faltam ${formatBRL(remaining)}` : `passou ${formatBRL(-remaining)}`}`}
          </span>
        )}
      </div>
      <p className="text-[9px] font-semibold text-sky-800/60 leading-snug">
        Em branco, a venda entra no relatório sem taxa calculada (forma não informada). Venda com mais de uma forma usa a média das taxas ponderada pelo valor de cada forma.
      </p>
    </div>
  );
}
