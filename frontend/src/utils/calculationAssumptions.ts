import { CalculationAssumptions, PaymentMethod, PaymentSplit } from "../types";

// ─────────────────────────────────────────────────────────────────
// Premissas de cálculo dos relatórios profissionais
//
// Valem para QUALQUER mês. Alterar um valor recalcula o relatório.
// Valores padrão (em %) vivem AQUI, versionados no código: num redeploy
// fresco (ex.: republicar no GitHub/Vercel) o sistema volta a estes
// números; no navegador, quem editou pode voltar com "Restaurar padrão".
//
// Venda com mais de uma forma de pagamento: a taxa da venda é a MÉDIA das
// taxas das formas PONDERADA pelo valor pago em cada uma (e a taxa incide
// sobre o valor pago em cada forma, não sobre o total da venda).
// ─────────────────────────────────────────────────────────────────

export const DEFAULT_CALCULATION_ASSUMPTIONS: CalculationAssumptions = {
  impostoSobreVenda: 3.5,
  boleto1x: 1.2,
  boleto2x: 2.4,
  boleto3x: 3.6,
  boleto4x: 4.6,
  boleto5x: 5.6,
  boleto6x: 6.6,
  boleto7x: 7.6,
  boleto8x: 8.6,
  duplicataPromissoria: 1.2,
  cartaoCredito: 5,
  cartaoDebito: 0.89,
  pixDinheiro: 0
};

// Cada usuário tem as PRÓPRIAS premissas neste navegador (nada sensível;
// é só como ele quer ver o relatório recalculado). Restaurar padrão apaga.
export const ASSUMPTIONS_STORAGE_PREFIX = "central-estoque.premissas-calculo.v1";

export function assumptionsStorageKey(userUid?: string): string {
  return `${ASSUMPTIONS_STORAGE_PREFIX}.${userUid || "anon"}`;
}

// Rótulos exibidos na tela de premissas (ordem da lista pedida).
export const ASSUMPTION_LABELS: { key: keyof CalculationAssumptions; label: string }[] = [
  { key: "impostoSobreVenda", label: "Imposto s/ venda (%)" },
  { key: "boleto1x", label: "Boleto 1x (%)" },
  { key: "boleto2x", label: "Boleto 2x (%)" },
  { key: "boleto3x", label: "Boleto 3x (%)" },
  { key: "boleto4x", label: "Boleto 4x (%)" },
  { key: "boleto5x", label: "Boleto 5x (%)" },
  { key: "boleto6x", label: "Boleto 6x (%)" },
  { key: "boleto7x", label: "Boleto 7x (%)" },
  { key: "boleto8x", label: "Boleto 8x (%)" },
  { key: "duplicataPromissoria", label: "Duplicata / Promissória (%)" },
  { key: "cartaoCredito", label: "Cartão de crédito (%)" },
  { key: "cartaoDebito", label: "Cartão de débito (%)" },
  { key: "pixDinheiro", label: "Pix / Dinheiro (%)" }
];

// ── Filial alvo ──
// As Premissas de cálculo e o relatório de Vendas/Faturamento mensal com
// este cálculo aplicam-se APENAS à filial Itabuna Pneus. As outras empresas
// não usam este cálculo. Casa por nome (sem depender de id fixo no código).
export const ITABUNA_PNEUS_COMPANY_RE = /itabuna\s*pneus/i;
export const ITABUNA_PNEUS_LABEL = "Itabuna Pneus";
export function isItabunaPneusName(name?: string | null): boolean {
  return !!name && ITABUNA_PNEUS_COMPANY_RE.test(name);
}

// ── Formas de pagamento ──

export const PAYMENT_METHODS: { method: PaymentMethod; label: string; assumptionKey: keyof CalculationAssumptions }[] = [
  { method: "PIX_DINHEIRO", label: "Pix / Dinheiro", assumptionKey: "pixDinheiro" },
  { method: "CARTAO_CREDITO", label: "Cartão de crédito", assumptionKey: "cartaoCredito" },
  { method: "CARTAO_DEBITO", label: "Cartão de débito", assumptionKey: "cartaoDebito" },
  { method: "BOLETO_1X", label: "Boleto 1x", assumptionKey: "boleto1x" },
  { method: "BOLETO_2X", label: "Boleto 2x", assumptionKey: "boleto2x" },
  { method: "BOLETO_3X", label: "Boleto 3x", assumptionKey: "boleto3x" },
  { method: "BOLETO_4X", label: "Boleto 4x", assumptionKey: "boleto4x" },
  { method: "BOLETO_5X", label: "Boleto 5x", assumptionKey: "boleto5x" },
  { method: "BOLETO_6X", label: "Boleto 6x", assumptionKey: "boleto6x" },
  { method: "BOLETO_7X", label: "Boleto 7x", assumptionKey: "boleto7x" },
  { method: "BOLETO_8X", label: "Boleto 8x", assumptionKey: "boleto8x" },
  { method: "DUPLICATA_PROMISSORIA", label: "Duplicata / Promissória", assumptionKey: "duplicataPromissoria" }
];

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> =
  PAYMENT_METHODS.reduce((acc, p) => { acc[p.method] = p.label; return acc; }, {} as Record<PaymentMethod, string>);

export function isPaymentMethod(value: unknown): value is PaymentMethod {
  return typeof value === "string" && PAYMENT_METHODS.some(p => p.method === value);
}

export function sanitizePayments(value: unknown): PaymentSplit[] {
  if (!Array.isArray(value)) return [];
  const out: PaymentSplit[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const method = (raw as any).method;
    const amount = Number((raw as any).amount);
    if (!isPaymentMethod(method) || !Number.isFinite(amount) || amount < 0) continue;
    out.push({ method, amount });
  }
  return out;
}

// Taxa (%) de UMA forma de pagamento segundo as premissas.
export function feeRateOf(method: PaymentMethod, assumptions: CalculationAssumptions): number {
  const p = PAYMENT_METHODS.find(x => x.method === method);
  if (!p) return 0;
  const v = Number(assumptions[p.assumptionKey]);
  return Number.isFinite(v) ? v : 0;
}

// ── Cálculo de UMA venda ──

export interface SaleCalc {
  saleAmount: number;
  taxAmount: number;                 // imposto s/ venda sobre o total
  hasPaymentInfo: boolean;           // formas de pagamento registradas?
  paymentsTotal: number;             // soma das formas registradas
  paymentsCoverSale: boolean;        // soma das formas fecha o total (±1 centavo)
  weightedFeeRate: number | null;    // média ponderada das taxas (%); null sem info
  feeAmount: number | null;          // valor da taxa; null sem info de pagamento
  netAmount: number | null;          // líquido = venda − imposto − taxa; null sem info
}

export function calcSale(
  saleAmount: number,
  paymentsRaw: PaymentSplit[] | undefined,
  assumptions: CalculationAssumptions
): SaleCalc {
  const amount = Number(saleAmount) || 0;
  const taxRate = Number(assumptions.impostoSobreVenda) || 0;
  const taxAmount = amount * taxRate / 100;
  const payments = sanitizePayments(paymentsRaw).filter(p => p.amount > 0);
  const hasPaymentInfo = payments.length > 0;
  const paymentsTotal = payments.reduce((acc, p) => acc + p.amount, 0);

  if (!hasPaymentInfo || paymentsTotal <= 0) {
    return {
      saleAmount: amount, taxAmount, hasPaymentInfo: false, paymentsTotal: 0,
      paymentsCoverSale: false, weightedFeeRate: null, feeAmount: null, netAmount: null
    };
  }

  // Taxa incide sobre o valor pago em CADA forma; a "média das taxas
  // ponderada pelo valor de cada forma" sai dividindo o total de taxa pela
  // soma paga. (weightedFeeRate é informativo; feeAmount é o que abate.)
  let feeAmount = 0;
  for (const p of payments) feeAmount += p.amount * feeRateOf(p.method, assumptions) / 100;
  const weightedFeeRate = paymentsTotal > 0 ? (feeAmount / paymentsTotal) * 100 : null;
  const paymentsCoverSale = Math.abs(paymentsTotal - amount) < 0.01;
  // A taxa abate o total da venda. Sem forma informada NÃO chutamos Pix.
  return {
    saleAmount: amount,
    taxAmount,
    hasPaymentInfo: true,
    paymentsTotal,
    paymentsCoverSale,
    weightedFeeRate,
    feeAmount,
    netAmount: amount - taxAmount - feeAmount
  };
}

// ── Premissas: leitura/gravação + restaurar padrão ──

export function sanitizeAssumptions(value: unknown): CalculationAssumptions {
  const base = { ...DEFAULT_CALCULATION_ASSUMPTIONS };
  if (!value || typeof value !== "object") return base;
  for (const { key } of ASSUMPTION_LABELS) {
    const n = Number((value as any)[key]);
    if (Number.isFinite(n) && n >= 0) base[key] = n;
  }
  return base;
}

export function loadAssumptions(userUid?: string): CalculationAssumptions {
  try {
    const raw = window.localStorage.getItem(assumptionsStorageKey(userUid));
    if (!raw) return { ...DEFAULT_CALCULATION_ASSUMPTIONS };
    return sanitizeAssumptions(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CALCULATION_ASSUMPTIONS };
  }
}

export function saveAssumptions(userUid: string | undefined, assumptions: CalculationAssumptions): void {
  try {
    window.localStorage.setItem(assumptionsStorageKey(userUid), JSON.stringify(sanitizeAssumptions(assumptions)));
  } catch { /* sem espaço/privado: vale só nesta sessão */ }
}

export function restoreDefaultAssumptions(userUid?: string): CalculationAssumptions {
  try { window.localStorage.removeItem(assumptionsStorageKey(userUid)); } catch { /* ok */ }
  return { ...DEFAULT_CALCULATION_ASSUMPTIONS };
}
