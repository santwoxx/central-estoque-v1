import type { MovementLog, WarrantyCaseStatus } from "../types";

// ─────────────────────────────────────────────────────────────────
// Avaria e garantia: os campos estruturados do lançamento
//
// Antes, um pneu avariado ou trocado em garantia era só um motivo em texto
// ("Perda / Avaria", "Garantia / Troca") — sem dizer QUE avaria, para onde
// o pneu foi, nem o número do processo aberto no fornecedor. Meses depois
// ninguém conseguia responder "quantos cortamos por bolha?" nem "o
// processo 4821 já voltou?". Estes campos moram na própria operação
// (movements — a prova, imutável) e o ACOMPANHAMENTO do processo mora em
// `warranty_cases/{loja__protocolo}` (mutável: o status anda depois do
// lançamento). Ver types.ts (MovementLog/StockFlowPayload) e
// components/OccurrencesManager.tsx (a tela Avarias e Garantias).
// ─────────────────────────────────────────────────────────────────

export const DAMAGE_REASON = "Perda / Avaria";
export const WARRANTY_OUT_REASON = "Garantia / Troca";
export const WARRANTY_RETURN_REASON = "Retorno de garantia";

export const isDamageReason = (reason: string | null | undefined) => reason === DAMAGE_REASON;
export const isWarrantyOutReason = (reason: string | null | undefined) => reason === WARRANTY_OUT_REASON;
export const isWarrantyReturnReason = (reason: string | null | undefined) => reason === WARRANTY_RETURN_REASON;

// ── Avaria ──────────────────────────────────────────────────────
// O tipo diz o que aconteceu com o pneu; o destino diz para onde ele foi
// depois da baixa (um avariado pode virar recapagem, não sumir no lixo).
export const DAMAGE_TYPES = [
  "Corte / rasgo",
  "Bolha na lateral",
  "Furo / perfuração",
  "Impacto / amassado",
  "Quebra de talão",
  "Desgaste irregular",
  "Defeito de fábrica",
  "Outro"
] as const;

export const DAMAGE_DISPOSITIONS = [
  "Descartado",
  "Recupagem / recapagem",
  "Segunda linha (venda com defeito declarado)",
  "Devolvido ao fornecedor",
  "Outro"
] as const;

// ── Garantia ────────────────────────────────────────────────────
// O status anda com o processo depois do lançamento, por isso mora no
// documento mutável do caso (warranty_cases), não só no movimento.
export const WARRANTY_STATUSES: WarrantyCaseStatus[] = [
  "ABERTO",
  "ENVIADO",
  "APROVADO",
  "NEGADO",
  "CREDITADO",
  "ENCERRADO"
];

export const WARRANTY_STATUS_LABELS: Record<WarrantyCaseStatus, string> = {
  ABERTO: "Aberto",
  ENVIADO: "Enviado ao fornecedor",
  APROVADO: "Aprovado",
  NEGADO: "Negado",
  CREDITADO: "Creditado / trocado",
  ENCERRADO: "Encerrado"
};

// Como o retorno de garantia entrou no estoque (quando ele voltou).
export const WARRANTY_OUTCOMES = [
  "Crédito em conta",
  "Pneu trocado recebido",
  "Reembolso",
  "Negado — pneu devolvido",
  "Outro"
] as const;

// Chave estável do protocolo: caixa alta, só letras/números. "Proc. 4821-A"
// e "4821A" (digitado sem o resto) não são o mesmo processo de propósito —
// a chave só tira espaço e pontuação de digitação, não inventa código.
export function warrantyProtocolKey(protocol: string | null | undefined): string {
  return (protocol || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// Documento único por (loja, protocolo): a saída abre o caso e o retorno
// de garantia — meses depois — atualiza o MESMO documento, em vez de
// nascer um segundo processo para o mesmo número.
export function warrantyCaseId(companyId: string, protocol: string): string {
  return `${companyId || "semloja"}__${warrantyProtocolKey(protocol)}`;
}

const isWarrantyStatus = (v: unknown): v is WarrantyCaseStatus =>
  typeof v === "string" && (WARRANTY_STATUSES as string[]).includes(v);

// De que tipo é a ocorrência deste movimento? Pelos campos novos quando
// existem; pelos motivos antigos quando não existem (lançamento antes
// deste campo continuar aparecendo na tela Avarias e Garantias).
export function occurrenceKindOf(log: Pick<MovementLog,
  "operationReason" | "damageType" | "damageDisposition" | "damageResponsible" |
  "warrantyProtocol" | "warrantyStatus" | "warrantyOutcome">
): "AVARIA" | "GARANTIA" | null {
  if (log.damageType || log.damageDisposition || isDamageReason(log.operationReason)) return "AVARIA";
  if (
    log.warrantyProtocol || log.warrantyStatus || log.warrantyOutcome ||
    isWarrantyOutReason(log.operationReason) || isWarrantyReturnReason(log.operationReason)
  ) return "GARANTIA";
  return null;
}

export function warrantyStatusOf(value: unknown, fallback?: string | null): WarrantyCaseStatus {
  if (isWarrantyStatus(value)) return value;
  if (isWarrantyStatus(fallback)) return fallback;
  return "ABERTO";
}
