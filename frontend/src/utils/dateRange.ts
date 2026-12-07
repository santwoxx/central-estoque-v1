// ─────────────────────────────────────────────────────────────────
// Filtro de período compartilhado (presets + data inicial/final)
//
// Uma definição só de "últimos 7 dias", "este mês" e "de/até" para todas
// as telas que listam coisa com data: histórico de Entradas e Saídas,
// Auditoria, Aprovar Baixas, Reservas, Sugestões, Dashboard e o cadastro
// de fornecedores/clientes. Antes cada tela tinha a sua conta — ou nem
// tinha filtro nenhum e a lista inteira vinha misturada — e "últimos 7
// dias" significava uma coisa numa tela e outra na vizinha.
//
// Semântica (a mesma em todo lugar):
//   • tudo em dia CIVIL local: "últimos 7 dias" são hoje e os 6 anteriores,
//     do primeiro minuto do primeiro dia ao último do último;
//   • CUSTOM sem uma das pontas = sem limite naquela ponta;
//   • registro SEM data (timestamp ausente) só aparece sem limite de
//     início — com período fechado ele não entra, porque afirmar que ele
//     é "de hoje" seria inventar a data dele.
// ─────────────────────────────────────────────────────────────────

export type DateRangePresetId =
  | "ALL"
  | "TODAY"
  | "YESTERDAY"
  | "7D"
  | "15D"
  | "30D"
  | "90D"
  | "THIS_MONTH"
  | "LAST_MONTH"
  | "CUSTOM";

export interface DateRangeValue {
  preset: DateRangePresetId;
  /** "AAAA-MM-DD" ou "" (sem limite). Só vale no CUSTOM. */
  from: string;
  /** "AAAA-MM-DD" ou "" (sem limite). Só vale no CUSTOM. */
  to: string;
}

export const ALL_DATE_RANGE: DateRangeValue = { preset: "ALL", from: "", to: "" };

export const DATE_RANGE_PRESETS: Array<{ id: DateRangePresetId; label: string }> = [
  { id: "ALL", label: "Todo o período" },
  { id: "TODAY", label: "Hoje" },
  { id: "YESTERDAY", label: "Ontem" },
  { id: "7D", label: "Últimos 7 dias" },
  { id: "15D", label: "Últimos 15 dias" },
  { id: "30D", label: "Últimos 30 dias" },
  { id: "90D", label: "Últimos 90 dias" },
  { id: "THIS_MONTH", label: "Este mês" },
  { id: "LAST_MONTH", label: "Mês passado" },
  { id: "CUSTOM", label: "Personalizado" }
];

export const dateRangePresetLabel = (id: DateRangePresetId): string =>
  DATE_RANGE_PRESETS.find(p => p.id === id)?.label || "Todo o período";

/** "AAAA-MM-DD" local (nunca UTC: às 22h no Brasil o UTC já virou o dia seguinte). */
export function localDayKey(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseDayKey(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  if (!match) return null;
  const [, y, m, d] = match.map(Number);
  const date = new Date(y, m - 1, d);
  // 2026-02-31 rola para março em vez de falhar: conferir os componentes.
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  return date;
}

const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const endOfDay = (d: Date) => { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; };

export interface DateRangeMillis {
  /** Primeiro instante do período (0 = sem limite de início). */
  start: number;
  /** Último instante do período (Infinity = sem limite de fim). */
  end: number;
}

export function rangeMillis(value: DateRangeValue, now: Date = new Date()): DateRangeMillis {
  const today = startOfDay(now);
  const daysBack = (n: number): DateRangeMillis => {
    const start = new Date(today);
    start.setDate(start.getDate() - (n - 1));
    return { start: start.getTime(), end: endOfDay(today).getTime() };
  };

  switch (value.preset) {
    case "TODAY":
      return { start: today.getTime(), end: endOfDay(today).getTime() };
    case "YESTERDAY": {
      const y = new Date(today);
      y.setDate(y.getDate() - 1);
      return { start: y.getTime(), end: endOfDay(y).getTime() };
    }
    case "7D": return daysBack(7);
    case "15D": return daysBack(15);
    case "30D": return daysBack(30);
    case "90D": return daysBack(90);
    case "THIS_MONTH":
      return {
        start: new Date(today.getFullYear(), today.getMonth(), 1).getTime(),
        end: endOfDay(new Date(today.getFullYear(), today.getMonth() + 1, 0)).getTime()
      };
    case "LAST_MONTH":
      return {
        start: new Date(today.getFullYear(), today.getMonth() - 1, 1).getTime(),
        end: endOfDay(new Date(today.getFullYear(), today.getMonth(), 0)).getTime()
      };
    case "CUSTOM": {
      const from = value.from ? parseDayKey(value.from) : null;
      const to = value.to ? parseDayKey(value.to) : null;
      let start = from ? from.getTime() : 0;
      let end = to ? endOfDay(to).getTime() : Infinity;
      // De/Até invertidos por digitação: o período vale entre os dois, não vazio.
      if (start > end) [start, end] = [end === Infinity ? start : startOfDay(new Date(end)).getTime(), start === 0 ? end : endOfDay(new Date(start)).getTime()];
      return { start, end };
    }
    case "ALL":
    default:
      return { start: 0, end: Infinity };
  }
}

/** O instante cai dentro do período? Sem data só entra sem limite de início. */
export function inDateRange(millis: number, range: DateRangeMillis): boolean {
  if (!millis) return range.start <= 0;
  return millis >= range.start && millis <= range.end;
}

export const isDateRangeActive = (value: DateRangeValue): boolean => value.preset !== "ALL";

/** "07/03/2026" — para título de relatório e mensagens de tela vazia. */
export function formatDayKey(key: string): string {
  const date = parseDayKey(key);
  if (!date) return key || "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

export function dateRangeLabel(value: DateRangeValue): string {
  if (value.preset === "CUSTOM") {
    const from = value.from ? formatDayKey(value.from) : "início";
    const to = value.to ? formatDayKey(value.to) : "hoje";
    return `De ${from} até ${to}`;
  }
  return dateRangePresetLabel(value.preset);
}
