import React, { useState, useEffect, useMemo, useDeferredValue, useRef } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { db } from "../firebase";
import { StockItem, Company, Suggestion, CLIENTE_COMPANY_ID, MovementLog } from "../types";
import TireDetail from "./TireDetail";
import { Search, Loader2, CircleDashed, Package, Store, ShoppingBag, Send, X, Lock, Lightbulb, Check, Archive, Tag, Info } from "lucide-react";
import { availableQuantity, effectivePrices, formatDate, mapStockDoc, mapSuggestionDoc, matchesTireSize, promoUntilLabel, reservedQuantityOf, suggestionTime, tireSizeSortKey } from "../utils";
import { useToday } from "../hooks/useToday";
import InstallCatalog from "./InstallCatalog";
import ProductPhotosModal, { ProductPhotoThumb } from "./ProductPhotos";
import ProductLineTabs, { usePersistentLineFilter } from "./ProductLineTabs";
import { TireSpecBadges, TruckPositionFilter, countByPosition, positionOf, type PositionFilter } from "./TireSpec";
import { positionLabel } from "../utils/tireSpec";
import { countByLine, lineLabel, productLineOf, type LineFilter, type ProductLine } from "../utils/productLine";
import { inLineScope, type LineScope } from "../utils/lineScope";

interface ConsolidatedItem {
  sku: string;
  description: string;
  brand: string;
  model: string;
  size: string;
  docs: Record<string, StockItem>;

  // O MESMO pneu custa valores diferentes em cada filial, e o preço mora no
  // documento de estoque de cada uma — não na ficha. Por isso aqui não existe
  // "o preço do pneu": existe o da loja mais barata, para o "a partir de" do
  // rodapé, e um aviso de que as outras cobram diferente.
  cheapestDoc: StockItem | null;
  priceVaries: boolean;
  // Alguma loja tem este pneu LIVRE e em promoção: a ficha inteira ganha
  // destaque, e o filtro "Promoções" a encontra.
  hasPromo: boolean;
}

// Preço que vale AGORA nesta loja: o promocional, se o pneu estiver em
// promoção, senão o normal. A regra (e a leitura tolerante dos documentos
// antigos, que só têm o campo legado `price`) mora em `effectivePrices`, em
// utils — a mesma que a planilha e as telas de venda usam.
function cashPriceOf(doc: StockItem | null | undefined, today: string): number {
  return doc ? effectivePrices(doc, today).cash : 0;
}

function installmentPriceOf(doc: StockItem | null | undefined, today: string): number {
  return doc ? effectivePrices(doc, today).installment : 0;
}

function formatPrice(value: number): string {
  return `R$ ${value.toFixed(2).replace(".", ",")}`;
}

interface PublicStockProps {
  // Ausente na rota pública (consulta sem login): sem usuário, a tela é só
  // catálogo. Com um vendedor logado, cada loja ganha o botão de reservar.
  user?: { uid: string; displayName: string; role: string; companyId?: string; companyName?: string };
  // Linha de atuação de quem está logado (utils/lineScope.ts). "" = todas.
  lineScope?: LineScope;
  // Movimentos já carregados no App: as "últimas movimentações" da ficha do
  // pneu (só para quem está logado). Ausente na rota pública.
  movements?: MovementLog[];
  onCreateTransfer?: (data: any) => Promise<void>;
  // Recado de compra para o dono da loja: o pneu que o cliente pediu e o
  // catálogo não tem. Ausente na rota pública, pela mesma razão do de cima.
  onCreateSuggestion?: (data: {
    companyId: string;
    companyName: string;
    size: string;
    brand?: string;
    model?: string;
    quantity: number;
    customerName?: string;
    customerContact?: string;
    note?: string;
  }) => Promise<void>;
}

export default function PublicStock({ user, lineScope = "", movements = [], onCreateTransfer, onCreateSuggestion }: PublicStockProps = {}) {
  const [stock, setStock] = useState<StockItem[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [loading, setLoading] = useState(true);
  // Fotos do pneu: no catálogo, só para ver. Quem coloca e tira é o dono da
  // loja, em Cadastros e Ajustes ou no Estoque Unificado.
  const [photoItemId, setPhotoItemId] = useState<string | null>(null);
  const photoItem = photoItemId ? stock.find(i => i.id === photoItemId) || null : null;
  // Ficha do pneu aberta (pelo código: o mesmo pneu em todas as lojas).
  const [detailSku, setDetailSku] = useState<string | null>(null);

  // Aba de linha (Passeio, Carga...). O cliente de frota abre o link e vai
  // direto para Carga; a escolha fica guardada no aparelho dele.
  const [lineFilter, setLineFilter] = usePersistentLineFilter(user ? "catalogo" : "consulta");
  const [searchTerm, setSearchTerm] = useState("");
  const deferredSearchTerm = useDeferredValue(searchTerm);

  // ── Filtros do catálogo ───────────────────────────────────────────
  // A busca por texto só serve para quem já sabe o que quer. Quem abre o link
  // da consulta quase sempre sabe outra coisa: o aro que o carro calça e, no
  // máximo, uma marca de preferência — e antes disso, qual loja fica perto.
  const [brandFilter, setBrandFilter] = useState("");
  const [rimFilter, setRimFilter] = useState("");
  // "Só promoções": o atalho do vendedor quando o cliente pergunta "tem alguma
  // oferta?" — e do cliente que abre o link da consulta.
  const [promoOnly, setPromoOnly] = useState(false);
  // Muda à meia-noite: promoção vencida sai da tela sem recarregar.
  const today = useToday();

  // Paginação progressiva: renderiza 48 cartões inicialmente para não travar
  // o celular com 700+ itens no DOM. Conforme rola, carrega os próximos automaticamente.
  const [visibleCount, setVisibleCount] = useState(48);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  const [reserveTarget, setReserveTarget] = useState<{ item: ConsolidatedItem, companyId: string, companyName: string, sourceStockItemId: string, maxQty: number, own: boolean } | null>(null);
  const [reserveQty, setReserveQty] = useState(1);
  const [reserveCustomer, setReserveCustomer] = useState("");
  const [reserveNote, setReserveNote] = useState("");
  const [reserveLoading, setReserveLoading] = useState(false);
  const [reserveError, setReserveError] = useState("");
  const [reserveDone, setReserveDone] = useState("");

  // ── Sugestão de compra ────────────────────────────────────────────
  // O cliente pediu, o catálogo não tinha, e o vendedor é a única pessoa que
  // ouviu. Sem isto a informação morre no balcão: o dono da loja compra pelo
  // que vendeu, nunca pelo que deixou de vender.
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestCompanyId, setSuggestCompanyId] = useState("");
  const [suggestSize, setSuggestSize] = useState("");
  const [suggestBrand, setSuggestBrand] = useState("");
  const [suggestModel, setSuggestModel] = useState("");
  const [suggestQty, setSuggestQty] = useState(4);
  const [suggestCustomer, setSuggestCustomer] = useState("");
  const [suggestContact, setSuggestContact] = useState("");
  const [suggestNote, setSuggestNote] = useState("");
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [suggestError, setSuggestError] = useState("");
  const [suggestDone, setSuggestDone] = useState("");

  // O que ESTE vendedor já mandou, com o desfecho que o dono deu. Carregado só
  // enquanto o painel está aberto — é a diferença entre uma leitura por clique
  // e um listener aceso a sessão inteira numa tela que quase nunca é aberta.
  const [mySuggestions, setMySuggestions] = useState<Suggestion[]>([]);
  const [mySuggestionsLoading, setMySuggestionsLoading] = useState(false);

  // Quem pode separar um pneu para um cliente. O vendedor é o caso normal; o
  // admin entra junto porque ele também enxerga esta aba (e as regras do
  // Firestore o autorizam a criar o pedido).
  const canReserve = !!onCreateTransfer && (user?.role === "vendedor" || user?.role === "admin");

  // Quem manda sugestão. O vendedor é o caso que motiva a tela; o admin entra
  // junto porque enxerga esta aba e também atende cliente no balcão.
  const canSuggest = !!onCreateSuggestion && (user?.role === "vendedor" || user?.role === "admin");

  // ── Pneu reservado: quem vê ──────────────────────────────────────
  // Para QUEM ESTÁ LOGADO, um pneu preso por uma reserva continua na tela, com
  // o selo de reservado: é isso que faz "o vendedor reservou" ser visível para
  // todo mundo, e é o que evita a pergunta "cadê o pneu que estava aqui?".
  // Na rota pública (cliente final, sem login) ele some, como antes: anunciar
  // ao consumidor um pneu que já tem dono é oferecer o que não dá para vender.
  const showReserved = !!user;

  // A loja do vendedor. Vazio quando a credencial foi criada com "Todas as
  // Empresas" — aí não existe loja "da casa" e todo pedido é uma solicitação.
  const ownCompanyId = user?.companyId || "";
  const isOwnStore = (companyId: string) => !!ownCompanyId && companyId === ownCompanyId;

  // ── Loja em foco ──────────────────────────────────────────────────
  // Qual filial o vendedor quer ver primeiro. Começa na loja dele: é lá que ele
  // vende no dia a dia, e é o único lugar onde o pedido não depende de outra
  // filial. Vazio = nenhuma em foco, tudo em ordem alfabética.
  const [focusCompanyId, setFocusCompanyId] = useState<string>(ownCompanyId);

  // "Só esta loja": esconde as outras filiais em vez de apenas rebaixá-las.
  // Nasce desligado de propósito — parte do trabalho do vendedor é achar, em
  // OUTRA filial, o pneu que a dele não tem, para abrir a solicitação. Ligado,
  // a tela vira o estoque de uma empresa só.
  const [onlyFocusStore, setOnlyFocusStore] = useState(false);

  // A loja em foco pode sumir da lista (renomeada, apagada). Sem isto a tela
  // ficaria ordenada por uma empresa que não existe mais, sem explicação.
  useEffect(() => {
    if (focusCompanyId && companies.length > 0 && !companies.some(c => c.id === focusCompanyId)) {
      setFocusCompanyId("");
    }
    if (!focusCompanyId && onlyFocusStore) setOnlyFocusStore(false);
  }, [companies, focusCompanyId, onlyFocusStore]);

  // A loja em foco encabeça a disponibilidade dentro de cada ficha.
  const orderedCompanies = useMemo(() => {
    if (!focusCompanyId) return companies;
    return [...companies].sort((a, b) => {
      const rank = (id: string) => (id === focusCompanyId ? 0 : 1);
      return rank(a.id) - rank(b.id) || a.name.localeCompare(b.name);
    });
  }, [companies, focusCompanyId]);

  const openReserveModal = (target: { item: ConsolidatedItem, companyId: string, companyName: string, sourceStockItemId: string, maxQty: number, own: boolean }) => {
    setReserveTarget(target);
    setReserveQty(1);
    setReserveCustomer("");
    setReserveNote("");
    setReserveError("");
  };

  const submitReserve = async () => {
    if (!onCreateTransfer || !reserveTarget) return;
    const qty = Number(reserveQty);
    if (!Number.isInteger(qty) || qty < 1) {
      setReserveError("Informe uma quantidade de pelo menos 1 un.");
      return;
    }
    if (qty > reserveTarget.maxQty) {
      setReserveError(`${reserveTarget.companyName} tem só ${reserveTarget.maxQty} un livres deste pneu.`);
      return;
    }
    if (!reserveCustomer.trim()) {
      setReserveError("Informe o nome do cliente — é ele que aparece no pedido da loja.");
      return;
    }

    setReserveLoading(true);
    setReserveError("");
    try {
      await onCreateTransfer({
        items: [{
          sourceStockItemId: reserveTarget.sourceStockItemId,
          sku: reserveTarget.item.sku,
          brand: reserveTarget.item.brand,
          model: reserveTarget.item.model,
          size: reserveTarget.item.size,
          quantity: qty
        }],
        sourceCompanyId: reserveTarget.companyId,
        sourceCompanyName: reserveTarget.companyName,
        destinationCompanyId: CLIENTE_COMPANY_ID,
        destinationCompanyName: "Cliente final",
        customerName: reserveCustomer.trim(),
        reason: reserveNote.trim(),
        scheduledFor: null,
        requestKind: "SOLICITACAO"
      });
      setReserveDone(
        reserveTarget.own
          ? `Pneu RESERVADO em ${reserveTarget.companyName}. Ele já saiu do saldo disponível e ` +
            `aparece como reservado para todas as lojas. Falta só o dono da loja confirmar — ` +
            `é a confirmação que dá a baixa e fecha a venda.`
          : `Pneu RESERVADO em ${reserveTarget.companyName} e já bloqueado para outras vendas. ` +
            `Como ele é de outra filial, o pedido vira uma TRANSFERÊNCIA e depende de dois avais: ` +
            `o do dono daquela loja e o do administrador.`
      );
      setReserveTarget(null);
    } catch (err: any) {
      setReserveError(err?.message || "Erro ao enviar a reserva.");
    } finally {
      setReserveLoading(false);
    }
  };

  // Abre o painel já preenchido com o que o vendedor acabou de digitar na
  // busca: a sugestão nasce exatamente do termo que não devolveu nada, e
  // redigitar "205/55 R16" é o passo em que a pessoa desiste de registrar.
  const openSuggestModal = () => {
    setSuggestCompanyId(ownCompanyId || "ALL");
    setSuggestSize(searchTerm.trim());
    setSuggestBrand("");
    setSuggestModel("");
    setSuggestQty(4);
    setSuggestCustomer("");
    setSuggestContact("");
    setSuggestNote("");
    setSuggestError("");
    setSuggestOpen(true);
  };

  const submitSuggestion = async () => {
    if (!onCreateSuggestion) return;
    const size = suggestSize.trim();
    if (!size) {
      setSuggestError("Informe a medida do pneu que o cliente procurou.");
      return;
    }
    if (!suggestCompanyId) {
      setSuggestError("Escolha a loja que deve receber esta sugestão.");
      return;
    }
    const qty = Number(suggestQty);
    if (!Number.isInteger(qty) || qty < 1) {
      setSuggestError("Informe quantas unidades o cliente queria (pelo menos 1).");
      return;
    }

    setSuggestLoading(true);
    setSuggestError("");
    try {
      const isAll = suggestCompanyId === "ALL";
      const company = companies.find(c => c.id === suggestCompanyId);
      const companyName = isAll ? "Todas as Lojas" : (company?.name || user?.companyName || "");

      await onCreateSuggestion({
        companyId: suggestCompanyId,
        companyName,
        size,
        brand: suggestBrand,
        model: suggestModel,
        quantity: qty,
        customerName: suggestCustomer,
        customerContact: suggestContact,
        note: suggestNote
      });
      setSuggestOpen(false);
      setSuggestDone(
        isAll
          ? `Sugestão enviada para TODAS as lojas. Ela aparece na aba Sugestões de todos os donos de empresa e administradores.`
          : `Sugestão enviada para ${company?.name || "a loja"}. Ela aparece na aba Sugestões do dono da loja, com a medida, o cliente e o seu nome. Nenhum pneu foi reservado — isto é um recado de compra.`
      );
    } catch (err: any) {
      setSuggestError(err?.message || "Erro ao enviar a sugestão.");
    } finally {
      setSuggestLoading(false);
    }
  };

  // Listener das PRÓPRIAS sugestões, ligado só com o painel aberto. Uma
  // igualdade em requestedByUid — mesma forma que as regras do Firestore
  // autorizam para quem escreveu, e sem índice composto.
  useEffect(() => {
    if (!suggestOpen || !user?.uid) {
      setMySuggestions([]);
      return;
    }
    setMySuggestionsLoading(true);
    const unsub = onSnapshot(
      query(collection(db, "suggestions"), where("requestedByUid", "==", user.uid)),
      (snapshot) => {
        const list: Suggestion[] = [];
        snapshot.forEach(docSnap => list.push(mapSuggestionDoc(docSnap.id, docSnap.data())));
        list.sort((a, b) => suggestionTime(b) - suggestionTime(a));
        setMySuggestions(list);
        setMySuggestionsLoading(false);
      },
      (error) => {
        console.error("Erro ao ler as sugestões do vendedor:", error);
        setMySuggestionsLoading(false);
      }
    );
    return unsub;
  }, [suggestOpen, user?.uid]);

  useEffect(() => {
    const unsubCompanies = onSnapshot(collection(db, "companies"), (snapshot) => {
      const list: Company[] = [];
      snapshot.forEach(docSnap => {
        const data = docSnap.data();
        list.push({
          id: docSnap.id,
          name: data.name || "",
          description: data.description || "",
          createdAt: data.createdAt
        });
      });
      list.sort((a, b) => a.name.localeCompare(b.name));
      setCompanies(list);
    }, (error) => {
      console.error("Erro ao ler filiais na consulta pública:", error);
    });

    const unsubStock = onSnapshot(collection(db, "stock"), (snapshot) => {
      const itemsList: StockItem[] = [];
      snapshot.forEach(docSnap => {
        const data = docSnap.data();
        itemsList.push(mapStockDoc(docSnap.id, data));
      });
      setStock(itemsList);
      setLoading(false);
    }, (error) => {
      console.error("Erro ao ler estoque na consulta pública:", error);
      setLoading(false);
    });

    return () => {
      unsubCompanies();
      unsubStock();
    };
  }, []);

  const consolidatedItems = useMemo(() => {
    const map = new Map<string, ConsolidatedItem>();

    // Vendedor de uma linha só (ex.: loja de carga) vê só a linha dele.
    // Na consulta pública não há linha: vale tudo.
    const scopedStock = lineScope ? stock.filter(item => inLineScope(item, lineScope)) : stock;

    scopedStock.forEach(item => {
      const key = item.sku;
      if (!map.has(key)) {
        map.set(key, {
          sku: item.sku,
          brand: item.brand,
          model: item.model,
          size: item.size,
          description: `${item.size} ${item.brand} ${item.model}`.trim(),
          cheapestDoc: null,
          priceVaries: false,
          hasPromo: false,
          docs: {}
        });
      }

      const cons = map.get(key)!;
      let compId = item.companyId;
      if (!compId && item.companyName) {
        const found = companies.find(c => c.name.toLowerCase() === item.companyName!.toLowerCase());
        if (found) compId = found.id;
      }
      
      if (compId) {
        cons.docs[compId] = item;
      }
      
    });

    // "Disponível" aqui é o saldo LIVRE: pneu reservado já tem dono, e prometê-lo
    // de novo no catálogo é venda que não fecha. Por isso o cliente final (sem
    // login) não o vê. Quem está logado vê — com o selo de reservado —, porque
    // para a equipe a informação útil é justamente que o pneu existe e está
    // separado, não que ele sumiu.
    const availableItems = Array.from(map.values()).filter(item => {
      return Object.values(item.docs).some(
        doc => availableQuantity(doc) > 0 || (showReserved && reservedQuantityOf(doc) > 0)
      );
    });

    // O "a partir de" do rodapé sai da loja mais barata ENTRE AS QUE APARECEM —
    // ou seja, só as que têm o pneu livre. Anunciar o preço de uma filial que
    // está sem estoque é oferecer o que não dá para vender.
    //
    // ANTES daqui saía o MAIOR preço entre todas as filiais, exibido como se
    // fosse o preço do pneu: quem comprava na loja mais barata via o valor da
    // mais cara.
    return availableItems
      .map(item => {
        const inStock = Object.values(item.docs).filter(doc => availableQuantity(doc) > 0);
        // Com promoção, o "a partir de" já sai pelo preço promocional: é ele
        // que o cliente paga.
        const cheapestDoc = inStock.reduce<StockItem | null>(
          (best, doc) => (!best || cashPriceOf(doc, today) < cashPriceOf(best, today) ? doc : best),
          null
        );
        const priceVaries = inStock.length > 1 && inStock.some(
          doc =>
            cashPriceOf(doc, today) !== cashPriceOf(cheapestDoc, today) ||
            installmentPriceOf(doc, today) !== installmentPriceOf(cheapestDoc, today)
        );
        const hasPromo = inStock.some(doc => !!effectivePrices(doc, today).promo);
        return { ...item, cheapestDoc, priceVaries, hasPromo };
      })
      .sort((a, b) => a.sku.localeCompare(b.sku));
  }, [stock, companies, showReserved, today, lineScope]);

  const promoCount = useMemo(() => consolidatedItems.filter(i => i.hasPromo).length, [consolidatedItems]);

  // A linha é do produto; a ficha do catálogo junta o mesmo código das lojas.
  const itemLineOf = (item: ConsolidatedItem): ProductLine =>
    productLineOf(item.cheapestDoc || Object.values(item.docs)[0] || item);

  // O que a aba aberta mostra. Marcas e aros saem DAQUI: na aba Carga, o
  // filtro de aro oferece 17.5, 20 e 22.5 — não os aros de carro.
  // (Tipo na variável: sem @types/react no projeto, o useMemo devolve `any`.)
  const lineScopedItems: ConsolidatedItem[] = useMemo(
    () => (lineFilter === "ALL" ? consolidatedItems : consolidatedItems.filter(i => itemLineOf(i) === lineFilter)),
    [consolidatedItems, lineFilter]
  );

  // Trocar de aba limpa marca e aro: o aro 22.5 escolhido na aba Carga não
  // existe na aba Passeio, e a lista vazia pareceria falta de estoque.
  const changeLine = (value: LineFilter) => {
    setLineFilter(value);
    setBrandFilter("");
    setRimFilter("");
    setPositionFilter("ALL");
  };

  // Posição do pneu (só na aba Carga). O documento da ficha é o da loja mais
  // barata — o mesmo que dá o preço do rodapé.
  const [positionFilter, setPositionFilter] = useState<PositionFilter>("ALL");
  const itemDocOf = (item: ConsolidatedItem): StockItem | undefined => item.cheapestDoc || Object.values(item.docs)[0];
  const itemPositionOf = (item: ConsolidatedItem) => {
    const doc = itemDocOf(item);
    return doc ? positionOf(doc) : "NONE";
  };

  // Marcas e aros que EXISTEM no catálogo agora. Montar a lista a partir do
  // próprio estoque evita o pior tipo de filtro: aquele que oferece uma opção
  // e devolve lista vazia.
  const availableBrands = useMemo(
    () => Array.from(new Set<string>(lineScopedItems.map(i => i.brand).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b)),
    [lineScopedItems]
  );

  // Aro do produto. Vem da medida do pneu ("195/65 R15" → 15) e, quando não
  // houver, da própria palavra: protetor e roda são cadastrados como "ARO 15",
  // e quem filtra por aro 15 quer ver esses também.
  const rimOf = (size: string): number => {
    const { rim } = tireSizeSortKey(size);
    if (Number.isFinite(rim)) return rim;
    const m = String(size || "").toUpperCase().match(/ARO\s*(\d{1,2}(?:\.\d)?)/);
    return m ? parseFloat(m[1]) : Infinity;
  };

  const availableRims = useMemo(() => {
    const set = new Set<number>();
    lineScopedItems.forEach(i => {
      const rim = rimOf(i.size);
      if (Number.isFinite(rim)) set.add(rim);
    });
    return Array.from(set).sort((a, b) => a - b);
  }, [lineScopedItems]);

  const hasFilters = !!(searchTerm || brandFilter || rimFilter || focusCompanyId || promoOnly);

  const clearFilters = () => {
    setSearchTerm("");
    setBrandFilter("");
    setRimFilter("");
    setPromoOnly(false);
    setFocusCompanyId("");
    setOnlyFocusStore(false);
  };

  // Cliente escolhendo loja quer VER AQUELA LOJA, não uma lista reordenada com
  // as outras filiais embaixo. Para ele o clique já filtra. Para o vendedor
  // logado nada muda: a loja em foco sobe para o topo e ele continua enxergando
  // as outras, que é como ele acha o pneu para solicitar.
  const selectStore = (companyId: string) => {
    const same = focusCompanyId === companyId;
    setFocusCompanyId(same ? "" : companyId);
    if (!user) setOnlyFocusStore(!same);
  };

  // A busca, antes da aba: é daqui que cada aba conta os seus produtos.
  const searchedItems: ConsolidatedItem[] = useMemo(() => {
    const lower = deferredSearchTerm.toLowerCase();
    return !deferredSearchTerm
      ? consolidatedItems
      : consolidatedItems.filter(item =>
          item.sku.toLowerCase().includes(lower) ||
          item.description.toLowerCase().includes(lower) ||
          item.brand.toLowerCase().includes(lower) ||
          item.size.toLowerCase().includes(lower) ||
          matchesTireSize(item.size, lower)
        );
  }, [consolidatedItems, deferredSearchTerm]);

  const lineCounts: Record<LineFilter, number> = useMemo(() => countByLine(searchedItems, itemLineOf), [searchedItems]);

  const lineItems: ConsolidatedItem[] = useMemo(
    () => (lineFilter === "ALL" ? searchedItems : searchedItems.filter(item => itemLineOf(item) === lineFilter)),
    [searchedItems, lineFilter]
  );

  const positionCounts: Record<PositionFilter, number> = useMemo(
    () => countByPosition(lineItems, itemPositionOf),
    [lineItems]
  );

  const filteredItems = useMemo(() => {
    const bySearch =
      lineFilter === "CARGA" && positionFilter !== "ALL"
        ? lineItems.filter(item => itemPositionOf(item) === positionFilter)
        : lineItems;

    const matched = bySearch.filter(item =>
      (!brandFilter || item.brand === brandFilter) &&
      (!rimFilter || String(rimOf(item.size)) === rimFilter) &&
      (!promoOnly || item.hasPromo)
    );

    if (!focusCompanyId) return matched;

    // Modo exclusivo: some com o que a loja em foco não tem. Para quem está
    // logado, "tem" inclui o que está reservado — some só o que ela realmente
    // não possui, senão a reserva desapareceria justo da tela da própria loja.
    if (onlyFocusStore) {
      return matched.filter(item => {
        const doc = item.docs[focusCompanyId];
        if (!doc) return false;
        return availableQuantity(doc) > 0 || (showReserved && reservedQuantityOf(doc) > 0);
      });
    }

    // Com uma loja em foco, o que ELA tem livre sobe para o começo da lista.
    // São centenas de produtos e a maioria só existe numa filial: sem isto o
    // vendedor rola o catálogo inteiro atrás do que consegue vender hoje.
    // Nada é escondido — as outras filiais continuam logo abaixo.
    const hasFree = (item: ConsolidatedItem) => {
      const doc = item.docs[focusCompanyId];
      if (doc && availableQuantity(doc) > 0) return 0;
      // Reservado fica no meio: interessa mais que o pneu de outra filial (é da
      // casa, dá para checar com quem reservou), e menos que o que está livre.
      if (doc && showReserved && reservedQuantityOf(doc) > 0) return 1;
      return 2;
    };
    return [...matched].sort((a, b) => hasFree(a) - hasFree(b) || a.sku.localeCompare(b.sku));
  }, [lineItems, lineFilter, positionFilter, brandFilter, rimFilter, promoOnly, focusCompanyId, onlyFocusStore, showReserved]);

  // Reseta para os primeiros 48 ao mudar qualquer filtro
  useEffect(() => {
    setVisibleCount(48);
  }, [deferredSearchTerm, lineFilter, positionFilter, brandFilter, rimFilter, promoOnly, focusCompanyId, onlyFocusStore]);

  // Fatiamento progressivo para o grid
  const displayedItems = useMemo(() => {
    return filteredItems.slice(0, visibleCount);
  }, [filteredItems, visibleCount]);

  // Observer de rolagem infinita: ao chegar perto do fim, carrega mais 48 automaticamente
  useEffect(() => {
    if (!loadMoreRef.current || visibleCount >= filteredItems.length) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) {
        setVisibleCount(prev => Math.min(prev + 48, filteredItems.length));
      }
    }, { rootMargin: "400px" });
    observer.observe(loadMoreRef.current);
    return () => observer.disconnect();
  }, [visibleCount, filteredItems.length]);

  // Preço da loja escolhida no modal de reserva — com a promoção dela.
  const reservePrices = reserveTarget
    ? effectivePrices(reserveTarget.item.docs[reserveTarget.companyId], today)
    : null;

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <Loader2 size={32} className="animate-spin text-gold-600" />
          <p className="text-slate-500 font-bold text-sm uppercase tracking-wider">Carregando Catálogo...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 font-sans pb-16">
      {/* ── Catálogo instalado como app (iPhone) ─────────────────────────
          consulta.html usa viewport-fit=cover e a barra de status
          translúcida: o cabeçalho escuro passa por baixo do relógio e do
          notch, e o env(safe-area-inset-*) afasta o conteúdo deles. Esta faixa
          mantém o fundo escuro atrás da barra de status quando a lista rola —
          sem ela, o relógio branco ficaria sobre o fundo claro. Fora do app
          instalado o inset vale 0 e ela não aparece. */}
      {!user && (
        <div className="fixed inset-x-0 top-0 z-30 h-[env(safe-area-inset-top)] bg-slate-900" aria-hidden />
      )}

      {/* HEADER DE LOJA VIRTUAL */}
      <div className="bg-gradient-to-r from-slate-900 to-slate-800 px-6 pb-8 md:pb-10 pt-[calc(env(safe-area-inset-top)_+_2rem)] md:pt-[calc(env(safe-area-inset-top)_+_2.5rem)] shadow-xl relative overflow-hidden">
        {/* Detalhe de fundo */}
        <div className="absolute top-0 right-0 -mt-16 -mr-16 opacity-10">
          <CircleDashed size={256} className="text-white animate-spin-slow" />
        </div>
        
        <div className="max-w-6xl mx-auto relative z-10 flex flex-col items-center text-center">
          {/* Instalar como app: só na página pública (o vendedor usa o
              sistema), e só quando o aparelho permite — fora disso o
              componente não desenha nada e a caixa some (empty:hidden). */}
          {!user && (
            <div className="mb-4 empty:hidden">
              <InstallCatalog />
            </div>
          )}
          <h1 className="text-2xl md:text-4xl font-black text-white uppercase tracking-tight mb-2">
            Catálogo de Pneus
          </h1>
          <p className="text-slate-300 font-medium text-xs md:text-sm max-w-xl mb-6">
            Consulte nossa disponibilidade em tempo real e encontre a medida perfeita.
          </p>
          
          {/* BARRA DE PESQUISA GRANDE */}
          <div className="w-full max-w-2xl bg-white rounded-xl shadow-lg p-1.5 flex items-center border border-transparent focus-within:border-gold-500 focus-within:ring-4 focus-within:ring-gold-500/20 transition-all">
            <Search size={20} className="text-slate-400 mx-2.5" />
            <input 
              type="text" 
              placeholder="Digite a medida, marca ou modelo..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full outline-none text-sm md:text-base text-slate-800 bg-transparent font-semibold py-1.5"
            />
            {searchTerm && (
              <button onClick={() => setSearchTerm("")} className="px-4 text-xs font-bold text-slate-400 hover:text-slate-700">
                LIMPAR
              </button>
            )}
          </div>

          {/* Abas de linha logo abaixo da busca: quem procura pneu de caminhão
              não precisa rolar por centenas de pneus de carro. */}
          <ProductLineTabs
            theme="dark"
            counts={lineCounts}
            value={lineFilter}
            onChange={changeLine}
            className="mt-3"
          />
          {lineFilter === "CARGA" && (
            <TruckPositionFilter
              theme="dark"
              counts={positionCounts}
              value={positionFilter}
              onChange={setPositionFilter}
              className="mt-2"
            />
          )}

          {/* ── Marca e aro ──────────────────────────────────────────
              Ficam no cabeçalho, junto da busca, e não lá embaixo: num
              celular — que é como quase todo mundo abre este link — o que
              fica abaixo da primeira tela não existe. */}
          {(availableBrands.length > 1 || availableRims.length > 1) && (
            <div className="w-full max-w-2xl mt-3 flex flex-wrap items-center justify-center gap-2">
              {availableBrands.length > 1 && (
                <select
                  value={brandFilter}
                  onChange={e => setBrandFilter(e.target.value)}
                  aria-label="Filtrar por marca"
                  className={`px-3 py-2 rounded-xl text-xs font-bold outline-none cursor-pointer border transition-all ${
                    brandFilter
                      ? "bg-gold-500 text-slate-900 border-gold-500"
                      : "bg-white/10 text-white border-white/20 hover:bg-white/20"
                  }`}
                >
                  <option value="" className="text-slate-800">Todas as marcas</option>
                  {availableBrands.map(b => (
                    <option key={b} value={b} className="text-slate-800">{b}</option>
                  ))}
                </select>
              )}

              {availableRims.length > 1 && (
                <select
                  value={rimFilter}
                  onChange={e => setRimFilter(e.target.value)}
                  aria-label="Filtrar por aro"
                  className={`px-3 py-2 rounded-xl text-xs font-bold outline-none cursor-pointer border transition-all ${
                    rimFilter
                      ? "bg-gold-500 text-slate-900 border-gold-500"
                      : "bg-white/10 text-white border-white/20 hover:bg-white/20"
                  }`}
                >
                  <option value="" className="text-slate-800">Todos os aros</option>
                  {availableRims.map(r => (
                    <option key={r} value={String(r)} className="text-slate-800">Aro {r}</option>
                  ))}
                </select>
              )}

              {hasFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="px-3 py-2 rounded-xl text-xs font-bold text-slate-300 hover:text-white border border-transparent hover:border-white/20 cursor-pointer transition-all"
                >
                  Limpar filtros
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* RESULTADOS / GRID DE PRODUTOS */}
      <div className="max-w-7xl mx-auto mt-6 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] md:pl-[max(1.5rem,env(safe-area-inset-left))] md:pr-[max(1.5rem,env(safe-area-inset-right))]">
        
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-600">
            {filteredItems.length} {filteredItems.length === 1 ? 'Produto Encontrado' : 'Produtos Encontrados'}
            {/* Com um filtro ligado, o número sozinho engana: parece o catálogo
                inteiro. Dizer de onde ele veio custa uma linha. */}
            {!user && focusCompanyId && (
              <span className="font-medium text-slate-400">
                {" "}em {companies.find(c => c.id === focusCompanyId)?.name}
              </span>
            )}
            {lineFilter !== "ALL" && <span className="font-medium text-slate-400"> · {lineLabel(lineFilter)}</span>}
            {lineFilter === "CARGA" && positionFilter !== "ALL" && (
              <span className="font-medium text-slate-400"> · {positionFilter === "NONE" ? "sem posição" : positionLabel(positionFilter)}</span>
            )}
            {brandFilter && <span className="font-medium text-slate-400"> · {brandFilter}</span>}
            {rimFilter && <span className="font-medium text-slate-400"> · aro {rimFilter}</span>}
            {promoOnly && <span className="font-medium text-rose-500"> · em promoção</span>}
          </h2>
          {/* Só aparece quando existe oferta valendo. Fica na mesma linha do
              total, que é para onde o olho vai depois da busca. */}
          {promoCount > 0 && (
            <button
              type="button"
              onClick={() => setPromoOnly(v => !v)}
              title={promoOnly ? "Voltar a mostrar todos os pneus" : "Mostrar só os pneus em promoção"}
              className={`mr-auto flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-[11px] font-black uppercase tracking-wider transition-all cursor-pointer ${
                promoOnly
                  ? "bg-rose-600 text-white border-rose-600 shadow-sm hover:bg-rose-700"
                  : "bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100"
              }`}
            >
              <Tag size={13} className="stroke-[2.5px]" />
              {promoOnly ? "✓ Só promoções" : "Promoções"}
              <span className={`px-1.5 py-0.5 rounded-full text-[10px] leading-none ${promoOnly ? "bg-white/20" : "bg-rose-600 text-white"}`}>
                {promoCount}
              </span>
            </button>
          )}
          {/* Sempre visível, não só quando a busca zera: metade dos pedidos que
              o estoque não atende aparece no meio de uma lista cheia ("tem essa
              medida, mas na marca X"). */}
          {canSuggest && (
            <button
              type="button"
              onClick={openSuggestModal}
              title="Registrar um pneu que o cliente procurou e a loja não tem"
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-gold-300 bg-gold-50 text-gold-800 hover:bg-gold-100 text-[11px] font-black uppercase tracking-wider transition-all cursor-pointer"
            >
              <Lightbulb size={13} /> Sugerir compra
            </button>
          )}
        </div>

        {/* ── Loja ────────────────────────────────────────────────────────
            Para o VENDEDOR logado isto ORDENA, não esconde: a loja escolhida
            sobe para o topo de cada ficha e os pneus livres dela vêm primeiro,
            mas as outras filiais continuam logo abaixo — é assim que ele acha,
            em outra loja, o pneu que a dele não tem.

            Para quem chega pelo link da consulta o clique FILTRA. O cliente
            não está procurando logística entre filiais: ele quer saber o que
            tem na loja em que ele vai entrar. Antes esta barra nem aparecia
            para ele, e o catálogo misturava as quatro lojas sem dizer como
            separar. */}
        {companies.length > 1 && (
          <div className="mb-4 flex flex-wrap items-center gap-1.5 bg-white border border-slate-200 rounded-2xl px-3 py-2.5">
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 mr-1 flex items-center gap-1">
              <Store size={12} className="text-gold-600" /> {user ? "Ver primeiro" : "Escolha a loja"}
            </span>

            {!user && (
              <button
                type="button"
                onClick={() => { setFocusCompanyId(""); setOnlyFocusStore(false); }}
                className={`px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider border transition-all cursor-pointer ${
                  focusCompanyId
                    ? "bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-900"
                    : "bg-slate-900 text-gold-400 border-slate-900 shadow-sm"
                }`}
              >
                Todas as lojas
              </button>
            )}

            {companies.map(comp => {
              const active = focusCompanyId === comp.id;
              const own = isOwnStore(comp.id);
              return (
                <button
                  key={comp.id}
                  type="button"
                  onClick={() => selectStore(comp.id)}
                  title={user
                    ? (active
                        ? "Clique de novo para voltar à ordem alfabética"
                        : `Mostrar primeiro os pneus de ${comp.name}`)
                    : (active
                        ? "Clique de novo para ver todas as lojas"
                        : `Ver só os pneus de ${comp.name}`)}
                  className={`px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider border transition-all cursor-pointer flex items-center gap-1 ${
                    active
                      ? "bg-gold-600 text-white border-gold-600 shadow-sm"
                      : own
                      ? "bg-gold-50 text-gold-800 border-gold-200 hover:bg-gold-100"
                      : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-900"
                  }`}
                >
                  {comp.name}
                  {own && (
                    <span className={`text-[8px] font-bold normal-case tracking-normal ${active ? "text-white/75" : "text-gold-600"}`}>
                      sua loja
                    </span>
                  )}
                </button>
              );
            })}

            {user && focusCompanyId && (
              <>
                <span className="mx-0.5 h-4 w-px bg-slate-200" aria-hidden />
                <button
                  type="button"
                  onClick={() => setOnlyFocusStore(v => !v)}
                  title={onlyFocusStore
                    ? "Voltar a mostrar as outras filiais (logo abaixo desta)"
                    : "Esconder as outras filiais e ver só o estoque desta loja"}
                  className={`px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider border transition-all cursor-pointer ${
                    onlyFocusStore
                      ? "bg-slate-900 text-gold-400 border-slate-900 shadow-sm"
                      : "bg-white text-slate-500 border-slate-200 hover:bg-slate-50 hover:text-slate-900"
                  }`}
                >
                  {onlyFocusStore ? "✓ Só esta loja" : "Só esta loja"}
                </button>
                <button
                  type="button"
                  onClick={() => { setFocusCompanyId(""); setOnlyFocusStore(false); }}
                  className="px-2.5 py-1.5 rounded-lg text-[10px] font-bold text-slate-400 hover:text-slate-700 hover:bg-slate-50 border border-transparent transition-all cursor-pointer"
                >
                  Limpar
                </button>
              </>
            )}
          </div>
        )}

        {filteredItems.length === 0 ? (
          <div className="bg-white rounded-3xl p-16 text-center shadow-sm border border-slate-200">
            <Package size={48} className="mx-auto text-slate-300 mb-4" />
            <h3 className="text-xl font-bold text-slate-700 mb-2">Pneu não encontrado</h3>
            <p className="text-slate-500 font-medium">
              {focusCompanyId && !user
                ? `${companies.find(c => c.id === focusCompanyId)?.name || "Esta loja"} não tem esse pneu agora — ` +
                  `pode ser que outra loja tenha.`
                : "Não temos essa medida ou modelo disponível no momento."}
            </p>
            {hasFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="mt-4 px-4 py-2 rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 text-xs font-black uppercase tracking-wider cursor-pointer transition-all"
              >
                Ver o catálogo inteiro
              </button>
            )}
            {/* É exatamente aqui que a venda é perdida — e o único instante em
                que o vendedor ainda tem o cliente na frente dele para anotar a
                medida e o telefone. */}
            {canSuggest && (
              <div className="mt-6 max-w-md mx-auto bg-gold-50 border border-gold-200 rounded-2xl p-4">
                <p className="text-xs font-bold text-gold-800 mb-3">
                  O cliente está procurando este pneu? Avise o dono da loja — a medida entra na
                  lista de compras dele.
                </p>
                <button
                  type="button"
                  onClick={openSuggestModal}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gold-600 text-white font-black text-xs uppercase tracking-wider hover:bg-gold-700 transition-all cursor-pointer"
                >
                  <Lightbulb size={14} /> Sugerir compra deste pneu
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
            
            {displayedItems.map((item) => {
              // Quanto deste pneu está reservado, somando todas as filiais. Serve
              // para o cartão INTEIRO mudar de cor: numa grade de dezenas de
              // cartões, ninguém lê linha por linha — a borda âmbar é o que
              // entrega "tem reserva aqui" antes de a pessoa abrir o cartão.
              const itemReserved = showReserved
                ? Object.values(item.docs).reduce<number>((acc, doc) => acc + reservedQuantityOf(doc), 0)
                : 0;
              // Preço do rodapé (a loja mais barata), já com a promoção dela.
              const footer = effectivePrices(item.cheapestDoc, today);
              // Foto: a da loja mais barata, ou a de qualquer loja que tenha.
              const photoDoc =
                [item.cheapestDoc, ...Object.values(item.docs)].find(d => !!d && (d.photoCount || 0) > 0) || null;

              return (
              // Cartão compacto: sem a faixa de imagem no topo (o placeholder só
              // ocupava 128px de altura em cada cartão). Pneu com foto ganha a capa
              // pequena ao lado da medida. A hierarquia é a que o vendedor usa para
              // achar o pneu: medida > marca > modelo.
              <div
                key={item.sku}
                className={`rounded-2xl border shadow-xs hover:shadow-md transition-all flex flex-col ${
                  itemReserved > 0
                    ? "bg-amber-50/40 border-amber-300 hover:border-amber-400"
                    : item.hasPromo
                    ? "bg-white border-rose-300 ring-1 ring-rose-200/70 hover:border-rose-400"
                    : "bg-white border-slate-200 hover:border-slate-300"
                }`}
              >
                {/* Cabeçalho: SKU, a medida em destaque e o nome do pneu.
                    A MARCA desceu para junto do modelo. Ela estava sozinha numa
                    linha no topo, disputando atenção com a medida e sobrando
                    espaço à direita — e "SMART CHASER" e "SC1" são as duas
                    metades do MESMO nome: separadas, ninguém lia como um nome só.
                    Juntas ("SMART CHASER SC1") a ficha volta a ter uma hierarquia
                    de três degraus: código > medida > nome. */}
                <div className="px-4 pt-3.5 pb-3">
                  {/* O SKU agora ocupa a linha inteira e o selo de reserva cabe ao
                      lado dele — antes um escondia o outro, porque a marca comia
                      metade da largura. */}
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <span
                      title={item.sku}
                      className="min-w-0 truncate font-mono text-[9px] text-slate-400 bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5"
                    >
                      {item.sku}
                    </span>
                    {item.hasPromo && (
                      <span
                        title="Este pneu está em promoção — o preço promocional está na linha da loja."
                        className="shrink-0 inline-flex items-center gap-0.5 bg-rose-600 text-white border border-rose-700 rounded px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider shadow-sm"
                      >
                        <Tag size={9} className="stroke-[3px]" /> Promoção
                      </span>
                    )}
                    {itemReserved > 0 && (
                      <span
                        title={`${itemReserved} un deste pneu estão reservadas para clientes.`}
                        className="shrink-0 inline-flex items-center gap-0.5 bg-amber-500 text-white border border-amber-600 rounded px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider shadow-sm"
                      >
                        <Lock size={9} className="stroke-[3px]" /> {itemReserved} reservado{itemReserved > 1 ? "s" : ""}
                      </span>
                    )}
                  </div>

                  {/* Com foto, a capa entra à direita da medida e abre as fotos.
                      Sem foto, o cartão fica como sempre foi — nada de espaço
                      reservado para uma imagem que não existe. */}
                  <div className="flex items-start gap-3">
                    {/* Medida e nome abrem a FICHA DO PNEU (fotos grandes,
                        descrição, ficha técnica, preço e saldo por loja). */}
                    <div
                      role="button"
                      tabIndex={0}
                      data-open-detail={item.sku}
                      onClick={() => setDetailSku(item.sku)}
                      onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setDetailSku(item.sku); } }}
                      title="Ver a ficha completa deste pneu"
                      className="group min-w-0 flex-1 cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-gold-400"
                    >
                      <h3 className="text-xl font-black text-slate-900 tracking-tight leading-none group-hover:text-gold-700 transition-colors">
                        {item.size}
                      </h3>

                      {/* Marca + modelo numa linha só. Quebra em duas linhas em vez de
                          truncar: num cartão de ~200px, "SMART CHASER SC1" cortado em
                          "SMART CHAS…" esconde justamente o que identifica o pneu. */}
                      <div
                        className="mt-1 text-[11px] leading-snug break-words"
                        title={`${item.brand} ${item.model}`.trim()}
                      >
                        <span className="font-black uppercase tracking-wide text-slate-600">{item.brand}</span>
                        {item.model && item.model.trim().toLowerCase() !== item.brand.trim().toLowerCase() && (
                          <span className="font-semibold text-slate-500"> {item.model}</span>
                        )}
                      </div>
                      {/* Posição, lonas e câmara para todos; o DOT só para quem
                          está logado (vendedor, dono) — a consulta pública não
                          mostra a idade do lote ao cliente final. */}
                      {itemDocOf(item) && <TireSpecBadges item={itemDocOf(item)!} showDot={!!user} className="mt-1.5" />}
                      <span className="mt-1.5 inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-gold-700 group-hover:underline">
                        <Info size={11} /> Ver ficha completa
                      </span>
                    </div>
                    {photoDoc && (
                      <ProductPhotoThumb
                        item={photoDoc}
                        canEdit={false}
                        onOpen={() => setPhotoItemId(photoDoc.id)}
                        className="h-14 w-14"
                      />
                    )}
                  </div>
                </div>

                {/* Disponibilidade por loja */}
                <div className="px-4 pb-3 flex-grow">
                  <div className="flex items-center text-[9px] font-black uppercase text-slate-400 tracking-wider mb-1.5">
                    <Store size={11} className="mr-1" /> Disponibilidade
                  </div>

                  <div className="space-y-1">
                    {orderedCompanies.map(comp => {
                      // No modo exclusivo a ficha mostra só a loja em foco: deixar
                      // as outras aqui seria dizer "só esta loja" e listar as demais.
                      if (onlyFocusStore && comp.id !== focusCompanyId) return null;

                      const stockDoc = item.docs[comp.id];
                      const qty = stockDoc ? availableQuantity(stockDoc) : 0;
                      const reserved = showReserved ? reservedQuantityOf(stockDoc) : 0;
                      // Sem saldo livre E sem reserva não há o que mostrar. Com
                      // reserva a linha fica: o pneu existe, está separado para
                      // um cliente, e quem vê precisa saber disso.
                      if (qty === 0 && reserved === 0) return null;
                      const fullyReserved = qty === 0 && reserved > 0;
                      // Reservado manda na cor da linha: o âmbar vence o destaque
                      // dourado da própria loja de propósito. "Este pneu tem dono"
                      // é a informação que muda a conversa com o cliente — "esta é
                      // a sua filial" o vendedor já sabe.

                      // Pneu da própria loja: uma confirmação do dono da casa e
                      // vira venda. Pneu de outra filial: vira transferência e
                      // depende de dois avais. Nos dois casos o pneu é bloqueado
                      // na hora — o que muda é quem decide o destino dele.
                      const own = isOwnStore(comp.id);

                      // O preço é DESTA filial. Duas lojas com o mesmo pneu
                      // cobram valores diferentes, e é esse número que vale para
                      // quem for comprar aqui.
                      const { cash, installment, promo } = stockDoc
                        ? effectivePrices(stockDoc, today)
                        : { cash: 0, installment: 0, promo: null };

                      return (
                        <div
                          key={comp.id}
                          className={`flex flex-col gap-1 pl-2 pr-1.5 py-1.5 rounded-lg border-l-4 border ${
                            reserved > 0
                              ? "bg-amber-100/80 border-amber-300 border-l-amber-500"
                              : own
                              ? "bg-gold-50/70 border-gold-200 border-l-gold-400"
                              : "bg-slate-50 border-slate-100 border-l-slate-200"
                          }`}
                        >
                          {/* O nome da loja ocupa a linha inteira, com a
                              quantidade ao lado. ANTES ele dividia a linha com a
                              quantidade E o botao: numa ficha de ~200px sobravam
                              uns 50px, e "CENTRAL AUTOCENTER" virava "Central …".
                              Sem `truncate` ele quebra em duas linhas em vez de
                              esconder o que identifica o dono do pneu. */}
                          <div className="flex items-start gap-1.5">
                            <span
                              title={own ? `${comp.name} — sua loja` : comp.name}
                              className={`flex-1 min-w-0 break-words leading-tight text-[11px] font-black uppercase tracking-wide ${
                                own ? "text-gold-800" : "text-slate-700"
                              }`}
                            >
                              {comp.name}
                            </span>

                            <div className="shrink-0 flex items-center gap-1">
                              {qty > 0 && (
                                <span className="bg-emerald-100 text-emerald-800 border border-emerald-200 px-1.5 py-0.5 rounded text-[10px] font-black whitespace-nowrap">
                                  {qty} un
                                </span>
                              )}
                              {reserved > 0 && (
                                <span
                                  title={`${reserved} un reservadas para clientes — presas no estoque até a loja confirmar ou recusar a reserva.`}
                                  className="inline-flex items-center gap-0.5 bg-amber-500 text-white border border-amber-600 px-1.5 py-0.5 rounded text-[10px] font-black whitespace-nowrap shadow-sm"
                                >
                                  <Lock size={9} className="stroke-[3px]" /> {reserved} reserv.
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Preco desta loja e a acao, dividindo a segunda
                              linha — que e larga porque o nome saiu dela. */}
                          <div className="flex items-center justify-between gap-1.5">
                            {promo ? (
                              // Promoção: o preço normal riscado ao lado do
                              // promocional, e até quando ele vale — é a frase
                              // que o vendedor repete para o cliente.
                              <span className="min-w-0 text-[10px] font-bold leading-tight">
                                <span className="flex flex-wrap items-center gap-x-1">
                                  <span className="inline-flex items-center gap-0.5 px-1 py-px rounded bg-rose-600 text-white text-[8px] font-black uppercase tracking-wider">
                                    <Tag size={8} className="stroke-[3px]" /> Promo
                                  </span>
                                  <span className="text-slate-400 line-through">{formatPrice(promo.normalCash)}</span>
                                  <span className="text-[11px] font-black text-rose-600">{formatPrice(cash)}</span>
                                </span>
                                <span className="block text-[9px] font-semibold text-slate-400">
                                  {installment !== cash && <>{formatPrice(installment)} a prazo · </>}
                                  <span className="text-rose-500 font-bold">{promoUntilLabel(promo.until, today).toLowerCase()}</span>
                                </span>
                              </span>
                            ) : cash > 0 ? (
                              <span className="min-w-0 truncate text-[10px] font-bold text-emerald-700">
                                {formatPrice(cash)}
                                {installment > 0 && installment !== cash && (
                                  <span className="font-semibold text-slate-400">
                                    {" "}· {formatPrice(installment)} a prazo
                                  </span>
                                )}
                              </span>
                            ) : (
                              <span className="text-[10px] text-slate-300">Sem preço</span>
                            )}

                            {fullyReserved && (
                              <span className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-200 text-amber-900 border border-amber-400 text-[9px] font-black uppercase tracking-wider">
                                Todo reservado
                              </span>
                            )}

                            {canReserve && qty > 0 && (
                              <button
                                type="button"
                                onClick={() => openReserveModal({
                                  item,
                                  companyId: comp.id,
                                  companyName: comp.name,
                                  sourceStockItemId: stockDoc.id,
                                  maxQty: qty,
                                  own
                                })}
                                title={
                                  own
                                    ? `Reservar este pneu para um cliente — ele fica preso na hora, e o dono de ${comp.name} confirma a baixa`
                                    : `Reservar este pneu de ${comp.name} — ele fica preso na hora, e vira transferência com o aval daquela loja e do administrador`
                                }
                                className={`shrink-0 inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-[10px] font-black transition-colors cursor-pointer ${
                                  own
                                    ? "bg-gold-600 text-white hover:bg-gold-700"
                                    : "bg-white text-slate-600 border border-slate-300 hover:bg-slate-100 hover:text-slate-900"
                                }`}
                              >
                                {own ? <ShoppingBag size={11} /> : <Send size={11} />}
                                {own ? "Reservar" : "Solicitar"}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Rodapé: o menor preço entre as lojas que têm o pneu.
                    Com filiais cobrando valores diferentes ele vira "a partir
                    de" — o preço exato de cada uma está na linha dela acima. */}
                {footer.cash > 0 && (
                  <div
                    className={`flex items-end justify-between gap-2 px-4 py-2.5 border-t rounded-b-2xl ${
                      footer.promo
                        ? "border-rose-100 bg-gradient-to-r from-rose-50 to-rose-100/40"
                        : "border-gold-100 bg-gradient-to-r from-gold-50/60 to-amber-50/40"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className={`text-[9px] font-bold uppercase tracking-wider leading-none ${footer.promo ? "text-rose-600" : "text-gold-700"}`}>
                        {footer.promo
                          ? (item.priceVaries ? "Promoção a partir de" : "Promoção à vista")
                          : (item.priceVaries ? "À vista a partir de" : "À Vista")}
                      </div>
                      <div className={`text-base font-black leading-none mt-1 truncate ${footer.promo ? "text-rose-600" : "text-emerald-700"}`}>
                        {footer.promo && (
                          <span className="mr-1 text-[10px] font-bold text-slate-400 line-through">{formatPrice(footer.promo.normalCash)}</span>
                        )}
                        {formatPrice(footer.cash)}
                      </div>
                    </div>

                    {footer.installment > 0 && (
                      <div className="text-right min-w-0">
                        <div className="text-[9px] font-bold uppercase text-slate-500 tracking-wider leading-none">
                          {item.priceVaries ? "A prazo a partir de" : "A Prazo"}
                        </div>
                        <div className="text-sm font-black text-slate-800 leading-none mt-1 truncate">
                          {formatPrice(footer.installment)}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
              );
            })}

            {filteredItems.length > visibleCount && (
              <div ref={loadMoreRef} className="col-span-full py-8 flex flex-col items-center justify-center gap-3">
                <p className="text-xs font-bold text-slate-500">
                  Mostrando {Math.min(visibleCount, filteredItems.length)} de {filteredItems.length} pneus
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setVisibleCount(c => Math.min(c + 48, filteredItems.length))}
                    className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-gold-400 font-extrabold text-xs uppercase tracking-wider rounded-xl shadow-sm transition-all cursor-pointer"
                  >
                    Carregar mais 48 pneus
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleCount(filteredItems.length)}
                    className="px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-bold text-xs uppercase tracking-wider rounded-xl shadow-sm transition-all cursor-pointer"
                  >
                    Mostrar todos ({filteredItems.length})
                  </button>
                </div>
              </div>
            )}

          </div>
        )}
      </div>

      {/* ============ RESERVA PARA CLIENTE ============ */}
      {/* O pedido nasce SOLICITADO e JÁ SEGURA o pneu: a mesma gravação que cria
          a reserva soma reservedQuantity no estoque. O que falta depois disso não
          é o bloqueio, é a decisão — e ela é diferente nos dois casos, por isso os
          dois avisos abaixo. */}
      {reserveTarget && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl p-6 max-w-md w-full shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 mb-4">
              <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
                {reserveTarget.own ? (
                  <><ShoppingBag size={18} className="text-gold-600" /> Reservar para cliente</>
                ) : (
                  <><Send size={18} className="text-slate-500" /> Solicitar a outra loja</>
                )}
              </h3>
              <button
                type="button"
                onClick={() => setReserveTarget(null)}
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mb-4 space-y-1 text-sm text-slate-600 bg-slate-50 border border-slate-100 rounded-2xl p-3">
              <p className="font-bold text-slate-900">
                {reserveTarget.item.brand} {reserveTarget.item.model}{" "}
                <span className="font-mono text-slate-500">({reserveTarget.item.size})</span>
              </p>
              <p className="text-xs">
                <strong>Loja:</strong> {reserveTarget.companyName}{" "}
                {reserveTarget.own ? (
                  <span className="text-gold-700 font-bold">(sua loja)</span>
                ) : (
                  <span className="text-slate-500 font-bold">(outra filial)</span>
                )}
              </p>
              <p className="text-xs"><strong>Livre agora:</strong> {reserveTarget.maxQty} un</p>
              {/* O preço é o DESTA loja — a mesma que o pedido vai para. É aqui
                  que a filial é escolhida, então é aqui que o número importa. */}
              {reservePrices && reservePrices.cash > 0 && (
                <p className="text-xs">
                  <strong>Preço em {reserveTarget.companyName}:</strong>{" "}
                  {reservePrices.promo && (
                    <span className="text-slate-400 line-through mr-1">{formatPrice(reservePrices.promo.normalCash)}</span>
                  )}
                  <span className={`font-black ${reservePrices.promo ? "text-rose-600" : "text-emerald-700"}`}>
                    {formatPrice(reservePrices.cash)}
                  </span>
                  <span className="text-slate-400"> à vista</span>
                  {reservePrices.installment !== reservePrices.cash && (
                    <>
                      {" · "}
                      <span className="font-black text-slate-700">{formatPrice(reservePrices.installment)}</span>
                      <span className="text-slate-400"> a prazo</span>
                    </>
                  )}
                  {reservePrices.promo && (
                    <span className="block mt-0.5 font-bold text-rose-600">
                      Preço de promoção — {promoUntilLabel(reservePrices.promo.until, today).toLowerCase()}.
                    </span>
                  )}
                </p>
              )}
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Quantidade</label>
                <input
                  type="number"
                  min={1}
                  max={reserveTarget.maxQty}
                  value={reserveQty}
                  onChange={(e) => { setReserveQty(parseInt(e.target.value) || 0); setReserveError(""); }}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-gold-400"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Nome do cliente</label>
                <input
                  type="text"
                  value={reserveCustomer}
                  onChange={(e) => { setReserveCustomer(e.target.value); setReserveError(""); }}
                  placeholder="Ex: João da Silva"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-gold-400"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                  Observação <span className="text-slate-400 normal-case font-semibold">(opcional)</span>
                </label>
                <input
                  type="text"
                  value={reserveNote}
                  onChange={(e) => setReserveNote(e.target.value)}
                  placeholder="Ex: troca marcada para sexta de manhã"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-gold-400"
                />
              </div>
            </div>

            {reserveTarget.own ? (
              <p className="mt-4 text-[11px] bg-gold-50 border border-gold-200 text-gold-800 rounded-xl p-2.5">
                O pneu fica <strong>reservado na hora</strong> e marcado como tal para todas as lojas —
                ninguém mais consegue vendê-lo. A <strong>baixa no estoque</strong> só acontece quando o
                dono de {reserveTarget.companyName} confirmar a reserva.
              </p>
            ) : (
              <p className="mt-4 text-[11px] bg-blue-50 border border-blue-200 text-blue-900 rounded-xl p-2.5">
                Este pneu é de <strong>outra filial</strong>. Ele também fica{" "}
                <strong>reservado na hora</strong>, mas como precisa vir para cá o pedido entra como{" "}
                <strong>transferência</strong>: depende do aval do dono de {reserveTarget.companyName}{" "}
                <em>e</em> do administrador. Qualquer um dos dois pode recusar.
              </p>
            )}

            {reserveError && (
              <p className="mt-3 text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-2.5">
                {reserveError}
              </p>
            )}

            <div className="flex justify-end gap-2 mt-6">
              <button
                type="button"
                onClick={() => setReserveTarget(null)}
                disabled={reserveLoading}
                className="px-4 py-2 border border-slate-200 rounded-xl text-slate-500 font-bold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={submitReserve}
                disabled={reserveLoading}
                className="px-4 py-2 bg-gold-600 text-white rounded-xl font-bold hover:bg-gold-700 disabled:opacity-50 cursor-pointer inline-flex items-center gap-2"
              >
                {reserveLoading && <Loader2 size={14} className="animate-spin" />}
                {reserveLoading
                  ? "Enviando..."
                  : reserveTarget.own
                  ? "Confirmar reserva"
                  : "Enviar solicitação"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============ SUGESTÃO DE COMPRA ============ */}
      {/* Não reserva, não trava saldo, não cria transferência: grava um recado
          endereçado ao dono de uma loja. O pneu nem existe no estoque — é
          justamente essa a informação. */}
      {suggestOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl p-6 max-w-lg w-full shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
                  <Lightbulb size={18} className="text-gold-600" /> Sugerir compra
                </h3>
                <p className="text-[11px] text-slate-500 font-semibold mt-0.5">
                  O pneu que o cliente pediu e a loja não tem.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSuggestOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-4">
              {/* A loja é o endereço do recado. Já vem na do vendedor; ele só
                  escolhe quando a credencial dele não tem loja fixa. */}
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Loja que recebe</label>
                <select
                  value={suggestCompanyId}
                  onChange={(e) => { setSuggestCompanyId(e.target.value); setSuggestError(""); }}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-gold-400 text-sm font-semibold text-slate-800 bg-white cursor-pointer"
                >
                  <option value="">Selecione a loja...</option>
                  <option value="ALL">Todas as Lojas (Geral)</option>
                  {companies.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name}{isOwnStore(c.id) ? " (sua loja)" : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                  Medida <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={suggestSize}
                  onChange={(e) => { setSuggestSize(e.target.value); setSuggestError(""); }}
                  placeholder="Ex: 205/55 R16"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-gold-400 font-mono font-bold"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                    Marca <span className="text-slate-400 normal-case font-semibold">(opcional)</span>
                  </label>
                  <input
                    type="text"
                    value={suggestBrand}
                    onChange={(e) => setSuggestBrand(e.target.value)}
                    placeholder="Ex: Pirelli"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-gold-400"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                    Modelo <span className="text-slate-400 normal-case font-semibold">(opcional)</span>
                  </label>
                  <input
                    type="text"
                    value={suggestModel}
                    onChange={(e) => setSuggestModel(e.target.value)}
                    placeholder="Ex: Cinturato P7"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-gold-400"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Quantidade que o cliente queria</label>
                <div className="flex items-center gap-2">
                  {[1, 2, 4].map(n => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => { setSuggestQty(n); setSuggestError(""); }}
                      className={`px-3.5 py-2 rounded-xl text-xs font-black border transition-all cursor-pointer ${
                        suggestQty === n
                          ? "bg-slate-900 text-gold-400 border-slate-900"
                          : "bg-white text-slate-500 border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      {n} un
                    </button>
                  ))}
                  <input
                    type="number"
                    min={1}
                    value={suggestQty}
                    onChange={(e) => { setSuggestQty(parseInt(e.target.value) || 0); setSuggestError(""); }}
                    className="w-20 px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-gold-400 text-sm font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                    Cliente <span className="text-slate-400 normal-case font-semibold">(opcional)</span>
                  </label>
                  <input
                    type="text"
                    value={suggestCustomer}
                    onChange={(e) => setSuggestCustomer(e.target.value)}
                    placeholder="Ex: João da Silva"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-gold-400"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                    Contato <span className="text-slate-400 normal-case font-semibold">(opcional)</span>
                  </label>
                  <input
                    type="text"
                    value={suggestContact}
                    onChange={(e) => setSuggestContact(e.target.value)}
                    placeholder="Ex: (75) 99999-0000"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-gold-400"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                  Observação <span className="text-slate-400 normal-case font-semibold">(opcional)</span>
                </label>
                <textarea
                  value={suggestNote}
                  onChange={(e) => setSuggestNote(e.target.value)}
                  rows={2}
                  placeholder="Ex: cliente leva os 4 se tiver até sexta; aceita outra marca na mesma medida"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-gold-400 resize-none"
                />
              </div>
            </div>

            <p className="mt-4 text-[11px] bg-slate-50 border border-slate-200 text-slate-600 rounded-xl p-2.5">
              Isto <strong>não reserva pneu nenhum</strong> — é um recado de compra. Ele aparece na aba{" "}
              <strong>Sugestões</strong> do dono da loja com o seu nome, e você acompanha o desfecho aqui embaixo.
            </p>

            {suggestError && (
              <p className="mt-3 text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-2.5">
                {suggestError}
              </p>
            )}

            <div className="flex justify-end gap-2 mt-5">
              <button
                type="button"
                onClick={() => setSuggestOpen(false)}
                disabled={suggestLoading}
                className="px-4 py-2 border border-slate-200 rounded-xl text-slate-500 font-bold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={submitSuggestion}
                disabled={suggestLoading}
                className="px-4 py-2 bg-gold-600 text-white rounded-xl font-bold hover:bg-gold-700 disabled:opacity-50 cursor-pointer inline-flex items-center gap-2"
              >
                {suggestLoading ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                {suggestLoading ? "Enviando..." : "Enviar sugestão"}
              </button>
            </div>

            {/* ── O que eu já mandei ────────────────────────────────
                Fecha o ciclo para o vendedor: sem isto ele não sabe se o dono
                leu, e o cliente que ligar de volta ouve "vou verificar". */}
            <div className="mt-6 pt-5 border-t border-slate-100">
              <h4 className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">
                Minhas sugestões enviadas
              </h4>
              {mySuggestionsLoading ? (
                <div className="flex items-center gap-2 text-xs text-slate-400 font-semibold">
                  <Loader2 size={13} className="animate-spin" /> Carregando...
                </div>
              ) : mySuggestions.length === 0 ? (
                <p className="text-xs text-slate-400 font-semibold">
                  Você ainda não enviou nenhuma sugestão.
                </p>
              ) : (
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {mySuggestions.slice(0, 20).map(sug => (
                    <div
                      key={sug.id}
                      className="border border-slate-200 rounded-xl px-3 py-2 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-black text-slate-800 font-mono truncate">
                          {sug.size}
                          <span className="font-sans font-bold text-slate-500 ml-1.5">
                            {sug.quantity} un
                          </span>
                        </p>
                        <p className="text-[10px] text-slate-400 font-semibold truncate">
                          {sug.companyName} · {formatDate(sug.createdAt)}
                        </p>
                        {sug.resolutionNote && (
                          <p className="text-[11px] text-emerald-800 font-bold mt-1">“{sug.resolutionNote}”</p>
                        )}
                      </div>
                      <span
                        className={`shrink-0 px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider border inline-flex items-center gap-1 ${
                          sug.status === "ATENDIDA"
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : sug.status === "ARQUIVADA"
                            ? "bg-slate-100 text-slate-500 border-slate-200"
                            : "bg-gold-50 text-gold-800 border-gold-200"
                        }`}
                      >
                        {sug.status === "ATENDIDA" ? (
                          <><Check size={9} /> Atendida</>
                        ) : sug.status === "ARQUIVADA" ? (
                          <><Archive size={9} /> Arquivada</>
                        ) : (
                          "Em aberto"
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Confirmação da sugestão enviada */}
      {suggestDone && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl p-6 max-w-sm w-full shadow-2xl text-center max-h-[90vh] overflow-y-auto">
            <div className="mx-auto mb-3 h-12 w-12 rounded-full bg-gold-50 border border-gold-200 flex items-center justify-center">
              <Lightbulb size={22} className="text-gold-600" />
            </div>
            <h3 className="text-base font-black text-slate-900 mb-2">Sugestão enviada</h3>
            <p className="text-sm text-slate-600">{suggestDone}</p>
            <button
              type="button"
              onClick={() => setSuggestDone("")}
              className="mt-5 w-full px-4 py-2 bg-slate-900 text-white rounded-xl font-bold hover:bg-slate-800 cursor-pointer"
            >
              Entendi
            </button>
          </div>
        </div>
      )}

      {/* Confirmação da reserva enviada */}
      {reserveDone && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl p-6 max-w-sm w-full shadow-2xl text-center max-h-[90vh] overflow-y-auto">
            <div className="mx-auto mb-3 h-12 w-12 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center">
              <ShoppingBag size={22} className="text-emerald-600" />
            </div>
            <h3 className="text-base font-black text-slate-900 mb-2">Pedido enviado</h3>
            <p className="text-sm text-slate-600">{reserveDone}</p>
            <button
              type="button"
              onClick={() => setReserveDone("")}
              className="mt-5 w-full px-4 py-2 bg-slate-900 text-white rounded-xl font-bold hover:bg-slate-800 cursor-pointer"
            >
              Entendi
            </button>
          </div>
        </div>
      )}

      {photoItem && <ProductPhotosModal item={photoItem} onClose={() => setPhotoItemId(null)} />}

      {/* Ficha do pneu: tudo de um pneu numa janela só. Aqui é catálogo de
          venda — o custo fica nas telas internas (Estoque Unificado e
          Cadastros), onde ele chega pelo lugar protegido. */}
      {detailSku && (() => {
        const detailItem = consolidatedItems.find(i => i.sku === detailSku);
        if (!detailItem) return null;
        return (
          <TireDetail
            docs={Object.values(detailItem.docs)}
            // Logado: a ficha parte da loja de quem vê; na consulta, da mais barata.
            focusDocId={(user?.companyId && detailItem.docs[user.companyId]?.id) || detailItem.cheapestDoc?.id}
            companies={companies}
            viewer={user || null}
            showCost={false}
            movements={user ? movements : []}
            onClose={() => setDetailSku(null)}
          />
        );
      })()}

    </div>
  );
}
