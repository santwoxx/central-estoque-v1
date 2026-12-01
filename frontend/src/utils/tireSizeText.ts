// ─────────────────────────────────────────────────────────────────
// Medida de pneu dentro de um texto (descrição da nota fiscal, do relatório,
// da planilha colada)
//
// Os leitores da importação (utils/parsers.ts) só reconheciam medida de carro
// ("205/55R16"). A de caminhão saía errada — "295/80R22.5" virava "295/80R22" —
// ou não saía: "275/80 R22,5", "1000-20", "11.00R22", "7.50-16", "17.5-25". Na
// nota fiscal, sem medida reconhecida, a UNIDADE ("UN") ia para o lugar da
// medida. Aqui ficam todos os formatos, numa ordem só, do mais específico para
// o mais geral — a primeira regra que casar vence.
//
// Saída padronizada (a busca do sistema compara só os números, então o jeito de
// escrever não atrapalha achar o pneu depois):
//   carro/van/caminhão métrico  205/55R16 · 195/75R16C · 295/80R22.5
//   sem perfil                  185R14C
//   polegada radial (caminhão)  11R22.5 · 11.00R22
//   convencional                7.50-16 · 17.5-25 · 1000-20 · 750-16
//   agrícola com perfil         12.5/80-18
//   polegada (caminhonete)      31X10.50R15
//
// Sem lookbehind de propósito: o Safari antigo dos iPhones não entende, e a
// tela de importação inteira deixaria de abrir.
// ─────────────────────────────────────────────────────────────────

export interface FoundTireSize {
  size: string;
  // Onde a medida está no texto (sem o separador antes dela): os leitores usam
  // para separar o que vem antes (marca) do que vem depois (modelo).
  index: number;
  length: number;
}

// Antes da medida: começo do texto ou qualquer coisa que não seja número ou
// separador decimal (letras valem: "LT265/75R16", "PNEU295/80R22.5").
const START = "(^|[^0-9.,])";
// Idem, sem a barra: impede que "55R16" (o fim de "205/55R16") seja lido como
// medida em polegada.
const START_NO_SLASH = "(^|[^0-9.,/])";
// Aro: inteiro ou com meio (17.5, 19.5, 22.5, 24.5), vírgula vale; nunca seguido
// de outro número ("22,5" inteiro, não "22").
const RIM = "(\\d{2}(?:[.,]5)?)(?![0-9])";
// Sufixo colado no aro (C de carga/van, LT, XL), desde que não seja o começo de
// uma palavra ("R16 C107/105R" sim; "R16CONTINENTAL" não).
const SUFFIX = "(?:(C|LT|XL)(?![A-Z]))?";

const dot = (value: string) => value.replace(",", ".");
const num = (value: string) => parseFloat(dot(value));
// Aro de 8 (empilhadeira, 5.00-8) a 54 (agrícola grande, 18.4-38, 520/85R46).
const rimOk = (rim: string) => num(rim) >= 8 && num(rim) <= 54;
const up = (value: string | undefined) => (value || "").toUpperCase();

type Rule = { rx: RegExp; build: (m: RegExpExecArray) => string | null };

// Regras para texto estruturado (nota fiscal, relatório, planilha): exigem a
// barra, o "R" ou o "-" no lugar certo.
const STRICT_RULES: Rule[] = [
  // 31x10.50R15 · 33X12.50 R18 LT
  {
    rx: new RegExp(`${START}(\\d{2})\\s*[xX]\\s*(\\d{1,2}(?:[.,]\\d{1,2})?)\\s*(?:Z?R|-)\\s*(\\d{2})(?![0-9])${SUFFIX}`, "i"),
    build: m => (rimOk(m[4]) ? `${m[2]}X${dot(m[3])}R${m[4]}${up(m[5])}` : null)
  },
  // 205/55R16 · 205/55 R 16 · 205/55ZR17 · 195/75R16C · 295/80R22.5 · 275/80 R22,5 · 205/55-16
  {
    rx: new RegExp(`${START}(\\d{3})\\s*\\/\\s*(\\d{2})\\s*(?:Z?R|-)\\s*${RIM}${SUFFIX}`, "i"),
    build: m => (rimOk(m[4]) ? `${m[2]}/${m[3]}R${dot(m[4])}${up(m[5])}` : null)
  },
  // 185R14C · 185 R14 C · 175R13 (sem perfil)
  {
    rx: new RegExp(`${START_NO_SLASH}(\\d{3})\\s*Z?R\\s*${RIM}(?:\\s?(C|LT)(?![A-Z]))?`, "i"),
    build: m => (rimOk(m[3]) ? `${m[2]}R${dot(m[3])}${up(m[4])}` : null)
  },
  // 12.5/80-18 · 12.5/80 R18 · 10.0/75-15.3 (agrícola com perfil)
  {
    rx: new RegExp(`${START}(\\d{1,2}[.,]\\d)\\s*\\/\\s*(\\d{2})\\s*(-|R)\\s*(\\d{2}(?:[.,]\\d)?)(?![0-9])`, "i"),
    build: m => `${dot(m[2])}/${m[3]}${up(m[4])}${dot(m[5])}`
  },
  // 14-17.5 · 12-16.5 · 10-16.5 (industrial/agrícola de largura inteira; o aro
  // com meio é o que separa de "4-17" e outros números soltos)
  {
    rx: new RegExp(`${START_NO_SLASH}(\\d{1,2})\\s*-\\s*(\\d{2}[.,]5)(?![0-9])`, "i"),
    build: m => (num(m[2]) >= 6 && num(m[2]) <= 20 && rimOk(m[3]) ? `${m[2]}-${dot(m[3])}` : null)
  },
  // 11R22.5 · 12R22.5 · 11.00R22 · 11.00 R 22 · 7.50R16 (polegada radial de
  // caminhão: largura de 6 a 16 polegadas — "55R16" não é medida)
  {
    rx: new RegExp(`${START_NO_SLASH}(\\d{1,2}(?:[.,]\\d{2})?)\\s*R\\s*${RIM}`, "i"),
    build: m => (num(m[2]) >= 6 && num(m[2]) <= 16 && rimOk(m[3]) ? `${dot(m[2])}R${dot(m[3])}` : null)
  },
  // 7.50-16 · 9.00-20 · 17.5-25 · 17.5/25 · 12.4-24 · 19.5L-24 · 7.50x16 ·
  // 18.4-34 · 5.00-8 (convencional, agrícola e empilhadeira)
  {
    rx: new RegExp(`${START_NO_SLASH}(\\d{1,2}[.,]\\d{1,2})(L?)\\s*[-\\/xX]\\s*(\\d{1,2}(?:[.,]5)?)(?![0-9])`, "i"),
    build: m => (num(m[2]) >= 2 && num(m[2]) <= 40 && rimOk(m[4]) ? `${dot(m[2])}${up(m[3])}-${dot(m[4])}` : null)
  },
  // 1000-20 · 900/20 · 750-16 · 1100x22 · 650-10 · 600/9 · 2100-25 (convencional
  // sem o ponto: 10.00-20). Só códigos de 400 para cima e múltiplos de 25 (600,
  // 650, 750, 825, 900, 1000...) — abaixo disso é largura de pneu de carro. Acima
  // de 1400 (14.00-24) só os de mineração, que têm aro 24 ou mais: assim um ano
  // e mês ("NF 2025-11") não vira medida.
  {
    rx: new RegExp(`${START_NO_SLASH}(\\d{3,4})\\s*[-\\/xX]\\s*(\\d{1,2})(?![0-9])`, "i"),
    build: m => {
      const code = parseInt(m[2], 10);
      const rim = parseInt(m[3], 10);
      if (code < 400 || code % 25 !== 0 || rim < 8 || rim > 35) return null;
      if (code > 1400 && rim < 24) return null;
      return `${m[2]}-${m[3]}`;
    }
  }
];

// Texto livre (colado de mensagem, anotação): aceita também "205 55 16",
// "205-55-16" e "31 10.5 15", como o leitor de texto livre sempre aceitou.
const LOOSE_RULES: Rule[] = [
  {
    rx: new RegExp(`${START}(\\d{3})[\\/\\-\\s](\\d{2})[\\/\\-\\s]?(?:Z?R)?\\s*${RIM}${SUFFIX}`, "i"),
    build: m => (rimOk(m[4]) ? `${m[2]}/${m[3]}R${dot(m[4])}${up(m[5])}` : null)
  },
  {
    rx: new RegExp(`${START}(\\d{2})[\\s\\-xX](\\d{1,2}(?:[.,]5)?)[\\/\\-\\s]?R?(\\d{2})(?![0-9])${SUFFIX}`, "i"),
    build: m => (rimOk(m[4]) ? `${m[2]}X${dot(m[3])}R${m[4]}${up(m[5])}` : null)
  }
];

function runRules(text: string, rules: Rule[]): FoundTireSize | null {
  for (const rule of rules) {
    const rx = new RegExp(rule.rx.source, `${rule.rx.flags}g`);
    let m: RegExpExecArray | null;
    while ((m = rx.exec(text))) {
      const size = rule.build(m);
      if (size) {
        const prefix = m[1] || "";
        return { size, index: m.index + prefix.length, length: m[0].length - prefix.length };
      }
      // O formato casou, mas não é medida (aro ou largura fora da faixa):
      // procura de novo a partir do caractere seguinte.
      rx.lastIndex = m.index + (m[1] || "").length + 1;
    }
  }
  return null;
}

// Acha a primeira medida de pneu no texto. `loose` liga os formatos com espaço
// ("205 55 16"): só para texto livre, onde o leitor antigo já os aceitava.
export function extractTireSize(text: string, options: { loose?: boolean } = {}): FoundTireSize | null {
  const value = String(text || "");
  if (!value.trim()) return null;
  return runRules(value, STRICT_RULES) || (options.loose ? runRules(value, LOOSE_RULES) : null);
}
