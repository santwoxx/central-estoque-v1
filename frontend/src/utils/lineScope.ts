import { detectProductLine, productLineOf, type LineFilter, type ProductLine } from "./productLine";

// ─────────────────────────────────────────────────────────────────
// Linha de atuação de cada usuário
//
// Cada acesso (Operadores e Senhas) pode atuar em todas as linhas — o padrão,
// como sempre foi — ou numa só:
//   • CARGA   — pneu de caminhão, ônibus e van (tipo C) e TUDO o que é deles:
//               câmara de ar, protetor e roda de caminhão. É a loja de carga
//               (Itabuna Pneus): ela não enxerga pneu de passeio em tela nenhuma.
//   • PASSEIO — o resto: passeio, agrícola/máquina e os demais acessórios. Quem
//               é de passeio não vê a linha de carga.
//
// É uma separação de TELA: o que cada pessoa vê e opera (estoque, cadastros,
// entradas e saídas, transferências, reservas, baixas, relatórios, painel e
// avisos). A trava de verdade continua sendo a LOJA, que o banco confere: um
// dono só grava no estoque da própria loja. As ações (vender, transferir,
// sincronizar) continuam enxergando o estoque inteiro por baixo, para nenhuma
// conta sair errada.
// ─────────────────────────────────────────────────────────────────

export type LineScope = "" | "CARGA" | "PASSEIO";

export const LINE_SCOPES: ReadonlyArray<{ value: LineScope; label: string; short: string; hint: string }> = [
  { value: "", label: "Todas as linhas", short: "", hint: "Vê passeio, carga, agrícola e acessórios (padrão)" },
  {
    value: "CARGA",
    label: "Só Carga",
    short: "Só carga",
    hint: "Caminhão, ônibus e van (pneu C), e câmara, protetor e roda de caminhão"
  },
  {
    value: "PASSEIO",
    label: "Só Passeio e demais",
    short: "Sem carga",
    hint: "Tudo, menos a linha de carga (passeio, agrícola e os outros acessórios)"
  }
];

export function normalizeLineScope(value: unknown): LineScope {
  return value === "CARGA" || value === "PASSEIO" ? value : "";
}

export function lineScopeShort(scope: LineScope): string {
  return LINE_SCOPES.find(s => s.value === scope)?.short || "";
}

type ScopeSource = {
  line?: string;
  size?: string;
  brand?: string;
  model?: string;
  description?: string;
};

const norm = (s?: string) =>
  (s || "").toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/,/g, ".").replace(/\s+/g, " ").trim();

// Palavras que entregam acessório de caminhão quando a medida não diz.
const TRUCK_ACCESSORY_WORDS = /\b(CAMINHAO|ONIBUS|CARRETA|TRUCK|F-?4000|F-?350|RAIADA|10 ?F|8 ?F|10 FUROS|8 FUROS)\b/;

// Câmara, protetor e roda de caminhão. A medida decide pela MESMA regra do pneu
// (utils/productLine.ts): a câmara 1000-20 é carga porque o pneu 1000-20 é
// carga; a 17.5-25 é de pá carregadeira, como o pneu.
export function isTruckAccessory(item: ScopeSource): boolean {
  const size = norm(item.size);
  if (size && detectProductLine({ size }) === "CARGA") return true;

  // Protetor e roda cadastrados pelo aro: 16, 20 e 22 (pneu com câmara de
  // caminhão) e 17.5, 19.5, 22.5 e 24.5 (roda de caminhão).
  const aro = size.match(/^ARO\s*(\d{2}(?:\.5)?)\b/);
  if (aro && ["16", "20", "22", "17.5", "19.5", "22.5", "24.5"].includes(aro[1])) return true;

  // Roda de caminhão pela furação do aro: "275/22.5", "215/17.5".
  if (/^\d{3}\s*\/\s*(?:17|19|22|24)\.5\b/.test(size)) return true;

  return TRUCK_ACCESSORY_WORDS.test(norm(`${item.model || ""} ${item.description || ""}`));
}

// Está na linha de carga? Pneu de carga ou acessório de caminhão.
export function inCargaScope(item: ScopeSource): boolean {
  const line: ProductLine = productLineOf(item);
  if (line === "CARGA") return true;
  return line === "ACESSORIO" && isTruckAccessory(item);
}

export function inLineScope(item: ScopeSource | null | undefined, scope: LineScope): boolean {
  if (!scope) return true;
  if (!item) return false;
  return scope === "CARGA" ? inCargaScope(item) : !inCargaScope(item);
}

// Abas de linha que fazem sentido para quem atua numa linha só.
export function lineFilterAllowed(filter: LineFilter, scope: LineScope): boolean {
  if (!scope || filter === "ALL") return true;
  if (scope === "CARGA") return filter === "CARGA" || filter === "ACESSORIO";
  return filter !== "CARGA";
}

// A linha da sessão aberta, para as abas guardadas no aparelho (um computador
// da loja pode ter ficado na aba Passeio com outra pessoa). O App atualiza a
// cada abertura de sessão.
let activeScope: LineScope = "";
export function setActiveLineScope(scope: LineScope) {
  activeScope = scope;
}
export function getActiveLineScope(): LineScope {
  return activeScope;
}
