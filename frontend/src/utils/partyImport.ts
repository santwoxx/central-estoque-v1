import { doc, serverTimestamp, writeBatch, collection } from "firebase/firestore";
import { db } from "../firebase";
import type { ErpCustomerRow, Party } from "../types";
import { formatDocument, formatPhone, onlyDigits, partyCollection, partyNameKey } from "./parties";

// ─────────────────────────────────────────────────────────────────
// Importação em massa de clientes do ERP (relatório do Time Sistemas)
//
// O PDF vira JSON em tools/clientes-time-sistemas.py; aqui ele entra no
// sistema pela aba Cadastros e Ajustes → Fornecedores e Clientes. Três
// cuidados, os mesmos do resto do cadastro:
//
//   1. NÃO DUPLICA: quem já está na loja de destino (mesmo CPF/CNPJ; sem
//      documento, mesmo nome) é pulado. Rodar de novo depois de uma falha
//      parcial só grava o que faltou.
//   2. GRAVA EM LOTE: um documento por cliente, lotes de 300 (o limite do
//      Firestore é 500 operações por lote). O progresso volta para a tela.
//   3. MESMO FORMATO DO FORMULÁRIO: documento e telefone formatados, nome
//      limitado a 200 caracteres (o limite das regras), registro de quem
//      importou e quando. As regras do Firestore (customers) aceitam o
//      administrador em qualquer loja.
// ─────────────────────────────────────────────────────────────────

// Chave que identifica a pessoa: CPF/CNPJ quando existe, senão o nome
// normalizado (sem acento/caixa) — a mesma ideia de findDuplicateParty.
export function partyImportKey(row: { document?: string; name: string }): string {
  const digits = onlyDigits(row.document);
  return digits ? `DOC:${digits}` : `NOME:${partyNameKey(row.name)}`;
}

export interface PartyImportPlan {
  total: number;                 // clientes no arquivo
  toCreate: ErpCustomerRow[];     // o que ainda não existe na loja
  skipped: { row: ErpCustomerRow; existingName: string; existingActive: boolean }[];
  invalid: { row: ErpCustomerRow; reason: string }[];
  companyId: string;
  companyName: string;
}

export function planPartyImport(
  rows: ErpCustomerRow[],
  existing: Party[],
  companyId: string,
  companyName: string
): PartyImportPlan {
  const byDoc = new Map<string, Party>();
  const byName = new Map<string, Party>();
  for (const p of existing) {
    if (p.companyId !== companyId) continue;
    const digits = onlyDigits(p.document);
    if (digits && !byDoc.has(digits)) byDoc.set(digits, p);
    const nameKey = partyNameKey(p.name);
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, p);
  }

  const toCreate: ErpCustomerRow[] = [];
  const skipped: PartyImportPlan["skipped"] = [];
  const invalid: PartyImportPlan["invalid"] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const name = (row.name || "").trim();
    if (!name) {
      invalid.push({ row, reason: "Sem nome." });
      continue;
    }
    const key = partyImportKey(row);
    // O arquivo já vem sem repetidos, mas um JSON editado à mão pode ter.
    if (seen.has(key)) continue;
    seen.add(key);

    const digits = onlyDigits(row.document);
    const existingParty = digits ? byDoc.get(digits) : byName.get(partyNameKey(name));
    if (existingParty) {
      skipped.push({
        row,
        existingName: existingParty.name,
        existingActive: existingParty.active !== false
      });
      continue;
    }
    toCreate.push(row);
  }

  return { total: rows.length, toCreate, skipped, invalid, companyId, companyName };
}

export interface PartyImportProgress {
  written: number;
  total: number;
}

// Grava os clientes novos em lotes. Lança o erro do Firestore na primeira
// falha (os lotes anteriores ficam); rodar de novo termina o serviço porque
// o que já entrou é pulado pelo plano.
export async function importParties(
  plan: PartyImportPlan,
  user: { uid: string; displayName?: string; email?: string },
  onProgress?: (progress: PartyImportProgress) => void
): Promise<PartyImportProgress> {
  const total = plan.toCreate.length;
  const who = user.displayName || user.email || "";
  let written = 0;
  // Um cliente = um documento; 300 fica bem abaixo do limite de 500 do lote.
  const CHUNK = 300;

  for (let i = 0; i < total; i += CHUNK) {
    const batch = writeBatch(db);
    for (const row of plan.toCreate.slice(i, i + CHUNK)) {
      batch.set(doc(collection(db, partyCollection("CLIENTE"))), {
        kind: "CLIENTE",
        name: row.name.trim().slice(0, 200),
        document: formatDocument(row.document),
        contactName: "",
        phone: formatPhone(row.phone),
        email: (row.email || "").trim(),
        address: (row.address || "").trim(),
        city: (row.city || "").trim(),
        state: (row.state || "").trim().toUpperCase(),
        notes: (row.notes || "").trim(),
        companyId: plan.companyId,
        companyName: plan.companyName,
        active: true,
        createdByUid: user.uid,
        createdByName: who,
        createdAt: serverTimestamp(),
        updatedByUid: user.uid,
        updatedByName: who,
        updatedAt: serverTimestamp()
      });
    }
    await batch.commit();
    written += Math.min(CHUNK, total - i);
    onProgress?.({ written, total });
  }

  return { written, total };
}
