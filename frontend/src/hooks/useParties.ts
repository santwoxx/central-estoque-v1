import { useEffect, useMemo, useRef, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { db } from "../firebase";
import type { Party, PartyInput, PartyKind, UserRole } from "../types";
import {
  findDuplicateParty,
  partyCollection,
  partyErrorMessage,
  saveParty as savePartyToFirestore,
  setPartyActive
} from "../utils/parties";

// ─────────────────────────────────────────────────────────────────
// Assinatura em tempo real de fornecedores e clientes cadastrados.
//
// O escopo é o mesmo das regras do Firestore e NÃO depende do que a tela
// pediu:
//   • administrador — as duas coleções inteiras (ele escolhe a loja no
//     formulário e filtra na lista);
//   • dono da loja (alimentador/user com empresa) — só os cadastros da
//     loja dele, com o `where companyId ==` que a regra exige;
//   • os demais papéis — nada. Vendedor não lê cadastro de cliente/
//     fornecedor (a aba Cadastros e Ajustes nem aparece para ele) e a
//     consulta pública nunca encosta nestas coleções.
//
// Erro de leitura (regra ainda não publicada, sem conexão) vira `error`
// para a tela mostrar — lista vazia calada pareceria "não há
// fornecedores cadastrados" quando na verdade nada foi lido. Ver
// utils/parties.ts para o desenho completo.
// ─────────────────────────────────────────────────────────────────

export interface PartiesUser {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  companyId?: string;
  companyName?: string;
}

export interface UsePartiesResult {
  suppliers: Party[];
  customers: Party[];
  loading: boolean;
  // Mensagem pronta para a tela, ou "" quando leu sem erro.
  error: string;
  // Grava um cadastro novo ou editado. Lança Error com texto pronto para a
  // tela quando o banco recusa — quem chama só fecha o formulário depois
  // que esta promise resolve.
  save: (input: PartyInput, editingId?: string) => Promise<string>;
  setActive: (party: Party, active: boolean) => Promise<void>;
}

const byName = (a: Party, b: Party) => a.name.localeCompare(b.name, "pt-BR");

export function partiesOfKind(parties: Party[], kind: PartyKind): Party[] {
  return parties.filter(p => p.kind === kind || (!p.kind && kind === "FORNECEDOR"));
}

export function useParties(user: PartiesUser | null | undefined): UsePartiesResult {
  const [suppliers, setSuppliers] = useState<Party[]>([]);
  const [customers, setCustomers] = useState<Party[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const isAdmin = user?.role === "admin";
  // Dono antigo ("user") é tratado como alimentador em todo o sistema —
  // ver isAlimentador nas regras e canEditProductPhotos.
  const ownerCompanyId =
    user && (user.role === "alimentador" || user.role === "user") ? user.companyId || "" : "";
  const uid = user?.uid || "";

  // Referências sempre atuais para a conferência de duplicidade na
  // gravação enxergar o que a assinatura acabou de trazer.
  const suppliersRef = useRef<Party[]>([]);
  const customersRef = useRef<Party[]>([]);
  suppliersRef.current = suppliers;
  customersRef.current = customers;

  useEffect(() => {
    if (!user || !uid || (!isAdmin && !ownerCompanyId)) {
      setSuppliers([]);
      setCustomers([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");
    let open = 0;
    const unsubscribes: Array<() => void> = [];

    const watch = (kind: PartyKind, apply: (rows: Party[]) => void) => {
      const base = collection(db, partyCollection(kind));
      const ref = isAdmin || !ownerCompanyId
        ? base
        : query(base, where("companyId", "==", ownerCompanyId));
      open += 1;
      const unsub = onSnapshot(
        ref,
        snap => {
          apply(
            snap.docs
              .map(d => ({ kind, ...(d.data() as Omit<Party, "id" | "kind">), id: d.id }) as Party)
              .sort(byName)
          );
          open -= 1;
          if (open <= 0) setLoading(false);
        },
        err => {
          console.warn(`[CADASTROS] não foi possível ler ${partyCollection(kind)}:`, err);
          setError(prev => prev || partyErrorMessage(err, false));
          open -= 1;
          if (open <= 0) setLoading(false);
        }
      );
      unsubscribes.push(unsub);
    };

    watch("FORNECEDOR", setSuppliers);
    watch("CLIENTE", setCustomers);
    return () => unsubscribes.forEach(unsub => unsub());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, isAdmin, ownerCompanyId]);

  const save = async (input: PartyInput, editingId?: string): Promise<string> => {
    if (!user) throw new Error("Nenhum usuário logado para salvar o cadastro.");
    const current = input.kind === "FORNECEDOR" ? suppliersRef.current : customersRef.current;
    const duplicate = findDuplicateParty(current, input, editingId);
    if (duplicate) {
      throw new Error(
        `Já existe um cadastro de ${input.kind === "FORNECEDOR" ? "fornecedor" : "cliente"} ` +
        `"${duplicate.name}" nesta loja${duplicate.document ? ` (${duplicate.document})` : ""}. ` +
        `Edite o cadastro que já existe em vez de criar outro.`
      );
    }
    try {
      return await savePartyToFirestore(input, user, editingId);
    } catch (err: any) {
      throw new Error(partyErrorMessage(err, true));
    }
  };

  const setActive = async (party: Party, active: boolean): Promise<void> => {
    if (!user) throw new Error("Nenhum usuário logado para alterar o cadastro.");
    try {
      await setPartyActive(party, active, user);
    } catch (err: any) {
      throw new Error(partyErrorMessage(err, true));
    }
  };

  return useMemo(
    () => ({ suppliers, customers, loading, error, save, setActive }),
    // save/setActive leem refs e o usuário do fechamento; recriá-los a cada
    // render não muda nada para quem chama.
    [suppliers, customers, loading, error, uid] // eslint-disable-line react-hooks/exhaustive-deps
  );
}
