import React, { useId } from "react";
import { CalendarRange, X } from "lucide-react";
import {
  ALL_DATE_RANGE,
  DATE_RANGE_PRESETS,
  dateRangeLabel,
  isDateRangeActive,
  type DateRangePresetId,
  type DateRangeValue
} from "../utils/dateRange";

// ─────────────────────────────────────────────────────────────────
// Seletor de período das listas: presets (Hoje, Últimos 7/30 dias, Este
// mês…) + Personalizado com data inicial/final. A definição do período
// mora em utils/dateRange.ts — aqui é só a cara, igual em todas as telas.
//
// Quem chama guarda o DateRangeValue e filtra com rangeMillis() +
// inDateRange() no useMemo da lista: é assim que lista, contadores da
// própria lista e exportação CSV continuam lendo a mesma coisa.
// ─────────────────────────────────────────────────────────────────

interface DateRangeFilterProps {
  value: DateRangeValue;
  onChange: (value: DateRangeValue) => void;
  /** Rótulo ao lado dos botões. "" esconde. */
  label?: string;
  /** Presets visíveis (com Personalizado sempre por último, se pedido). */
  presets?: DateRangePresetId[];
  className?: string;
}

const inputClass =
  "px-2 py-1.5 border border-slate-200 rounded-lg bg-white text-slate-900 text-[11px] font-bold outline-none focus:ring-2 focus:ring-gold-500/20 focus:border-gold-500 cursor-pointer";

export default function DateRangeFilter({
  value,
  onChange,
  label = "Período",
  presets = DATE_RANGE_PRESETS.map(p => p.id),
  className = ""
}: DateRangeFilterProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const active = isDateRangeActive(value);
  const visiblePresets = DATE_RANGE_PRESETS.filter(p => presets.includes(p.id));

  const pick = (preset: DateRangePresetId) => onChange({ ...value, preset });

  return (
    <div className={`flex flex-wrap items-center gap-x-2 gap-y-1.5 ${className}`}>
      {label && (
        <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-slate-500">
          <CalendarRange size={13} className="text-gold-600" /> {label}:
        </span>
      )}

      <div className="flex flex-wrap gap-1 p-1 bg-slate-100/70 rounded-xl border border-slate-200/70 max-w-full">
        {visiblePresets.map(preset => {
          const selected = value.preset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => pick(preset.id)}
              aria-pressed={selected}
              className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all cursor-pointer ${
                selected
                  ? "bg-slate-900 text-white shadow-sm"
                  : "bg-transparent text-slate-500 hover:bg-white hover:text-slate-800"
              }`}
            >
              {preset.id === "CUSTOM" ? "De/Até" : preset.label}
            </button>
          );
        })}
      </div>

      {value.preset === "CUSTOM" && (
        <span className="inline-flex flex-wrap items-center gap-1.5 text-[11px] font-bold text-slate-600">
          <label htmlFor={`${uid}-from`}>De</label>
          <input
            id={`${uid}-from`}
            type="date"
            value={value.from}
            max={value.to || undefined}
            onChange={e => onChange({ ...value, preset: "CUSTOM", from: e.target.value })}
            className={inputClass}
          />
          <label htmlFor={`${uid}-to`}>Até</label>
          <input
            id={`${uid}-to`}
            type="date"
            value={value.to}
            min={value.from || undefined}
            onChange={e => onChange({ ...value, preset: "CUSTOM", to: e.target.value })}
            className={inputClass}
          />
        </span>
      )}

      {active && (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-gold-300 bg-gold-50 px-2.5 py-1 text-[10px] font-black uppercase tracking-wider text-gold-800">
          {dateRangeLabel(value)}
          <button
            type="button"
            onClick={() => onChange({ ...ALL_DATE_RANGE })}
            title="Limpar o filtro de período (mostrar tudo)"
            aria-label="Limpar o filtro de período"
            className="cursor-pointer hover:text-gold-950"
          >
            <X size={12} className="stroke-[3px]" />
          </button>
        </span>
      )}
    </div>
  );
}
