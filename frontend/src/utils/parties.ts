import {
  addDoc,
  collection,
  doc,
  serverTimestamp,
  updateDoc
} from "firebase/firestore";
import { db } from "../firebase";
import type { Party, PartyInput, PartyKind } from "../types";

// ─────────────────────────────────────────────────────────────────
// Fornecedores e clientes cadastrados (Cadastros e Ajustes)
//
// ONDE MORAM
// `suppliers/{id}` e `customers/{id}` no Firestore — NADA fica só no
// navegador. O cache local (firebase.ts, persistentLocalCache) segura a
// leitura e a fila de gravação sem conexão, e o documento volta do servidor
// em qualquer aparelho. As regras do Firestore (`match /suppliers` e
// `match /customers` em firestore.rules) repetem a divisão da tela: o
// administrador em qualquer loja, o dono só na própria loja, vendedor e
// consulta pública não leem.
//
// "SEM PERDER NADA FUTURAMENTE" tem quatro camadas aqui:
//   1. Gravação confirmada: a tela só fecha o formulário e avisa "salvo"
//      DEPOIS que a escrita resolveu. Erro de permissão vira mensagem
//      pedindo para publicar as regras — nunca um "salvo" falso.
//   2. Inativar em vez de excluir: cadastro desligado some da lista e dos
//      autocompletes, mas o documento fica guardando quem era o fornecedor
//      daquela compra / o cliente daquela venda. A tela não tem excluir.
//   3. Backup completo: `suppliers` e `customers` entram no arquivo de
//      utils/fullBackup.ts (manual e automático semanal).
//   4. Restauração aditiva: o Restaurar do administrador GRAVA os cadastros
//      que vierem no arquivo, mas nunca apaga os que já estão no banco —
//      restaurar um backup antigo não destrói cadastro mais novo.
// ─────────────────────────────────────────────────────────────────

export const PARTY_COLLECTIONS: Record<PartyKind, string> = {
  FORNECEDOR: "suppliers",
  CLIENTE: "customers"
};

export const partyCollection = (kind: PartyKind) => PARTY_COLLECTIONS[kind];

export const partyKindLabel = (kind: PartyKind) => (kind === "FORNECEDOR" ? "Fornecedor" : "Cliente");

// ── Formatação e conferência ────────────────────────────────────

export const onlyDigits = (value: string | null | undefined) =>
  (value || "").replace(/\D/g, "");

// 11 dígitos = CPF (000.000.000-00); 14 = CNPJ (00.000.000/0000-00).
// Outro tamanho volta só com os dígitos — a conferência de validade é
// separada (validatePartyInput), porque documento parcial pode ser
// intencional numa anotação antiga.
export function formatDocument(value: string | null | undefined): string {
  const d = onlyDigits(value);
  if (d.length === 11) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  return d;
}

// (00) 00000-0000 / (00) 0000-0000. Com DDI 55 na frente (12/13 dígitos),
// formata só a parte nacional — o código do país não se perde na tela.
export function formatPhone(value: string | null | undefined): string {
  let d = onlyDigits(value);
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) d = d.slice(2);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return (value || "").trim();
}

// Chave para comparar nomes: minúsculas, sem acento, espaços colapsados.
// "Açúcar & Cia" e "ACUCAR  & CIA" são o mesmo fornecedor.
export function partyNameKey(name: string | null | undefined): string {
  return (name || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Motivo para NÃO gravar, ou null quando está tudo certo. Texto aqui é o
// que a tela mostra — ele tem que dizer o que conferir, não só "inválido".
export function validatePartyInput(input: PartyInput): string | null {
  const name = input.name.trim();
  if (!name) return "Informe o nome (ou a razão social) do contato.";
  if (name.length > 200) return "O nome passou de 200 caracteres. Abrevie o que não é o nome dele.";

  const docDigits = onlyDigits(input.document);
  if (docDigits) {
    if (docDigits.length !== 11 && docDigits.length !== 14) {
      return "CPF/CNPJ: use os 11 dígitos do CPF ou os 14 do CNPJ (ou deixe em branco).";
    }
    if (/^(\d)\1+$/.test(docDigits)) {
      return "CPF/CNPJ com todos os dígitos iguais não é um documento de verdade — confira os números.";
    }
  }

  const phoneDigits = onlyDigits(input.phone);
  if (phoneDigits) {
    const national = (phoneDigits.length === 12 || phoneDigits.length === 13) && phoneDigits.startsWith("55")
      ? phoneDigits.slice(2)
      : phoneDigits;
    if (national.length !== 10 && national.length !== 11) {
      return "Telefone/WhatsApp: use DDD + número (10 ou 11 dígitos), ou deixe em branco.";
    }
  }

  const email = input.email.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return "E-mail: confira o endereço digitado (falta o @ ou o domínio).";
  }

  if (!input.companyId) return "Escolha a loja deste cadastro — fornecedor/cliente é sempre de uma loja.";
  return null;
}

// Cadastro já existente que este input repetiria: mesmo CPF/CNPJ na mesma
// loja, ou mesmo nome (sem acento/caixa) na mesma loja quando não há
// documento. Devolve o cadastro para a tela oferecer "editar o que já
// existe" em vez de gravar um segundo. Outro cadastro da mesma pessoa em
// OUTRA loja não é duplicidade — cada loja tem a sua relação com ele.
export function findDuplicateParty(
  parties: Party[],
  input: PartyInput,
  excludeId?: string
): Party | null {
  const docDigits = onlyDigits(input.document);
  const nameKey = partyNameKey(input.name);
  return (
    parties.find(p => {
      if (p.id === excludeId || p.companyId !== input.companyId) return false;
      if (docDigits) return onlyDigits(p.document) === docDigits;
      return partyNameKey(p.name) === nameKey;
    }) || null
  );
}

// ── Gravação ────────────────────────────────────────────────────

// Normaliza o que vai para o banco: documento e telefone já formatados,
// textos aparados. Guardar formatado é o que as outras telas esperam ao
// ler (histórico mostra o partyName como foi digitado na operação).
export function normalizePartyInput(input: PartyInput): PartyInput {
  return {
    ...input,
    name: input.name.trim(),
    document: formatDocument(input.document),
    contactName: input.contactName.trim(),
    phone: formatPhone(input.phone),
    email: input.email.trim(),
    address: input.address.trim(),
    city: input.city.trim(),
    state: input.state.trim().toUpperCase(),
    notes: input.notes.trim()
  };
}

type PartyUser = { uid?: string; displayName?: string; email?: string };

// Cria (sem id) ou atualiza (com id) o documento. Na edição só os campos
// do formulário + quem/quando mudaram — nada de regravá-lo inteiro e
// apagar um campo que outra tela tenha acrescentado.
export async function saveParty(
  input: PartyInput,
  user: PartyUser,
  editingId?: string
): Promise<string> {
  const data = normalizePartyInput(input);
  const stamp = {
    updatedByUid: user.uid || "",
    updatedByName: user.displayName || user.email || "",
    updatedAt: serverTimestamp()
  };
  if (editingId) {
    await updateDoc(doc(db, partyCollection(data.kind), editingId), { ...data, ...stamp });
    return editingId;
  }
  const ref = await addDoc(collection(db, partyCollection(data.kind)), {
    ...data,
    createdByUid: stamp.updatedByUid,
    createdByName: stamp.updatedByName,
    createdAt: serverTimestamp(),
    ...stamp
  });
  return ref.id;
}

// Liga/desliga sem apagar: é o caminho normal para "não trabalho mais com
// ele" — o cadastro sai da frente, mas o documento fica.
export async function setPartyActive(party: Party, active: boolean, user: PartyUser): Promise<void> {
  await updateDoc(doc(db, partyCollection(party.kind), party.id), {
    active,
    updatedByUid: user.uid || "",
    updatedByName: user.displayName || user.email || "",
    updatedAt: serverTimestamp()
  });
}

// A causa real chega à tela: permissão, conexão e cota pedem ações
// diferentes (mesma ideia de photoErrorMessage em utils/productPhotos.ts).
export function partyErrorMessage(err: unknown, saving: boolean): string {
  const code = (err as any)?.code;
  const message = (err as any)?.message || "";
  if (!code) return message || (saving ? "Não foi possível salvar o cadastro." : "Não foi possível carregar os cadastros.");
  if (code === "permission-denied") {
    return saving
      ? "O banco não liberou a gravação. Só o dono da loja ou o administrador cadastra fornecedores/clientes. " +
        "Se esta tela acabou de entrar no sistema, falta o administrador publicar as regras novas do banco " +
        "(firestore.rules, blocos suppliers e customers) — nada foi salvo."
      : "O banco não liberou a leitura dos cadastros. Se esta tela acabou de entrar no sistema, " +
        "falta o administrador publicar as regras novas do banco (firestore.rules, blocos suppliers e customers).";
  }
  if (code === "unavailable" || code === "deadline-exceeded") {
    return saving
      ? "Sem conexão com o banco: o cadastro não foi salvo. Verifique a internet e tente de novo."
      : "Sem conexão com o banco para carregar os cadastros. Verifique a internet e tente de novo.";
  }
  if (code === "resource-exhausted") {
    return "O banco atingiu o limite de uso do plano por hoje. Tente de novo mais tarde.";
  }
  return `${saving ? "Erro ao salvar o cadastro" : "Erro ao carregar os cadastros"} (${code}).`;
}
