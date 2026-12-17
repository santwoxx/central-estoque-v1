import React, { useState, useEffect, useMemo, useRef, lazy, Suspense } from "react";
import { onAuthStateChanged, signOut } from "firebase/auth";

// Hook into console to capture logs for error reporting
const consoleLogs: string[] = [];
const originalLog = console.log;
const originalError = console.error;
const originalWarn = console.warn;

console.log = (...args) => {
  const msg = args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ');
  consoleLogs.push(`[LOG] ${msg}`);
  if (consoleLogs.length > 40) consoleLogs.shift();
  originalLog.apply(console, args);
};
console.error = (...args) => {
  const msg = args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ');
  consoleLogs.push(`[ERROR] ${msg}`);
  if (consoleLogs.length > 40) consoleLogs.shift();
  originalError.apply(console, args);
};
console.warn = (...args) => {
  const msg = args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ');
  consoleLogs.push(`[WARN] ${msg}`);
  if (consoleLogs.length > 40) consoleLogs.shift();
  originalWarn.apply(console, args);
};

(window as any).getConsoleLogs = () => consoleLogs;
import {
  collection,
  query,
  where,
  onSnapshot,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  runTransaction,
  serverTimestamp,
  writeBatch,
  limit,
  orderBy,
  Timestamp
} from "firebase/firestore";
import { db } from "./firebase";
import { auth } from "./firebaseAuth";
import {
  StockItem,
  MovementLog,
  UserProfile,
  UserRole,
  Company,
  TransferOrder,
  SaleDetails,
  AppNotification,
  StockFlowPayload,
  StockFlowResult,
  StockFlowResultItem,
  StockFlowItemInput,
  SignatureMethod,
  TransferStatus,
  TransferRequestKind,
  TransferSyncResult,
  Suggestion,
  SuggestionStatus,
  StockExitRequest,
  StockExitPayload,
  StockExitResult,
  StockExitItem,
  StockExitOrigin,
  RestoreResult,
  RestorePreviewItem,
  ErpStockFile,
  ErpSyncResult
} from "./types";
import { CLIENTE_COMPANY_ID, canReviewStockExit, isCrossStoreReservation, isCustomerReservation, isReservationOrder } from "./types";
import { availableQuantity, formatBRL, formatDate, isLowStock, mapMovementDoc, mapStockDoc, mapSuggestionDoc, reservedQuantityOf, saleCashPrice, suggestionTime, toMillis } from "./utils";
import {
  collectActivityAfterReport,
  erpReportMillis,
  isErpSyncWrite,
  planErpSync,
  summarizeErpSync,
  toErpLiveDoc
} from "./utils/erpSync";
import { useAppNotifications } from "./hooks/useAppNotifications";
import { deleteProductPhotosDoc } from "./utils/productPhotos";
import { warrantyCaseId, warrantyProtocolKey, warrantyStatusOf } from "./utils/occurrences";

// Campos de avaria/garantia aparados e só os preenchidos: um movimento
// comum não ganha sete campos vazios, e um de garantia carrega o grupo
// inteiro do payload da tela até o documento (utils/occurrences.ts).
function occurrenceFieldsOf(src: {
  damageType?: string; damageDisposition?: string; damageResponsible?: string;
  warrantyProtocol?: string; warrantySupplier?: string; warrantyStatus?: string; warrantyOutcome?: string;
} | null | undefined): {
  damageType?: string; damageDisposition?: string; damageResponsible?: string;
  warrantyProtocol?: string; warrantySupplier?: string; warrantyStatus?: string; warrantyOutcome?: string;
} {
  const out: {
    damageType?: string; damageDisposition?: string; damageResponsible?: string;
    warrantyProtocol?: string; warrantySupplier?: string; warrantyStatus?: string; warrantyOutcome?: string;
  } = {};
  const put = (key: keyof typeof out, value?: string) => {
    const trimmed = (value || "").trim();
    if (trimmed) out[key] = trimmed;
  };
  put("damageType", src?.damageType);
  put("damageDisposition", src?.damageDisposition);
  put("damageResponsible", src?.damageResponsible);
  put("warrantyProtocol", src?.warrantyProtocol);
  put("warrantySupplier", src?.warrantySupplier);
  put("warrantyStatus", src?.warrantyStatus);
  put("warrantyOutcome", src?.warrantyOutcome);
  return out;
}

// Components
// AuthScreen is needed immediately on first paint (logged-out users see nothing else),
// so it stays a static import. Every tab below is only ever rendered one at a time behind
// activeTab, so each is code-split into its own chunk and fetched on first visit to that
// tab — keeps the initial bundle small for users who never open that tab.
import AuthScreen from "./components/AuthScreen";
// Catálogo dos vendedores (aba "catalogo"). A mesma tela, sem login, é a
// consulta pública — essa rota é resolvida em main.tsx.
const PublicStock = lazy(() => import("./components/PublicStock"));
const PDFImporter = lazy(() => import("./components/PDFImporter"));
const StockTable = lazy(() => import("./components/StockTable"));
const MovementReports = lazy(() => import("./components/MovementReports"));
const ReportsCenter = lazy(() => import("./components/ReportsCenter"));
const UsersAdmin = lazy(() => import("./components/UsersAdmin"));
const UnifiedStock = lazy(() => import("./components/UnifiedStock"));
// Assistente de IA local: tela própria no menu (abaixo do Painel) e também
// aba dentro do Estoque Unificado.
const AssistantChat = lazy(() => import("./components/AssistantChat"));
const DashboardAnalytics = lazy(() => import("./components/DashboardAnalytics"));
const HowToUse = lazy(() => import("./components/HowToUse"));
const TransferOrders = lazy(() => import("./components/TransferOrders"));
const Reservations = lazy(() => import("./components/Reservations"));
const Suggestions = lazy(() => import("./components/Suggestions"));
const PriceComparison = lazy(() => import("./components/PriceComparison"));
const SizeHistory = lazy(() => import("./components/SizeHistory"));
const StockFlow = lazy(() => import("./components/StockFlow"));
const ExitApprovals = lazy(() => import("./components/ExitApprovals"));
import NotificationBell, { NotificationToast } from "./components/NotificationBell";
import ErrorBoundary from "./components/ErrorBoundary";

// Icons
import {
  LogOut,
  Warehouse,
  Layers,
  Scale,
  Ruler,
  FileUp,
  Activity,
  User,
  ShieldCheck,
  TrendingUp,
  PackageCheck,
  PackageOpen,
  Users,
  Key,
  X,
  Loader2,
  BookOpen,
  ArrowLeftRight,
  ArrowDownUp,
  ShoppingBag,
  DollarSign,
  Search,
  Lightbulb,
  PanelLeftClose,
  PanelLeftOpen,
  FileText,
  Sparkles
} from "lucide-react";
import SidebarNav, { NAV_TAB_GROUP, type NavGroupId } from "./components/SidebarNav";
import { findTransferSource, missingTransferFields, needsTransferRepair, transferredFields } from "./utils/transferValues";
import { inLineScope, lineScopeShort, normalizeLineScope, setActiveLineScope, type LineScope } from "./utils/lineScope";
import { sanitizePayments } from "./utils/calculationAssumptions";
import {
  deletePrivateCosts,
  holdAfterFailure,
  isCostStaff,
  movePublicCosts,
  nextMoveChunk,
  PRIVATE_COSTS_COLLECTION,
  publicCostEntryOf,
  subscribePrivateCosts,
  withPrivateCosts,
  type PrivateCostsStatus,
  type PublicCostEntry
} from "./utils/privateCosts";
import {
  buildFullBackup,
  describeCounts,
  downloadJson,
  fullBackupFileName,
  isWeeklyBackupDue,
  lastFullBackupAt,
  markFullBackup,
  restoreFullBackupMark,
  WEEKLY_MOVEMENTS_DAYS
} from "./utils/fullBackup";


// Quantos registros de movimentacao ficam em memoria. 400 (e nao 150) porque o
// modulo de Entrada e Saida reagrupa esses mesmos documentos por operationId:
// uma unica operacao com 10 pneus consome 10 registros, entao uma janela curta
// apagaria o historico do dia rapido demais.
// Quantos movimentos o listener ao vivo carrega de uma vez. NAO e o tamanho do
// historico — e o tamanho da JANELA. O historico inteiro num listener ao vivo
// custaria uma leitura por documento a cada reconexao, e numa loja movimentada
// isso e a maior fonte de leitura paga do projeto.
//
// O problema nunca foi o limite, foi ele ser INVISIVEL: a tela mostrava 400
// registros sem dizer que havia mais, e um relatorio montado em cima disso
// perdia movimento sem ninguem perceber. Agora a janela cresce sob demanda
// (`movementsLimit`) e a tela avisa quando esta cortando (`movementsTruncated`).
const MOVEMENTS_WINDOW = 400;

// De quanto em quanto a janela cresce quando alguem pede "carregar mais".
const MOVEMENTS_STEP = 800;

// Janela dos pedidos de baixa: quantos pedidos JA DECIDIDOS carregar de uma vez.
// Os PENDENTES nao usam janela — sao a fila de trabalho, ela drena, e esconder
// um pedido esperando decisao seria esconder um pneu preso.
const EXITS_WINDOW = 300;

// Caixa de entrada de sugestoes. Mesma ideia: ela so cresce, e o que importa
// sao as recentes em aberto.
const SUGGESTIONS_WINDOW = 300;

// Helper: maps a raw Firestore transfer document into a typed TransferOrder
function mapTransferDoc(docSnap: any): TransferOrder {
  const data = docSnap.data() || {};
  return {
    id: docSnap.id,
    items: data.items || [],
    sourceCompanyId: data.sourceCompanyId || "",
    sourceCompanyName: data.sourceCompanyName || "",
    destinationCompanyId: data.destinationCompanyId || "",
    destinationCompanyName: data.destinationCompanyName || "",
    reason: data.reason || "",
    status: data.status || "PENDENTE",
    scheduledFor: data.scheduledFor || null,
    // Pedidos criados antes do fluxo de solicitacao nao tem requestKind: sao envios.
    requestKind: data.requestKind || "ENVIO",
    reservation: data.reservation || null,
    // Campos da reserva de cliente. Sem eles o App lia `undefined` em toda
    // decisao que depende de QUEM pediu: `isCrossStoreRequest` dava sempre falso
    // (nao dava para distinguir vendedor da casa de vendedor de outra filial) e
    // o nome do cliente nunca chegava na tela, virando sempre "o cliente".
    customerName: data.customerName || "",
    requestedByCompanyId: data.requestedByCompanyId || "",
    requestedByCompanyName: data.requestedByCompanyName || "",
    saleCompletedByUid: data.saleCompletedByUid || "",
    saleCompletedByName: data.saleCompletedByName || "",
    saleCompletedAt: data.saleCompletedAt,
    approvedByUid: data.approvedByUid || "",
    approvedByName: data.approvedByName || "",
    approvedAt: data.approvedAt,
    // Avais separados da reserva de vendedor. Sem estas linhas a aba Reservas
    // nunca saberia qual das duas confirmacoes ja chegou.
    sourceApprovedByUid: data.sourceApprovedByUid || "",
    sourceApprovedByName: data.sourceApprovedByName || "",
    sourceApprovedAt: data.sourceApprovedAt,
    adminApprovedByUid: data.adminApprovedByUid || "",
    adminApprovedByName: data.adminApprovedByName || "",
    adminApprovedAt: data.adminApprovedAt,
    rejectedByUid: data.rejectedByUid || "",
    rejectedByName: data.rejectedByName || "",
    rejectedAt: data.rejectedAt,
    rejectReason: data.rejectReason || "",
    requestedByUid: data.requestedByUid || "",
    requestedByEmail: data.requestedByEmail || "",
    requestedByName: data.requestedByName || "",
    requestedAt: data.requestedAt,
    delivery: data.delivery || null,
    receipt: data.receipt || null,
    // Assinaturas do fluxo de 4 vias (remetente + motorista na saida, motorista +
    // recebedor na chegada). Sem estas duas linhas a tela caia sempre no rotulo
    // "(Legado)" e o comprovante impresso perdia as assinaturas do motorista.
    dispatch: data.dispatch || null,
    arrival: data.arrival || null,
    cancelledByUid: data.cancelledByUid || "",
    cancelledByName: data.cancelledByName || "",
    cancelledAt: data.cancelledAt,
    cancelReason: data.cancelReason || "",
    createdAt: data.createdAt,
    updatedAt: data.updatedAt
  };
}

// ─────────────────────────────────────────────────────────────────
// De onde vem o papel de quem entrou
//
// UMA função só, usada pelos DOIS caminhos que abrem sessão: o login
// (`onAuthSuccess`) e a volta de uma sessão já existente (`onAuthStateChanged`,
// a cada F5). Antes cada um resolvia o papel do seu jeito — o login usava a
// credencial que ele mesmo casou no cliente, e o reload usava um JSON do
// `localStorage`. Editar esse JSON pelo console promovia a interface a
// administrador.
//
// Agora os dois leem `users/{uid}` do SERVIDOR. Esse documento não é escolha do
// cliente: a regra de escrita exige que o papel e a empresa batam com os de uma
// credencial que existe de verdade (o login manda o `credentialId` que usou, e a
// regra confere no servidor).
//
// Não trava ninguém do lado de fora: as próprias regras do Firestore leem
// `users/{uid}` para decidir tudo (isAdmin, isVendedor, isAlimentador). Uma
// sessão sem esse documento já não escrevia nada — exigir o documento não tira
// acesso de quem tinha.
// ─────────────────────────────────────────────────────────────────

// Contas de administração reconhecidas pelo e-mail do token do Firebase, que vem
// assinado e o cliente não forja. Mesma lista de `isAdminEmail()` nas regras, e é
// o que sustenta as credenciais de emergência, que não existem no banco.
const ADMIN_EMAILS = [
  "brisasofc@gmail.com",
  "natandsantosmarinho10@gmail.com",
  "isaacbomfim.te@gmail.com",
  "isaacbomfim.00@gmail.com"
];

type SessionUser = {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  companyId?: string;
  companyName?: string;
  credentialId?: string;
  // Linha de atuação (utils/lineScope.ts). Vem da credencial, como papel e loja.
  lineScope?: LineScope;
};

async function resolveSessionProfile(firebaseUser: {
  uid: string;
  email: string | null;
  displayName: string | null;
}): Promise<SessionUser | null> {
  const targetEmail = (firebaseUser.email || "").toLowerCase().trim();
  const isAdminEmail = ADMIN_EMAILS.includes(targetEmail);

  // `getDocFromServer` de propósito: o cache offline do Firestore mora no
  // navegador, e um cache adulterado devolveria a mesma mentira que o
  // localStorage devolvia. Se a rede falhar, cai para o cache — sem isso o
  // sistema pararia de abrir offline, que é um modo de uso real aqui — e a
  // sessão segue com o que foi validado da última vez.
  let profile: any = null;
  try {
    const snap = await getDocFromServer(doc(db, "users", firebaseUser.uid));
    if (snap.exists()) profile = snap.data();
  } catch {
    try {
      const cached = await getDoc(doc(db, "users", firebaseUser.uid));
      if (cached.exists()) profile = cached.data();
    } catch {
      profile = null;
    }
  }

  // ── A credencial manda; users/{uid} e so a copia que o servidor le ──
  //
  // O papel e a empresa da sessao vivem em users/{uid} — e e esse documento que
  // as regras do Firestore consultam para decidir TUDO (isAdmin, isAlimentador,
  // isVendedor). Mas quem muda o acesso de alguem nao mexe nele: mexe na
  // credencial, em custom_credentials. E users/{uid} so era reescrito no login.
  //
  // O resultado era uma promocao que nao valia: "coloquei fulano como admin",
  // fulano continuava logado, a tela dele continuava mostrando os botoes da
  // loja antiga e o banco recusava a gravacao com "sem permissao" — porque para
  // o servidor ele ainda era o dono de uma loja so. A unica saida era sair e
  // entrar de novo, e ninguem adivinha isso olhando o erro.
  //
  // Agora toda abertura de sessao reconfere a credencial e reescreve o perfil
  // quando ele ficou para tras. As regras aceitam essa reescrita justamente
  // porque ela copia a credencial (users/{uid}: role e companyId tem que ser
  // identicos aos da credencial apontada por credentialId).
  const credentialId = String(profile?.credentialId || "");
  // Linha de atuação lida da credencial (a fonte). Sem rede, vale a cópia em
  // users/{uid}. Não é trava de acesso — ver utils/lineScope.ts.
  let credLineScope: LineScope | null = null;
  if (credentialId) {
    try {
      const credSnap = await getDocFromServer(doc(db, "custom_credentials", credentialId));
      if (credSnap.exists()) {
        const cred: any = credSnap.data();
        credLineScope = normalizeLineScope(cred.lineScope);
        const fromCred = {
          role: cred.role || "user",
          displayName: cred.displayName || profile.displayName || "",
          companyId: cred.companyId || "",
          companyName: cred.companyName || "",
          lineScope: credLineScope
        };
        const changed =
          fromCred.role !== (profile.role || "") ||
          fromCred.companyId !== (profile.companyId || "") ||
          fromCred.companyName !== (profile.companyName || "") ||
          fromCred.displayName !== (profile.displayName || "") ||
          fromCred.lineScope !== normalizeLineScope(profile.lineScope);

        if (changed) {
          const synced = { ...profile, ...fromCred, credentialId, updatedAt: new Date() };
          await setDoc(doc(db, "users", firebaseUser.uid), synced);
          profile = synced;
          console.log(
            `Acesso atualizado pela credencial: ${fromCred.role} • ` +
            `${fromCred.companyName || "todas as empresas"}`
          );
        }
      }
    } catch (err) {
      // Sem rede, credencial apagada ou regra recusando a copia: a sessao segue
      // com o ultimo perfil validado. Isto aqui nunca pode derrubar o login —
      // seria trocar um acesso desatualizado por acesso nenhum.
      console.warn("Nao foi possivel reconferir a credencial da sessao:", err);
    }
  }

  if (!profile && !isAdminEmail) return null;

  // `role` legado: contas antigas foram gravadas como "user".
  let role: UserRole = (profile?.role === "user" ? "alimentador" : profile?.role) || "alimentador";
  if (isAdminEmail) role = "admin";

  return {
    uid: firebaseUser.uid,
    email: firebaseUser.email || profile?.email || "",
    displayName: profile?.displayName || firebaseUser.displayName || "Usuário comum",
    role,
    companyId: profile?.companyId || "",
    companyName: profile?.companyName || "",
    credentialId: profile?.credentialId || "",
    // Administrador por e-mail não tem credencial: vê todas as linhas.
    lineScope: credLineScope ?? normalizeLineScope(profile?.lineScope)
  };
}


export default function App() {
  // As rotas públicas (/consulta e /assinar) são decididas em main.tsx, antes
  // de este arquivo ser baixado — o App só é carregado para o sistema com login.
  const [user, setUser] = useState<{ uid: string; email: string; displayName: string; role: UserRole; companyId?: string; companyName?: string; credentialId?: string; lineScope?: LineScope } | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [kpiCompanyId, setKpiCompanyId] = useState<string>("ALL");
  
  // Data State
  // `rawStock` é o que vem do Firestore; `stock` é ele com o custo guardado
  // fora do catálogo público (utils/privateCosts.ts). As telas usam `stock`.
  const [rawStock, setStock] = useState<StockItem[]>([]);
  const [privateCostsState, setPrivateCosts] = useState(() => new Map());
  const privateCosts: Map<string, number> = privateCostsState;
  const [privateCostsStatusState, setPrivateCostsStatus] = useState("off");
  const privateCostsStatus: PrivateCostsStatus = privateCostsStatusState;
  // Produtos que ainda têm o campo costPrice no documento público.
  const [publicCostEntriesState, setPublicCostEntries] = useState([]);
  const publicCostEntries: PublicCostEntry[] = publicCostEntriesState;
  const stock: StockItem[] = useMemo(() => withPrivateCosts(rawStock, privateCosts), [rawStock, privateCosts]);
  const [movements, setMovements] = useState<MovementLog[]>([]);
  // Tamanho atual da janela de historico e se ela esta cortando algo. Ver
  // MOVEMENTS_WINDOW no topo do arquivo.
  const [movementsLimit, setMovementsLimit] = useState(MOVEMENTS_WINDOW);
  const [movementsTruncated, setMovementsTruncated] = useState(false);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [loadingData, setLoadingData] = useState(false);

  // ── Linha de atuação do usuário (utils/lineScope.ts) ────────────────
  // Quem atua numa linha só — a loja de carga, por exemplo — vê só ela em todas
  // as telas. As AÇÕES (vender, transferir, sincronizar) continuam usando o
  // `stock` inteiro; daqui saem só as listas que as telas mostram.
  const lineScope: LineScope = normalizeLineScope(user?.lineScope);
  // As abas de linha guardadas no aparelho leem isto ao abrir (ProductLineTabs).
  setActiveLineScope(lineScope);
  const stockById: Map<string, StockItem> = useMemo(() => new Map(stock.map(item => [item.id, item])), [stock]);
  // Um item de movimento/pedido está na linha de quem vê? Pelo PRODUTO (que pode
  // ter a linha escolhida na ficha); sem o produto, pela medida do próprio item.
  const refInScope = (
    stockItemId: string | undefined,
    fallback: { size?: string; brand?: string; model?: string; description?: string }
  ) => !lineScope || inLineScope((stockItemId && stockById.get(stockItemId)) || fallback, lineScope);
  const visibleStock: StockItem[] = useMemo(
    () => (lineScope ? stock.filter(item => inLineScope(item, lineScope)) : stock),
    [stock, lineScope]
  );
  const visibleMovements: MovementLog[] = useMemo(
    () => (lineScope ? movements.filter(m => refInScope(m.stockItemId, m)) : movements),
    [movements, lineScope, stockById]
  );
  // A mesma regra para as telas que buscam movimentos por conta própria no
  // banco (Histórico por medida). Estável entre renderizações: só muda quando
  // a linha ou o estoque mudam.
  const movementInScope = useMemo(
    () => (m: MovementLog) =>
      !lineScope || inLineScope((m.stockItemId && stockById.get(m.stockItemId)) || m, lineScope),
    [lineScope, stockById]
  );

  // Inter-company Transfer Orders State (raw per-query arrays, merged below)
  const [transfersAsSource, setTransfersAsSource] = useState<TransferOrder[]>([]);
  const [transfersAsDestination, setTransfersAsDestination] = useState<TransferOrder[]>([]);
  // Reservas abertas por vendedores DESTA loja num pneu de outra filial. Enquanto
  // estão em análise, nem a origem nem o destino são a loja do vendedor, então
  // elas não caem em nenhuma das duas consultas acima — sem esta terceira, o dono
  // não veria na aba Reservas o pedido que o próprio vendedor dele abriu.
  const [transfersAsRequester, setTransfersAsRequester] = useState<TransferOrder[]>([]);
  // True once every attached transfer listener has delivered its first snapshot.
  // Gates the notification center's diffing so login doesn't replay transfer
  // history as a flood of "new transfer" alerts — see useAppNotifications.
  const [transfersReady, setTransfersReady] = useState(false);

  // Sugestões de compra vindas do balcão (o pneu que o cliente pediu e a loja
  // não tinha). Coleção própria, sem relação com estoque ou transferência: é a
  // caixa de entrada do dono da loja. O vendedor NÃO recebe este feed — ele só
  // escreve, e acompanha o que mandou dentro do próprio catálogo.
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);

  // Fila de aprovação de baixa. Todo mundo que opera estoque tem uma: o dono e o
  // administrador veem o que precisa de decisão; quem pede acompanha o próprio
  // pedido até ele ser liberado ou recusado. Duas consultas, unidas em
  // `stockExits` mais abaixo.
  const [exitsQueue, setExitsQueue] = useState<StockExitRequest[]>([]);
  const [exitsMine, setExitsMine] = useState<StockExitRequest[]>([]);
  // Só depois que TODOS os listeners da fila entregarem o primeiro snapshot é
  // que o sino pode comparar estados. Sem isso, entrar no sistema com dez
  // pedidos pendentes geraria dez avisos de "novo pedido" para coisa antiga.
  const [exitsHistory, setExitsHistory] = useState<StockExitRequest[]>([]);
  const [stockExitsReady, setStockExitsReady] = useState(false);

  // Support and Error Report State
  const [showReportModal, setShowReportModal] = useState(false);
  const [errorComment, setErrorComment] = useState("");
  const [sendLogs, setSendLogs] = useState(true);

  // Change Password Modal state
  const [showChangePasswordModal, setShowChangePasswordModal] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [changePasswordLoading, setChangePasswordLoading] = useState(false);
  const [changePasswordError, setChangePasswordError] = useState("");

  // Active Tab/View state
  const [activeTab, setActiveTab] = useState<"inventory" | "unified" | "analytics" | "assistant" | "stock-flow" | "pdf-import" | "reports" | "relatorios" | "transfers" | "reservations" | "users-admin" | "how-to-use" | "catalogo" | "suggestions" | "price-comparison" | "size-history" | "exit-approvals">("analytics");

  // ── Menu lateral recolhido ──────────────────────────────────────────
  // Recolhido, o menu vira uma coluna só de ícones (72px) e devolve a largura
  // para as planilhas, que são as telas que mais precisam dela. Entre 768 e
  // 1023px (tablet) ele já é sempre só de ícones; a partir de 1024px a pessoa
  // escolhe, e a escolha fica guardada no aparelho.
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("cs.sidebarCollapsed") === "1";
    } catch {
      return false;
    }
  });
  const toggleSidebar = () =>
    setSidebarCollapsed(prev => {
      const next = !prev;
      try {
        localStorage.setItem("cs.sidebarCollapsed", next ? "1" : "0");
      } catch {
        // Navegador sem armazenamento: vale só para esta sessão.
      }
      return next;
    });

  // Grupo aberto no menu lateral: um por vez (acordeão), e sempre o da tela
  // aberta — quem chega numa tela por uma notificação vê onde ela fica.
  const [openNavGroup, setOpenNavGroup] = useState<NavGroupId | null>(() => NAV_TAB_GROUP[activeTab] ?? null);
  useEffect(() => {
    const group = NAV_TAB_GROUP[activeTab];
    if (group) setOpenNavGroup(group);
  }, [activeTab]);

  // Barra de baixo do celular: são mais abas do que cabem na tela, e a aba
  // aberta podia ficar escondida fora da área visível. Ao trocar de aba, a
  // barra rola sozinha até deixá-la no meio.
  const mobileNavRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const bar = mobileNavRef.current;
    const active = bar?.querySelector<HTMLElement>('[data-active="true"]');
    if (!bar || !active) return;
    const left = active.offsetLeft - (bar.clientWidth - active.offsetWidth) / 2;
    bar.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
  }, [activeTab]);

  // Authentication Status listener. O papel NAO sai mais do localStorage —
  // ver resolveSessionProfile acima.
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (firebaseUser) {
        try {
          const secAuthKey = `sec_auth_${firebaseUser.uid}`;
          const isSecAuthed = sessionStorage.getItem(secAuthKey) === "true" || localStorage.getItem(secAuthKey) === "true";

          if (!isSecAuthed) {
            setUser(null);
            setAuthLoading(false);
            return;
          }

          const resolved = await resolveSessionProfile(firebaseUser);

          if (!resolved) {
            // Sem perfil no servidor nao ha papel que se possa provar — e uma
            // sessao assim nao escreve nada mesmo, porque as regras do Firestore
            // leem este documento para autorizar. Melhor dizer isso agora do que
            // deixar a pessoa clicando em botoes que so devolvem erro.
            console.error("Perfil do usuário não encontrado no servidor:", firebaseUser.uid);
            sessionStorage.removeItem(secAuthKey);
            localStorage.removeItem(secAuthKey);
            setUser(null);
            setAuthLoading(false);
            await signOut(auth).catch(() => {});
            alert(
              "Não foi possível confirmar seu perfil de acesso no servidor. " +
              "Entre novamente — se o problema continuar, peça para o administrador " +
              "recadastrar sua credencial."
            );
            return;
          }

          setUser(resolved);
          setActiveTab(resolved.role === "vendedor" ? "catalogo" : "unified");
        } catch (profileError) {
          console.error("Erro ao recuperar perfil:", profileError);
          setUser(null);
        }
      } else {
        setUser(null);
      }
      setAuthLoading(false);
    });

    return unsubscribe;
  }, []);

  // Listen to Firestore Stock and movements data in real-time
  useEffect(() => {
    if (!user) {
      setStock([]);
      setPublicCostEntries([]);
      setMovements([]);
      return;
    }

    setLoadingData(true);

    // Queries setup
    const stockCollectionRef = collection(db, "stock");
    const movementsCollectionRef = collection(db, "movements");

    // Everyone reads the full stock collection now — an alimentador needs to see other
    // filiais' stock to know whether it's worth requesting a transfer (Firestore rules
    // still restrict writes to each user's own company; see ownScopedStock below for
    // the views that should stay limited to "my company only").
    const stockQuery = stockCollectionRef;

    const movementsQuery = (user.role === "admin" || user.role === "vendedor" || !user.companyId)
      ? query(movementsCollectionRef, orderBy("timestamp", "desc"), limit(movementsLimit))
      : query(movementsCollectionRef, where("companyId", "==", user.companyId), orderBy("timestamp", "desc"), limit(movementsLimit));

    // Listen to inventory changes
    const unsubStock = onSnapshot(stockQuery, (snapshot) => {
      const itemsList: StockItem[] = [];
      const costEntries: PublicCostEntry[] = [];
      snapshot.forEach(docSnap => {
        const data = docSnap.data();
        // Conversao unica, compartilhada com o catalogo publico. Este objeto
        // era montado a mao aqui e nao trazia priceCash/priceInstallment: o
        // preco a prazo ia para o banco e nunca voltava para a tela.
        itemsList.push(mapStockDoc(docSnap.id, data));
        // Custo ainda dentro do produto público: o efeito "guardar custo" leva
        // para stock_costs (utils/privateCosts.ts).
        const costEntry = publicCostEntryOf(docSnap.id, data);
        if (costEntry) costEntries.push(costEntry);
      });
      setPublicCostEntries(costEntries);

      // Sort by creation or update descending in memory to avoid index requirements
      const sortedItems = itemsList.sort((a, b) => {
        const timeA = a.updatedAt?.seconds || a.createdAt?.seconds || 0;
        const timeB = b.updatedAt?.seconds || b.createdAt?.seconds || 0;
        return timeB - timeA;
      });

      setStock(sortedItems);
      setLoadingData(false);
    }, (error) => {
      console.error("Error fetching stock:", error);
      setLoadingData(false);
    });

    // Listen to audit logs changes.
    // Extraido como funcao porque o mesmo tratamento serve tanto para a consulta
    // indexada quanto para a consulta alternativa usada quando o indice composto
    // ainda nao existe (ver o onError logo abaixo).
    const applyMovementsSnapshot = (snapshot: any) => {
      const logsList: MovementLog[] = [];
      snapshot.forEach((docSnap: any) => {
        logsList.push(mapMovementDoc(docSnap.id, docSnap.data()));
      });

      // Sort logs by newest first in memory
      const sortedLogs = logsList.sort((a, b) => {
        const timeA = a.timestamp?.seconds || 0;
        const timeB = b.timestamp?.seconds || 0;
        return timeB - timeA;
      });

      // Se voltou exatamente o tamanho da janela, quase certamente ha mais
      // historico atras dela. E esse o aviso que faltava: sem ele a tela mostra
      // 400 registros com a mesma cara de quem esta mostrando tudo.
      setMovementsTruncated(sortedLogs.length >= movementsLimit);

      // O corte final acontece aqui (e nao so no limit da consulta) porque a
      // consulta alternativa abaixo nao usa limit — ela traz a empresa inteira.
      setMovements(sortedLogs.slice(0, movementsLimit));
    };

    const movementUnsubs: (() => void)[] = [];

    movementUnsubs.push(onSnapshot(movementsQuery, applyMovementsSnapshot, (error: any) => {
      // Filtrar por companyId E ordenar por timestamp exige um indice composto no
      // Firestore (movements: companyId ASC + timestamp DESC — ver
      // firestore.indexes.json na raiz do repositorio). Enquanto ele nao existe,
      // ou enquanto esta sendo construido, o Firestore devolve failed-precondition
      // e a tela de Auditoria e o modulo de Entradas e Saidas ficariam vazios.
      // Nesse caso caimos para uma consulta so por empresa, ordenando em memoria:
      // custa mais leituras, mas devolve o dado certo em vez de nada.
      if (error?.code === "failed-precondition" && user.companyId) {
        console.warn(
          "[MOVIMENTOS] Indice composto ausente no Firestore — usando consulta alternativa. " +
          "Para restaurar a consulta rapida rode: firebase deploy --only firestore:indexes"
        );
        movementUnsubs.push(onSnapshot(
          query(movementsCollectionRef, where("companyId", "==", user.companyId)),
          (snap: any) => {
            applyMovementsSnapshot(snap);
            // Esta consulta traz a empresa INTEIRA, sem limit — o unico corte e o
            // slice em memoria. Se ele nao cortou, nao ha nada atras.
            setMovementsTruncated(snap.size > movementsLimit);
          },
          (fallbackError) => console.error("Error fetching movements (fallback):", fallbackError)
        ));
        return;
      }
      console.error("Error fetching movements:", error);
    }));

    return () => {
      unsubStock();
      movementUnsubs.forEach(unsub => unsub());
    };
    // `movementsLimit` entra aqui de proposito: pedir "carregar mais" refaz o
    // listener com a janela maior. E a unica forma de crescer sem manter duas
    // fontes de verdade para a mesma lista.
  }, [user, movementsLimit]);

  // Mirrors `stock` for the two timers below, which fire on a schedule (not on
  // every stock edit) and just need "whatever stock looks like right now" at
  // the moment they actually run — reading it via ref instead of a `stock`
  // effect-dependency keeps those timers from tearing down/rebuilding on every
  // single Firestore update while the user is editing inventory.
  const stockRef = useRef<StockItem[]>([]);
  useEffect(() => {
    stockRef.current = stock;
  }, [stock]);

  // ── Custo fora do catálogo público (utils/privateCosts.ts) ────────────
  // Só quem cuida de loja (admin e donos) lê stock_costs. Enquanto a regra
  // não estiver publicada no Firebase, a leitura é recusada e tudo segue como
  // antes: o custo continua dentro do produto.
  const userUid: string = user?.uid || "";
  const userRole: string = user?.role || "";
  useEffect(() => {
    if (!user || !isCostStaff(user)) {
      setPrivateCosts(new Map());
      setPrivateCostsStatus("off");
      return;
    }
    setPrivateCostsStatus("loading");
    const unsubscribe = subscribePrivateCosts(
      costs => {
        setPrivateCosts(costs);
        setPrivateCostsStatus("ok");
      },
      err => {
        console.info("[CUSTO] stock_costs indisponível (regra ainda não publicada?):", err);
        setPrivateCosts(new Map());
        setPrivateCostsStatus("unavailable");
      }
    );
    return () => unsubscribe();
  }, [userUid, userRole]);

  // Guarda em stock_costs o custo que aparecer no produto público e apaga de
  // lá, um lote por vez: cada gravação muda o estoque, e a mudança dispara o
  // próximo lote. Só corre com a regra publicada (status "ok").
  const costMoverRef = useRef({ busy: false, history: new Map<string, number[]>() });
  const [costMoverTickState, setCostMoverTick] = useState(0);
  const costMoverTick: number = costMoverTickState;
  useEffect(() => {
    if (!user || privateCostsStatus !== "ok") return;
    const mover = costMoverRef.current;
    if (mover.busy) return;
    const chunk = nextMoveChunk(publicCostEntries, user, mover.history);
    if (chunk.length === 0) return;
    mover.busy = true;
    movePublicCosts(chunk, user.uid)
      .catch(err => {
        console.warn("[CUSTO] lote não guardado; tenta de novo em 10 min:", err);
        holdAfterFailure(chunk, mover.history);
      })
      .finally(() => {
        mover.busy = false;
        setCostMoverTick((tick: number) => tick + 1);
      });
  }, [user, privateCostsStatus, publicCostEntries, costMoverTick]);

  // Trigger backup once a day when logged in as admin or alimentador.
  // `dailyBackupStateRef` guards against firing twice: `stock` still needs to be
  // in the dependency array (we retry once real inventory data has loaded), but
  // without this guard, several stock updates arriving in quick succession while
  // the first backup POST is still in flight would each pass the "not done yet"
  // localStorage check and fire their own duplicate request to the backend.
  // ── O que entra no backup ──────────────────────────────────────────
  // `stock` traz a colecao INTEIRA: desde a mudanca de escopo, todo usuario le
  // o estoque de todas as filiais para poder pedir transferencia. O backup ia
  // junto assim — o arquivo chamado `backup-autocar-<data>.json` continha o
  // estoque de TODAS as lojas, e restaura-lo recriava o estoque de todas elas.
  // O dono baixa a propria loja; o administrador, tudo.
  const backupScopedStock = useMemo(() => {
    if (!user) return [];
    if (user.role === "admin" || !user.companyId) return stock;
    return stock.filter(item => item.companyId === user.companyId);
  }, [stock, user]);

  // ── Pneus que chegaram por transferência sem preço ──────────────────
  // Até 27/11/2026 a chegada criava o cadastro no destino com à vista, a prazo
  // e custo zerados. Aqui ficam os que ainda estão assim e cujo pneu de origem
  // foi achado (mesmo código e medida, noutra loja, com preço): o dono da loja
  // (ou o admin) puxa os valores com um clique — ver utils/transferValues.ts.
  const transferRepairs = useMemo(() => {
    if (!user || (user.role !== "admin" && user.role !== "alimentador")) return [];
    return stock
      .filter(item => needsTransferRepair(item) && (user.role === "admin" || item.companyId === user.companyId))
      .filter(item => inLineScope(item, lineScope))
      .map(item => {
        const source = findTransferSource(item, stock);
        return { item, source, fields: source ? missingTransferFields(item, source) : {} };
      })
      .filter(repair => repair.source && Object.keys(repair.fields).length > 0);
  }, [stock, user, lineScope]);
  const transferRepairList: { item: StockItem; source: StockItem | null; fields: Record<string, unknown> }[] = transferRepairs;
  const [repairingTransfersState, setRepairingTransfers] = useState(false);
  const repairingTransfers: boolean = repairingTransfersState;

  const dailyBackupStateRef = useRef<"idle" | "in-flight" | "done">("idle");
  useEffect(() => {
    if (!user) {
      dailyBackupStateRef.current = "idle";
      return;
    }
    if (loadingData || stock.length === 0) return;
    if (user.role !== "admin" && user.role !== "alimentador") return;
    if (dailyBackupStateRef.current !== "idle") return;

    const todayStr = new Date().toISOString().slice(0, 10);
    if (localStorage.getItem(`last_stock_backup_date_${user.uid}`) === todayStr) {
      dailyBackupStateRef.current = "done";
      return;
    }

    dailyBackupStateRef.current = "in-flight";

    // Cópia do dia no próprio navegador: é a que a tela Restaurar oferece como
    // "backup automático diário". Antes o estoque inteiro (com custo e e-mail)
    // também ia para o servidor do Render, que apaga o disco a cada reinício e
    // não tinha como devolver o arquivo; com o servidor dormindo, o envio
    // falhava e era repetido a cada mudança do estoque. Saiu.
    try {
      const backupPayload = {
        date: new Date().toISOString(),
        userEmail: user.email,
        companyName: user.companyName || "Geral",
        items: backupScopedStock
      };
      localStorage.setItem(`stock_backup_data_${user.uid}`, JSON.stringify(backupPayload));
      localStorage.setItem(`last_stock_backup_date_${user.uid}`, todayStr);
    } catch (backupErr) {
      // Sem espaço no navegador: repetir a cada mudança do estoque não
      // resolveria. Tenta de novo na próxima vez que o sistema abrir.
      console.error("[BACKUP] Não foi possível salvar a cópia do dia no navegador:", backupErr);
    }
    dailyBackupStateRef.current = "done";
  }, [user, stock, loadingData]);

  // Trigger automatic download of stock backup file at 18:00.
  // Set up once per login (not re-armed on every stock change — see stockRef
  // above) so the 30s interval isn't torn down and recreated on every edit.
  useEffect(() => {
    if (!user || loadingData) return;
    if (user.role !== "admin" && user.role !== "alimentador") return;

    const checkAndDownloadBackup = () => {
      try {
        // Mesmo escopo do backup diario: o dono baixa a propria loja, nao o
        // estoque de todas as filiais com o nome da dele no arquivo.
        const allStock = stockRef.current;
        const currentStock = (user.role === "admin" || !user.companyId)
          ? allStock
          : allStock.filter(item => item.companyId === user.companyId);
        if (currentStock.length === 0) return;

        const now = new Date();
        const currentHour = now.getHours();
        const todayStr = now.toISOString().slice(0, 10);

        // Only trigger if it is 18:00 (6:00 PM) or later
        if (currentHour >= 18) {
          const lastDownloadedDate = localStorage.getItem(`last_file_backup_download_date_${user.uid}`);
          if (lastDownloadedDate !== todayStr) {
            // Set first to prevent double triggers across concurrent tabs
            localStorage.setItem(`last_file_backup_download_date_${user.uid}`, todayStr);

            const downloadDailyFile = () => {
              console.log("[BACKUP] Past 18:00. Triggering automated file backup download...");
              downloadJson(
                {
                  date: now.toISOString(),
                  userEmail: user.email,
                  companyName: user.companyName || "Geral",
                  items: currentStock
                },
                `backup_diario_central_estoque_${todayStr}.json`
              );
            };

            // Uma vez por semana o administrador recebe o backup COMPLETO no
            // lugar do arquivo do dia (ver utils/fullBackup.ts) — um download
            // automático só por dia, porque o navegador barra o segundo. Se o
            // completo falhar, baixa o do dia, para a data não ficar sem cópia.
            if (user.role === "admin" && isWeeklyBackupDue(now)) {
              const previous = lastFullBackupAt();
              markFullBackup(now); // antes de começar: outra aba não repete
              buildFullBackup({ movementsSinceDays: WEEKLY_MOVEMENTS_DAYS })
                .then(({ data, counts, failed }) => {
                  downloadJson(data, fullBackupFileName(now));
                  console.log(`[BACKUP] Backup completo da semana baixado: ${describeCounts(counts)}`, failed.length ? { faltou: failed } : "");
                })
                .catch(err => {
                  console.error("[BACKUP] Backup completo da semana falhou; baixando o do dia:", err);
                  restoreFullBackupMark(previous);
                  downloadDailyFile();
                });
            } else {
              downloadDailyFile();
            }
          }
        }
      } catch (err) {
        console.error("Erro no backup automático de arquivo:", err);
      }
    };

    // Run check immediately on mount/update
    checkAndDownloadBackup();

    // Check every 30 seconds
    const interval = setInterval(checkAndDownloadBackup, 30000);
    return () => clearInterval(interval);
  }, [user, loadingData]);

  // Listen to companies in real-time
  useEffect(() => {
    if (!user) {
      setCompanies([]);
      return;
    }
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
      console.error("Error reading companies:", error);
    });

    return () => {
      unsubCompanies();
    };
  }, [user]);

  // Listen to inter-company Transfer Orders in real-time.
  // Admins/Vendedores see every transfer (single unfiltered query, same pattern
  // used for stock/movements). Alimentadores see transfers where their company is
  // EITHER the source OR the destination — implemented as two plain equality
  // queries merged in memory below, rather than a single or() composite query,
  // to stay consistent with how this codebase already handles stock/movements
  // (query then sort/merge client-side, avoiding any untested query shape).
  useEffect(() => {
    if (!user) {
      setTransfersAsSource([]);
      setTransfersAsDestination([]);
      setTransfersAsRequester([]);
      setTransfersReady(false);
      return;
    }

    setTransfersReady(false);
    const transfersRef = collection(db, "transfers");
    // Administrador e administrador, tenha loja vinculada ou nao.
    //
    // ANTES esta linha exigia `!user.companyId` OU um e-mail de uma lista fixa
    // de tres. Um administrador com loja vinculada e fora da lista — que e o
    // caso de qualquer admin novo criado pela tela de Operadores — ficava preso
    // aos pedidos da propria filial AQUI, enquanto via todas as empresas em
    // movimentos, sugestoes e na fila de baixa. Nao era uma decisao de escopo,
    // era uma inconsistencia: promover alguem a admin no cadastro dava poder
    // total em quase tudo, menos nesta tela, sem nada explicando a diferenca.
    const isGlobalAdmin = user.role === "admin";
    // "Minhas Reservas" do vendedor lista só o que ele pediu — não o movimento
    // de transferência das filiais, que não é assunto dele.
    const isSellerScoped = user.role === "vendedor";
    const isGlobalViewer = !isSellerScoped && (isGlobalAdmin || !user.companyId);

    // Both listeners must deliver at least one snapshot before we consider the
    // transfer feed "ready" (see transfersReady usage in useAppNotifications).
    let sourceLoaded = false;
    let destinationLoaded = isGlobalViewer || isSellerScoped; // no second listener attached in these cases
    const markReadyIfComplete = () => {
      if (sourceLoaded && destinationLoaded) setTransfersReady(true);
    };

    const sourceQuery = isSellerScoped
      ? query(transfersRef, where("requestedByUid", "==", user.uid))
      : isGlobalViewer
      ? transfersRef
      : query(transfersRef, where("sourceCompanyId", "==", user.companyId));

    const unsubSource = onSnapshot(sourceQuery, (snapshot) => {
      const list: TransferOrder[] = [];
      snapshot.forEach(docSnap => list.push(mapTransferDoc(docSnap)));
      setTransfersAsSource(list);
      sourceLoaded = true;
      markReadyIfComplete();
    }, (error) => {
      console.error("Error fetching source transfers:", error);
    });

    let unsubDestination = () => {};
    let unsubRequester = () => {};
    if (!isGlobalViewer && !isSellerScoped) {
      const destinationQuery = query(transfersRef, where("destinationCompanyId", "==", user.companyId));
      unsubDestination = onSnapshot(destinationQuery, (snapshot) => {
        const list: TransferOrder[] = [];
        snapshot.forEach(docSnap => list.push(mapTransferDoc(docSnap)));
        setTransfersAsDestination(list);
        destinationLoaded = true;
        markReadyIfComplete();
      }, (error) => {
        console.error("Error fetching destination transfers:", error);
      });

      // Terceira consulta, só para o dono da loja: as reservas que os vendedores
      // dele abriram em pneus de OUTRAS filiais. Não entra em `markReadyIfComplete`
      // de propósito — é um complemento da aba Reservas, e travar o feed de
      // notificações à espera dela atrasaria tudo o mais por nada.
      const requesterQuery = query(transfersRef, where("requestedByCompanyId", "==", user.companyId));
      unsubRequester = onSnapshot(requesterQuery, (snapshot) => {
        const list: TransferOrder[] = [];
        snapshot.forEach(docSnap => list.push(mapTransferDoc(docSnap)));
        setTransfersAsRequester(list);
      }, (error) => {
        console.error("Error fetching requester transfers:", error);
      });
    } else {
      setTransfersAsDestination([]);
      setTransfersAsRequester([]);
    }

    return () => {
      unsubSource();
      unsubDestination();
      unsubRequester();
    };
  }, [user]);

  // ── Fila de aprovação de baixa ─────────────────────────────────────
  // Três consultas, e a divisão entre elas é o ponto:
  //
  //   • PENDENTES da loja (ou de todas, para o admin) — listener AO VIVO. É a
  //     fila de trabalho, e ela drena: o que entra é decidido e sai. Fica
  //     pequena para sempre, por mais que o sistema rode anos.
  //   • MEUS pedidos — listener ao vivo, com janela. Quem pede precisa ver o
  //     desfecho do que mandou.
  //   • DECIDIDOS — carga ÚNICA, não listener. É histórico: não muda sozinho, e
  //     manter um listener sobre ele seria pagar por um passado imutável.
  //
  // ANTES era uma consulta só, sem limite nenhum: o administrador baixava a
  // coleção inteira — cada pedido já decidido desde o primeiro dia — a cada vez
  // que abria o sistema. Com vinte baixas por dia nas cinco lojas, passa de sete
  // mil documentos em um ano, lidos e cobrados para mostrar os dez que importam.
  // É o mesmo defeito que H1 apontou em `movements`, repetido na coleção nova.
  useEffect(() => {
    if (!user) {
      setExitsQueue([]);
      setExitsMine([]);
      setExitsHistory([]);
      return;
    }

    setStockExitsReady(false);
    const exitsRef = collection(db, "stock_exits");
    const unsubs: (() => void)[] = [];

    const decides = user.role === "admin" || user.role === "alimentador";
    const isGlobal = user.role === "admin" || !user.companyId;
    let queueLoaded = !decides; // quem não decide não tem fila de trabalho
    let mineLoaded = false;
    const markReady = () => {
      if (queueLoaded && mineLoaded) setStockExitsReady(true);
    };

    // ── 1. A fila de trabalho: só o que está pendente ──
    if (decides) {
      const queueQuery = isGlobal
        ? query(exitsRef, where("status", "==", "PENDENTE"))
        : query(exitsRef, where("companyId", "==", user.companyId), where("status", "==", "PENDENTE"));

      unsubs.push(onSnapshot(
        queueQuery,
        (snap) => {
          const list: StockExitRequest[] = [];
          snap.forEach(d => list.push({ id: d.id, ...(d.data() as any) }));
          setExitsQueue(list);
          queueLoaded = true;
          markReady();
        },
        (err: any) => {
          // Filtrar por empresa E status exige um índice composto
          // (stock_exits: companyId + status — ver firestore.indexes.json).
          // Enquanto ele não existe, cai para a consulta só por empresa e
          // filtra em memória: custa mais leituras, mas devolve o dado certo em
          // vez de uma fila vazia que parece "não há nada para aprovar".
          if (err?.code === "failed-precondition" && !isGlobal) {
            console.warn(
              "[BAIXAS] Índice composto ausente (companyId + status) — usando consulta alternativa. " +
              "Para restaurar a consulta enxuta rode: firebase deploy --only firestore:indexes"
            );
            unsubs.push(onSnapshot(
              query(exitsRef, where("companyId", "==", user.companyId)),
              (snap) => {
                const list: StockExitRequest[] = [];
                snap.forEach(d => {
                  const data: any = d.data();
                  if (data.status === "PENDENTE") list.push({ id: d.id, ...data });
                });
                setExitsQueue(list);
                queueLoaded = true;
                markReady();
              },
              (e) => console.error("Erro ao ler a fila de baixas (alternativa):", e)
            ));
            return;
          }
          console.error("Erro ao ler a fila de baixas:", err);
          queueLoaded = true;
          markReady();
        }
      ));
    } else {
      setExitsQueue([]);
    }

    // ── 2. Meus pedidos, em qualquer loja ──
    unsubs.push(onSnapshot(
      query(exitsRef, where("requestedByUid", "==", user.uid), limit(EXITS_WINDOW)),
      (snap) => {
        const list: StockExitRequest[] = [];
        snap.forEach(d => list.push({ id: d.id, ...(d.data() as any) }));
        setExitsMine(list);
        mineLoaded = true;
        markReady();
      },
      (err) => {
        console.error("Erro ao ler meus pedidos de baixa:", err);
        mineLoaded = true;
        markReady();
      }
    ));

    return () => unsubs.forEach(u => u());
  }, [user]);

  // ── 3. Histórico dos já decididos ──────────────────────────────────
  // Carga única, sob demanda: só quando alguém abre a aba de aprovações. Não é
  // listener porque pedido decidido não muda mais — e porque é justamente esta
  // parte que cresce para sempre.
  useEffect(() => {
    if (!user || activeTab !== "exit-approvals") return;
    if (!(user.role === "admin" || user.role === "alimentador")) return;

    let cancelled = false;
    const exitsRef = collection(db, "stock_exits");
    const isGlobal = user.role === "admin" || !user.companyId;

    const load = async () => {
      try {
        const base = isGlobal
          ? query(exitsRef, orderBy("requestedAt", "desc"), limit(EXITS_WINDOW))
          : query(exitsRef, where("companyId", "==", user.companyId), orderBy("requestedAt", "desc"), limit(EXITS_WINDOW));
        const snap = await getDocs(base);
        if (cancelled) return;
        const list: StockExitRequest[] = [];
        snap.forEach(d => {
          const data: any = d.data();
          if (data.status !== "PENDENTE") list.push({ id: d.id, ...data });
        });
        setExitsHistory(list);
      } catch (err: any) {
        // Sem o índice composto (companyId + requestedAt), o histórico
        // simplesmente não carrega — e isso é aceitável: os PENDENTES, que são o
        // que exige ação, continuam chegando pelo listener acima.
        console.warn(
          "[BAIXAS] Histórico não carregado (índice ausente ou erro de leitura). " +
          "Os pedidos pendentes não são afetados.",
          err?.code || err
        );
      }
    };

    load();
    return () => { cancelled = true; };
  }, [user, activeTab]);

  // União das duas consultas. Pendentes primeiro — é o que exige ação — e
  // dentro de cada grupo o mais recente antes.
  const stockExits = useMemo(() => {
    const byId = new Map<string, StockExitRequest>();
    for (const e of exitsHistory) byId.set(e.id, e);
    for (const e of exitsQueue) byId.set(e.id, e);
    for (const e of exitsMine) byId.set(e.id, e);
    return Array.from(byId.values()).sort((a, b) => {
      const pa = a.status === "PENDENTE" ? 0 : 1;
      const pb = b.status === "PENDENTE" ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return toMillis(b.requestedAt) - toMillis(a.requestedAt);
    });
  }, [exitsQueue, exitsMine, exitsHistory]);

  // Os pedidos de baixa que esta pessoa vê (linha de atuação): um pedido entra
  // se tiver ao menos um pneu da linha dela.
  const visibleStockExits: StockExitRequest[] = useMemo(
    () => (lineScope ? stockExits.filter(e => (e.items || []).some(i => refInScope(i.stockItemId, i))) : stockExits),
    [stockExits, lineScope, stockById]
  );

  // Quantos pedidos ESTE usuário pode decidir agora. Alimenta o número vermelho
  // na aba — sem ele a fila é uma tela que ninguém lembra de abrir.
  const pendingExitCount = useMemo(
    () => visibleStockExits.filter(e => canReviewStockExit(e, user)).length,
    [visibleStockExits, user]
  );

  // ── Sugestões de compra ────────────────────────────────────────────
  // Caixa de entrada do DONO DA LOJA. Uma consulta só, por igualdade em
  // companyId, ordenada em memória — mesmo padrão de stock/movements, e sem
  // índice composto novo. O ADMIN lê a coleção inteira.
  //
  // O vendedor não entra aqui de propósito: ele escreve a sugestão e acompanha
  // o que mandou dentro do próprio catálogo, com um listener que só existe
  // enquanto o painel dele está aberto. Manter um feed ligado a sessão inteira
  // dele seria leitura paga por uma tela que ele quase nunca abre.
  useEffect(() => {
    // Sem loja não existe caixa de entrada para filtrar, e uma leitura da
    // coleção inteira seria recusada pelas regras (só o admin lê tudo) — o
    // painel abriria vazio com um erro no console em vez de uma explicação.
    // Mesma condição de `canSeeSuggestions`, que esconde a aba nesse caso.
    if (!user || !(user.role === "admin" || user.role === "alimentador")) {
      setSuggestions([]);
      return;
    }

    const suggestionsRef = collection(db, "suggestions");
    // Janela: a caixa de entrada tambem so cresce. `SUGGESTIONS_WINDOW` sem
    // orderBy de proposito — ordenar exigiria indice composto com o `in`, e
    // aqui o corte por quantidade ja resolve o custo. A ordenacao real acontece
    // em memoria logo abaixo, como sempre foi.
    const suggestionsQuery = user.role === "admin" || !user.companyId
      ? query(suggestionsRef, limit(SUGGESTIONS_WINDOW))
      : query(suggestionsRef, where("companyId", "in", [user.companyId, "ALL"]), limit(SUGGESTIONS_WINDOW));

    const unsub = onSnapshot(suggestionsQuery, (snapshot) => {
      const list: Suggestion[] = [];
      snapshot.forEach(docSnap => list.push(mapSuggestionDoc(docSnap.id, docSnap.data())));
      list.sort((a, b) => suggestionTime(b) - suggestionTime(a));
      setSuggestions(list);
    }, (error) => {
      console.error("Erro ao ler sugestões:", error);
    });

    return unsub;
  }, [user]);

  // Merge + dedupe the two transfer listeners into a single sorted list.
  // (For a global viewer, transfersAsDestination is always empty, so this is a no-op merge.)
  const transfers = useMemo(() => {
    const map = new Map<string, TransferOrder>();
    transfersAsSource.forEach(t => map.set(t.id, t));
    transfersAsDestination.forEach(t => map.set(t.id, t));
    transfersAsRequester.forEach(t => map.set(t.id, t));
    return Array.from(map.values()).sort((a, b) => {
      const timeA = toMillis(a.updatedAt) || toMillis(a.requestedAt);
      const timeB = toMillis(b.updatedAt) || toMillis(b.requestedAt);
      return timeB - timeA;
    });
  }, [transfersAsSource, transfersAsDestination, transfersAsRequester]);

  // Transferências e reservas que esta pessoa vê (linha de atuação). As ações
  // continuam procurando em `transfers` inteiro.
  const visibleTransfers: TransferOrder[] = useMemo(
    () => (lineScope ? transfers.filter(t => (t.items || []).some(i => refInScope(i.sourceStockItemId, i))) : transfers),
    [transfers, lineScope, stockById]
  );

  // Toda a vida de uma reserva de cliente, em qualquer fase — inclusive depois de
  // ela virar transferência entre filiais. Alimenta a aba Reservas.
  const reservations = useMemo(
    () => visibleTransfers.filter(t => isReservationOrder(t)),
    [visibleTransfers]
  );

  // O que a aba TRANSFERÊNCIAS pode ver. Reserva é reserva e transferência é
  // transferência: um pneu separado no balcão para um cliente nunca viaja entre
  // filiais, não tem as quatro assinaturas e não é histórico de transferência
  // nenhum — ele lotava a lista e o relatório impresso com pedidos que não
  // pertenciam ali. A vida inteira dele acontece na aba Reservas, que já tem
  // todas as ações (aprovar, recusar, concluir venda, destravar, excluir).
  //
  // O corte é pelo ESTADO ATUAL (`isCustomerReservation`), não pela origem
  // (`isReservationOrder`), e a diferença é uma só: a reserva de pneu de OUTRA
  // filial, depois dos dois avais, deixa de ter o balcão como destino e vira uma
  // transferência de verdade entre as duas lojas. A partir daí ela É uma
  // transferência — precisa de despacho, chegada e as quatro assinaturas, que só
  // existem nesta aba. Tirá-la daqui prenderia o pneu para sempre. Ela continua
  // aparecendo em Reservas também, porque é lá que o vendedor acompanha o pneu
  // do cliente dele; cada aba mostra a sua metade.
  const stockTransfers = useMemo(
    () => visibleTransfers.filter(t => !isCustomerReservation(t)),
    [visibleTransfers]
  );

  // Selo do menu: quantas reservas dependem de uma decisão de QUEM ESTÁ LOGADO.
  // O vendedor conta as próprias reservas ainda em análise (é o que ele quer
  // saber: "já liberaram meu pneu?"); quem decide conta as que travam o estoque
  // dele. Sem este número, a fila só existiria depois de alguém abrir a aba.
  const pendingReservationsCount = useMemo(() => {
    if (!user) return 0;
    if (user.role === "vendedor") {
      return reservations.filter(t => t.status === "SOLICITADO" && t.requestedByUid === user.uid).length;
    }
    const isSourceOwner = (t: TransferOrder) =>
      user.role === "alimentador" && !!user.companyId && t.sourceCompanyId === user.companyId;
    return reservations.filter(t => {
      // Pneu preso por um pedido que já morreu não é fila de trabalho de
      // ninguém — mas é o único estado em que o estoque mente sem alarme. Entra
      // no selo do administrador, que é quem tem o botão de destravar.
      const stuck =
        user.role === "admin" &&
        t.reservation?.active === true &&
        (t.status === "CANCELADO" || t.status === "RECUSADO" || t.status === "CONCLUIDO");
      if (stuck) return true;
      if (t.status !== "SOLICITADO") return false;
      if (user.role === "admin") return true;
      return isSourceOwner(t);
    }).length;
  }, [reservations, user]);

  // Stock scoped to "my own company" — used for the KPI header cards and the
  // Cadastros e Ajustes (StockTable) editing view, which should stay focused on the
  // logged-in company even though `stock` itself now holds every company's items
  // (everyone can read all stock so alimentadores can check other filiais before
  // requesting a transfer — see the stock query above). Admins/vendedores (global
  // viewers) keep seeing everything here too, matching their existing scope.
  // Também já respeita a linha de atuação (`visibleStock`).
  const ownScopedStock = useMemo(() => {
    if (!user) return [];
    const isGlobalViewer = user.role === "admin" || user.role === "vendedor" || !user.companyId;
    return isGlobalViewer ? visibleStock : visibleStock.filter(item => item.companyId === user.companyId);
  }, [visibleStock, user]);

  // Notification Center: derives the bell feed from the real-time transfer/stock
  // streams above (new transfer requests, dispatch/receipt signatures, cancellations,
  // low/zero stock). See hooks/useAppNotifications.ts for the diffing + persistence logic.
  // Avisos só da linha de atuação: quem é da carga não recebe "estoque baixo"
  // de pneu de passeio.
  const { notifications, unreadCount, markAllAsRead, markAsRead } = useAppNotifications(
    user,
    visibleTransfers,
    transfersReady,
    visibleStock,
    !loadingData,
    visibleStockExits,
    stockExitsReady
  );

  // Quem abre a aba de cadastro de acessos. O ADMIN administra o sistema inteiro
  // (operadores, empresas, backup). O DONO DA EMPRESA abre a mesma aba reduzida a
  // cadastrar os VENDEDORES da própria loja — e só faz sentido se a credencial
  // dele estiver vinculada a uma empresa: sem loja não há vendedor para vincular.
  const canManageUsers =
    user?.role === "admin" || (user?.role === "alimentador" && !!user?.companyId);

  // Quem abre a aba SUGESTÕES. TODO dono de empresa tem esta aba — inclusive o
  // dono sem loja vinculada, que cai no mesmo feed global do admin (não existe
  // "a minha loja" para filtrar). O vendedor fica de fora: ele é quem manda o
  // recado, não quem decide a compra.
  // Vinculada a uma loja pela mesma razão de `canManageUsers` logo acima: a
  // aba é a caixa de entrada DE UMA LOJA, e uma credencial criada como "Todas
  // as Empresas" não tem loja para receber nada.
  const canSeeSuggestions =
    user?.role === "admin" || user?.role === "alimentador";

  // Selo do menu: sugestões ainda sem desfecho. `suggestions` já chega filtrado
  // pela loja de quem está logado (ver o listener acima), então basta contar.
  // Sugestões da linha de atuação (pela medida procurada).
  const visibleSuggestions: Suggestion[] = useMemo(
    () => (lineScope ? suggestions.filter(s => inLineScope(s, lineScope)) : suggestions),
    [suggestions, lineScope]
  );
  const pendingSuggestionsCount = useMemo(
    () => visibleSuggestions.filter(s => s.status === "ABERTA").length,
    [visibleSuggestions]
  );

  // O vendedor só opera o catálogo e as reservas, e consulta a Central de
  // Relatórios (que está no menu dele e esconde o custo). Qualquer caminho que
  // tente levá-lo a outra tela (clique em notificação, estado antigo
  // restaurado) volta para o catálogo, em vez de renderizar um painel
  // administrativo atrás de um aviso.
  useEffect(() => {
    if (user?.role === "vendedor" && activeTab !== "catalogo" && activeTab !== "reservations" && activeTab !== "relatorios") {
      setActiveTab("catalogo");
    }
  }, [user, activeTab]);

  const handleNotificationClick = (notification: AppNotification) => {
    markAsRead(notification.id);
    if (notification.targetTab) {
      setActiveTab(notification.targetTab);
    }
  };

  // Mirrors `transfers` for the heartbeat below, same rationale as stockRef above.
  const transfersRef = useRef<TransferOrder[]>([]);
  useEffect(() => {
    transfersRef.current = transfers;
  }, [transfers]);

  // Heartbeat: promote scheduled transfers (AGENDADO) to actionable (PENDENTE) once their
  // scheduled date/time has passed. Runs on mount and every 30s while the app is open —
  // the same "check on load / while open" pattern already used for the daily backup
  // automations below, since there is no server-side cron in this project. Set up once
  // per login (`[user]` only, reading transfersRef for fresh data) rather than on every
  // transfer change, and `promotingTransferIdsRef` prevents firing a second updateDoc for
  // the same transfer while an earlier one is still in flight.
  const promotingTransferIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!user) return;

    const promoteDueScheduledTransfers = async () => {
      const now = Date.now();
      const due = transfersRef.current.filter(t =>
        t.status === "AGENDADO" &&
        t.scheduledFor &&
        toMillis(t.scheduledFor) <= now &&
        !promotingTransferIdsRef.current.has(t.id)
      );

      for (const t of due) {
        promotingTransferIdsRef.current.add(t.id);
        try {
          await updateDoc(doc(db, "transfers", t.id), {
            status: "PENDENTE",
            updatedAt: serverTimestamp()
          });
          console.log(`[TRANSFERENCIAS] Pedido ${t.id} liberado para assinatura (data agendada atingida).`);
        } catch (err) {
          console.error(`[TRANSFERENCIAS] Falha ao liberar pedido agendado ${t.id}:`, err);
          promotingTransferIdsRef.current.delete(t.id); // allow a retry on the next tick
        }
      }
    };

    promoteDueScheduledTransfers();
    const interval = setInterval(promoteDueScheduledTransfers, 30000);
    return () => clearInterval(interval);
  }, [user]);

  // Handle Logout action
  const handleLogout = async () => {
    try {
      const currentUid = auth.currentUser?.uid;
      if (currentUid) {
        const secAuthKey = `sec_auth_${currentUid}`;
        sessionStorage.removeItem(secAuthKey);
        sessionStorage.removeItem(`${secAuthKey}_user`);
        localStorage.removeItem(secAuthKey);
        localStorage.removeItem(`${secAuthKey}_user`);
      }
      sessionStorage.removeItem("cached_google_auth");
      await signOut(auth);
      setUser(null);
    } catch (err) {
      console.error("Failed to logout:", err);
    }
  };

  // Change Password logic for the operator
  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !user.credentialId) return;
    if (!newPassword.trim()) {
      setChangePasswordError("A nova senha não pode estar em branco.");
      return;
    }
    setChangePasswordLoading(true);
    setChangePasswordError("");
    try {
      const docRef = doc(db, "custom_credentials", user.credentialId);
      
      // Get current doc to merge other fields to satisfy security rules
      const snap = await getDoc(docRef);
      if (!snap.exists()) {
        throw new Error("Credencial não localizada no servidor.");
      }
      
      const currentData = snap.data();
      
      await updateDoc(docRef, {
        ...currentData,
        password: newPassword.trim(),
        updatedAt: serverTimestamp()
      });
      
      // A copia da credencial em `localStorage` deixou de existir (ver
      // resolveSessionProfile): o papel vem do servidor e nada mais precisa
      // dela. Ela guardava a SENHA em texto puro no navegador, entao sumir com
      // ela e ganho puro — nao ha o que sincronizar aqui.

      alert("Senha atualizada com sucesso!");
      setShowChangePasswordModal(false);
      setNewPassword("");
    } catch (err: any) {
      console.error(err);
      setChangePasswordError(err.message || "Erro ao alterar a senha.");
    } finally {
      setChangePasswordLoading(false);
    }
  };

  // Add Tire Manual Form handler
  const handleAddItem = async (itemData: Omit<StockItem, "id" | "userId" | "userEmail" | "createdAt" | "updatedAt">) => {
    if (!user) return;

    try {
      const batch = writeBatch(db);
      const stockRef = doc(collection(db, "stock"));
      const movementRef = doc(collection(db, "movements"));

      batch.set(stockRef, {
        ...itemData,
        companyId: itemData.companyId || user.companyId || "",
        companyName: itemData.companyName || user.companyName || "",
        userId: user.uid,
        userEmail: user.email,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });

      // Dados da compra (pedido/NF, fornecedor, observação) vão também para a
      // entrada no histórico, nos mesmos campos que Entradas e Saídas usa —
      // assim aparecem na lista de operações, no comprovante e na busca.
      const purchase = {
        docNumber: String(itemData.purchaseDoc || "").trim(),
        partyName: String(itemData.supplier || "").trim(),
        observation: String(itemData.purchaseNote || "").trim()
      };
      batch.set(movementRef, {
        sku: itemData.sku,
        brand: itemData.brand,
        model: itemData.model,
        size: itemData.size,
        type: "ENTRADA",
        quantity: itemData.quantity,
        balanceAfter: itemData.quantity,
        companyId: itemData.companyId || user.companyId || "",
        companyName: itemData.companyName || user.companyName || "",
        userId: user.uid,
        userEmail: user.email,
        timestamp: serverTimestamp(),
        reason: "Cadastro inicial manual de pneu",
        stockItemId: stockRef.id,
        ...Object.fromEntries(Object.entries(purchase).filter(([, value]) => value))
      });

      await batch.commit();
      // O id do pneu novo: é com ele que a tela oferece colocar as fotos na hora.
      return stockRef.id;
    } catch (error) {
      console.error("Erro ao cadastrar pneu:", error);
      throw new Error("Erro ao salvar produto no banco de dados.");
    }
  };

  // Save imported tires in bulk (multi-format import)
  const handleSaveImportedItems = async (items: (Omit<StockItem, "id" | "sku" | "userId" | "userEmail" | "createdAt" | "updatedAt" | "virtualId"> & { companyId?: string; companyName?: string })[]) => {
    if (!user) return;

    try {
      const batch = writeBatch(db);
      for (const [idx, item] of items.entries()) {
        const randomSuffix = Math.floor(1000 + Math.random() * 9000);
        const skuPrefix = `PNEU-${randomSuffix}`;

        const stockRef = doc(collection(db, "stock"));
        const movementRef = doc(collection(db, "movements"));

        // Dados da compra vindos da nota fiscal (NF-e): custo, número da nota e
        // fornecedor. Só entram quando existem — os outros formatos não têm.
        const purchaseDoc = String(item.purchaseDoc || "").trim();
        const supplier = String(item.supplier || "").trim();
        const costPrice = Number(item.costPrice) || 0;

        batch.set(stockRef, {
          sku: skuPrefix,
          brand: item.brand,
          model: item.model,
          size: item.size,
          quantity: item.quantity,
          price: item.price,
          notes: item.notes,
          ...(costPrice > 0 ? { costPrice } : {}),
          ...(purchaseDoc ? { purchaseDoc } : {}),
          ...(supplier ? { supplier } : {}),
          companyId: item.companyId || user.companyId || "",
          companyName: item.companyName || user.companyName || "",
          userId: user.uid,
          userEmail: user.email,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });

        batch.set(movementRef, {
          sku: skuPrefix,
          brand: item.brand,
          model: item.model,
          size: item.size,
          type: "IMPORTACAO",
          quantity: item.quantity,
          balanceAfter: item.quantity,
          companyId: item.companyId || user.companyId || "",
          companyName: item.companyName || user.companyName || "",
          userId: user.uid,
          userEmail: user.email,
          timestamp: serverTimestamp(),
          reason: `Importado via sistema (${idx + 1}/${items.length})`,
          stockItemId: stockRef.id,
          ...(purchaseDoc ? { docNumber: purchaseDoc } : {}),
          ...(supplier ? { partyName: supplier } : {})
        });
      }
      await batch.commit();
    } catch (err) {
      console.error("Error saving bulk PDF tires:", err);
      throw new Error("Erro ao processar as inserções no banco de dados.");
    }
  };

  // Edit stock card & compute delta quantities for history logs
  //
  // ── POR QUE ISTO E UMA TRANSACAO, E NAO UM writeBatch ──────────────
  // ANTES: `batch.update({ ...updatedFields })` gravava a quantidade como
  // NUMERO ABSOLUTO, calculado na tela a partir do array `stock` em memoria.
  // Um batch e atomico, mas nao rele o documento: ele escreve por cima do que
  // estiver la. Duas baixas de 2 un num saldo de 10, no mesmo minuto, liam 10
  // as duas e gravavam 8 as duas — sobravam 6 na prateleira e 8 no sistema.
  // Dois pneus fantasma por venda simultanea, sem ninguem errar nada.
  //
  // E o estrago nao parava no saldo: o `balanceAfter` gravado no historico era
  // o mesmo numero calculado na tela, entao a auditoria registrava um saldo que
  // nunca existiu — e deixava de servir para reconstruir o estoque depois.
  //
  // AGORA a quantidade NUNCA e escrita como valor absoluto. Quem chama informa
  // o DELTA (`quantityDiff`), a transacao rele o saldo do servidor, soma o
  // delta e grava o resultado. `updatedFields.quantity` e descartado de
  // proposito: enquanto ele pudesse ser gravado, bastaria um caminho novo
  // esquecer do delta para a corrida voltar.
  //
  // ── `expectedQuantity`: a contagem de inventario ───────────────────
  // Ha dois tipos de escrita de quantidade, e eles precisam de tratamentos
  // diferentes:
  //
  //   • DELTA puro (venda, baixa rapida do celular) — "tire 2 do que tiver la".
  //     Sempre certo, aconteca o que acontecer no meio. Nao passa expectedQuantity.
  //
  //   • CONTAGEM (edicao do cadastro, planilha unificada) — a pessoa digitou um
  //     numero absoluto olhando para o saldo que a tela mostrava. Se o saldo
  //     mudou desde entao, a contagem dela esta velha e aplicar o delta daria um
  //     resultado que ninguem pediu. Esses caminhos mandam em `expectedQuantity`
  //     o saldo que estava na tela; se o servidor discordar, a gravacao e
  //     recusada com o numero novo, e quem esta editando decide de novo.
  const handleUpdateItem = async (
    itemId: string, 
    updatedFields: Partial<StockItem>, 
    reason: string, 
    quantityDiff: number = 0,
    extraMovementFields?: Record<string, any>,
    expectedQuantity?: number,
    exitOrigin: StockExitOrigin = "CONTAGEM"
  ) => {
    if (!user) return;

    // A quantidade so entra no documento pelo caminho do delta, abaixo.
    const { quantity: _ignoredQuantity, ...safeFields } = updatedFields;

    // ── TODA REDUCAO DE SALDO VIRA PEDIDO ────────────────────────────
    // Nenhuma tela tira pneu do estoque sozinha. Se a alteracao DIMINUI o
    // saldo, ela e quebrada em duas partes:
    //
    //   1. os campos que nao sao quantidade (marca, medida, preco, observacao)
    //      sao gravados na hora — corrigir um cadastro nao e baixa e nao
    //      precisa da aprovacao de ninguem;
    //   2. a diminuicao vira um PEDIDO na fila, que prende o pneu ate alguem
    //      que nao seja quem pediu conferir e liberar.
    //
    // Aumentar saldo continua direto: errar para mais aparece no inventario,
    // errar para menos some com o pneu.
    if (quantityDiff < 0) {
      // A conferencia de contagem desatualizada precisa acontecer ANTES de
      // abrir o pedido — senao o pedido nasce com uma quantidade calculada
      // sobre um saldo que ja mudou.
      if (expectedQuantity !== undefined) {
        const fresh = await getDoc(doc(db, "stock", itemId));
        if (!fresh.exists()) {
          throw new Error("Este pneu não existe mais no estoque. Atualize a tela e tente de novo.");
        }
        const currentQuantity = Number((fresh.data() as any).quantity) || 0;
        if (currentQuantity !== expectedQuantity) {
          throw new Error(
            `O saldo deste pneu mudou enquanto você editava: a tela mostrava ${expectedQuantity} un ` +
            `e agora são ${currentQuantity} un. Feche, confira o número atual e refaça a alteração.`
          );
        }
      }

      if (Object.keys(safeFields).length > 0) {
        await updateDoc(doc(db, "stock", itemId), { ...safeFields, updatedAt: serverTimestamp() });
      }

      await handleRequestStockExit({
        origin: exitOrigin,
        items: [{
          stockItemId: itemId,
          quantity: Math.abs(quantityDiff),
          unitPrice: Number((extraMovementFields as any)?.unitPrice) || 0
        }],
        reason: reason || "Baixa de estoque",
        partyName: String((extraMovementFields as any)?.partyName || ""),
        partyDoc: String((extraMovementFields as any)?.partyDoc || ""),
        vehiclePlate: String((extraMovementFields as any)?.vehiclePlate || ""),
        observation: ""
      });
      return;
    }

    try {
      await runTransaction(db, async (transaction) => {
        const itemDocRef = doc(db, "stock", itemId);
        const snap = await transaction.get(itemDocRef);
        if (!snap.exists()) {
          throw new Error("Este pneu não existe mais no estoque. Atualize a tela e tente de novo.");
        }
        const data: any = snap.data();

        const currentQuantity = Number(data.quantity) || 0;
        const reserved = reservedQuantityOf(data);

        // Contagem feita sobre um saldo que ja mudou: recusa e mostra o numero
        // de agora. E melhor pedir para refazer do que gravar um total errado.
        if (expectedQuantity !== undefined && currentQuantity !== expectedQuantity) {
          throw new Error(
            `O saldo deste pneu mudou enquanto você editava: a tela mostrava ${expectedQuantity} un ` +
            `e agora são ${currentQuantity} un. Feche, confira o número atual e refaça a alteração.`
          );
        }

        const nextQuantity = currentQuantity + quantityDiff;

        if (nextQuantity < 0) {
          throw new Error(
            `Saldo insuficiente: há ${currentQuantity} un em estoque e a operação pede ` +
            `${Math.abs(quantityDiff)} un.`
          );
        }

        // Trava de reserva conferida contra o documento do SERVIDOR, nao contra
        // o array em memoria: uma reserva criada ha dez segundos por um vendedor
        // de outra filial pode nem ter chegado nesta sessao ainda.
        if (reserved > 0 && nextQuantity < reserved) {
          throw new Error(
            `Este pneu tem ${reserved} un presas por uma reserva de cliente, uma transferência ` +
            `ou um pedido de baixa em análise. O saldo não pode ficar abaixo disso — resolva na aba ` +
            `Reservas (confirmar, recusar ou cancelar) ou em Aprovar Baixas, conforme o caso. ` +
            `Livre para saída: ${Math.max(0, currentQuantity - reserved)} un.`
          );
        }

        transaction.update(itemDocRef, {
          ...safeFields,
          ...(quantityDiff !== 0 ? { quantity: nextQuantity } : {}),
          updatedAt: serverTimestamp()
        });

        // Metadados do movimento: o que veio no formulario tem precedencia (o
        // usuario pode ter corrigido marca/medida na mesma gravacao), com o
        // documento do servidor como base.
        const mergedItem: any = { ...data, ...safeFields };
        const matchedCompanyId = mergedItem.companyId || user.companyId || "";
        const matchedCompanyName = mergedItem.companyName || user.companyName || "";

        const movementRef = doc(collection(db, "movements"));
        transaction.set(movementRef, {
          sku: mergedItem.sku || "N/A",
          brand: mergedItem.brand || "N/A",
          model: mergedItem.model || "N/A",
          size: mergedItem.size || "N/A",
          type: quantityDiff > 0 ? "ENTRADA" : quantityDiff < 0 ? "SAIDA" : "AJUSTE",
          quantity: quantityDiff,
          // Saldo REAL depois da escrita — lido do servidor, nao calculado na tela.
          balanceAfter: nextQuantity,
          companyId: matchedCompanyId,
          companyName: matchedCompanyName,
          userId: user.uid,
          userEmail: user.email,
          timestamp: serverTimestamp(),
          reason: reason || (quantityDiff !== 0 ? "Ajuste físico de inventário" : "Dados cadastrais atualizados"),
          stockItemId: itemId,
          ...extraMovementFields
        });
      });
    } catch (err) {
      // A causa real NAO pode morrer aqui. Enquanto esta mensagem era um
      // "Erro ao gravar alteracoes." seco, uma recusa do banco, um campo
      // invalido e uma queda de rede chegavam na tela iguais — e cada relato de
      // "nao salva" virava adivinhacao. O codigo do Firestore
      // (permission-denied, invalid-argument, unavailable...) diz qual e.
      console.error("Erro ao atualizar item:", err);
      const code = (err as any)?.code;
      const detail = (err as any)?.message || String(err);
      // Erro de regra de negocio lancado aqui dentro (saldo, reserva, contagem
      // desatualizada) ja chega pronto para a tela — nao tem codigo do Firestore
      // e nao deve ser reembrulhado num "Erro ao gravar".
      if (!code) throw err instanceof Error ? err : new Error(detail);
      if (code === "permission-denied") {
        throw new Error(
          "O banco recusou a gravação por permissão. Se a empresa da sua credencial mudou " +
          "recentemente, saia e entre novamente no sistema."
        );
      }
      if (code === "unavailable" || code === "deadline-exceeded") {
        throw new Error(
          "Sem conexão com o banco no momento — a alteração não foi gravada. " +
          "Verifique a internet e tente de novo."
        );
      }
      throw new Error(`Erro ao gravar alterações (${code}): ${detail}`);
    }
  };

  // Puxa da loja de origem os valores dos pneus que chegaram por transferência
  // sem preço. Só completa o que está zerado/vazio; cada pneu corrigido entra
  // no histórico como ajuste, com o motivo.
  const handleRepairTransferValues = async () => {
    if (repairingTransfers || transferRepairList.length === 0) return;
    const total = transferRepairList.length;
    if (
      !window.confirm(
        `Puxar os valores da loja de origem (à vista, a prazo, custo e ficha) para ${total} pneu${total > 1 ? "s" : ""} ` +
          `que chegaram por transferência sem preço?\n\nSó o que está zerado é preenchido; nada que a loja já cadastrou muda.`
      )
    ) {
      return;
    }
    setRepairingTransfers(true);
    let fixed = 0;
    const failed: string[] = [];
    for (const repair of transferRepairList) {
      try {
        await handleUpdateItem(
          repair.item.id,
          repair.fields as Partial<StockItem>,
          `Valores puxados da loja de origem (${repair.source?.companyName || "outra loja"}) — o pneu chegou por transferência sem preço`,
          0
        );
        fixed++;
      } catch (err) {
        console.error("[TRANSFERÊNCIA] Não foi possível corrigir", repair.item.sku, err);
        failed.push(repair.item.sku);
      }
    }
    setRepairingTransfers(false);
    alert(
      failed.length > 0
        ? `${fixed} pneu(s) corrigido(s). Não foi possível corrigir: ${failed.join(", ")} — tente de novo ou edite o preço na ficha.`
        : `${fixed} pneu(s) corrigido(s): agora têm os valores da loja de origem.`
    );
  };

  // Remove pneu & audit exit
  const handleDeleteItem = async (itemId: string) => {
    if (!user) return;

    try {
      const itemToDrop = stock.find(item => item.id === itemId);
      if (!itemToDrop) return;

      const reserved = reservedQuantityOf(itemToDrop);
      if (reserved > 0) {
        throw new Error(
          `Não é possível excluir: ${reserved} un deste pneu estão reservadas para um cliente, ` +
          `para uma transferência ou para um pedido de baixa em análise. Resolva a reserva primeiro.`
        );
      }

      // ── EXCLUIR PNEU COM SALDO É UMA BAIXA ──────────────────────────
      // Apagar o documento tirava o saldo do sistema sem passar por ninguém —
      // era o atalho que furava a fila inteira. Agora o caminho é: pedir a baixa
      // das unidades, alguém aprovar, e só então excluir o cadastro vazio.
      // Excluir um produto ZERADO continua livre: não há estoque para perder.
      if ((Number(itemToDrop.quantity) || 0) > 0) {
        throw new Error(
          `Este pneu tem ${itemToDrop.quantity} un em estoque e por isso não pode ser excluído direto — ` +
          `excluir aqui tiraria ${itemToDrop.quantity} un do sistema sem ninguém conferir. ` +
          `Dê baixa nas unidades pelo módulo de Saída, espere a aprovação, e então exclua o cadastro zerado.`
        );
      }

      const batch = writeBatch(db);
      const itemDocRef = doc(db, "stock", itemId);
      const movementRef = doc(collection(db, "movements"));

      batch.delete(itemDocRef);

      batch.set(movementRef, {
        sku: itemToDrop.sku,
        brand: itemToDrop.brand,
        model: itemToDrop.model,
        size: itemToDrop.size,
        type: "SAIDA",
        quantity: -itemToDrop.quantity,
        balanceAfter: 0,
        companyId: itemToDrop.companyId || user.companyId || "",
        companyName: itemToDrop.companyName || user.companyName || "",
        userId: user.uid,
        userEmail: user.email,
        timestamp: serverTimestamp(),
        reason: "Exclusão permanente do produto do sistema"
      });

      await batch.commit();

      // As fotos saem DEPOIS, fora do lote: se a limpeza falhar, o pneu já foi
      // excluído do mesmo jeito (uma foto que sobra não aparece em lugar nenhum).
      if ((Number(itemToDrop.photoCount) || 0) > 0) {
        await deleteProductPhotosDoc(itemId);
      }
      // Custo guardado fora do catálogo (stock_costs): mesma limpeza à parte.
      if (privateCosts.has(itemId)) {
        deletePrivateCosts([itemId]).catch(err => console.warn("[CUSTO] custo guardado não apagado:", err));
      }
    } catch (err: any) {
      console.error("Erro ao excluir item:", err);
      throw new Error(err?.message || "Erro ao excluir produto.");
    }
  };

  // Remove individual movement log from audit history
  const handleDeleteMovementLog = async (logId: string) => {
    if (!user || user.role !== "admin") return;
    try {
      await deleteDoc(doc(db, "movements", logId));
    } catch (err) {
      console.error("Erro ao excluir registro de auditoria:", err);
      throw new Error("Erro ao excluir registro.");
    }
  };

  // Clear all movement logs from database
  const handleClearMovementLogs = async () => {
    if (!user || user.role !== "admin") return;
    try {
      // Loop through and delete all movement documents in current state
      for (const log of movements) {
        await deleteDoc(doc(db, "movements", log.id));
      }
    } catch (err) {
      console.error("Erro ao limpar histórico de auditoria:", err);
      throw new Error("Erro ao limpar histórico.");
    }
  };

  // Clear stock items. Alimentadores are always scoped to their own company
  // (the `companyId` argument is ignored for them, same as before). Admins must
  // now pass an explicit `companyId` to wipe just that company — omitting it
  // wipes every company, which the confirmation modal only allows as a
  // deliberate, separately-selected choice (see StockTable.tsx), not the default
  // outcome of clicking "Apagar Estoque".
  const handleClearCompanyStock = async (companyId?: string) => {
    if (!user) return;
    // ── LIMPEZA DE ESTOQUE É SÓ DO ADMINISTRADOR ────────────────────
    // Antes o dono da loja podia apagar o próprio estoque inteiro num clique —
    // a maior baixa possível, sem conferência de ninguém. Como uma fila de
    // aprovação para centenas de itens de uma vez não teria como ser conferida
    // de verdade, a operação passou a exigir o administrador, que é quem
    // responde pelo sistema todo.
    if (user.role !== "admin") {
      throw new Error(
        "Apagar estoque em lote é uma operação do administrador. Para tirar pneus do seu estoque, " +
        "use o módulo de Saída — a baixa fica registrada, é conferida por outra pessoa e pode ser estornada."
      );
    }

    const scopedItems = user.role === "admin"
      ? (companyId ? stock.filter(item => item.companyId === companyId) : stock)
      : stock.filter(item => item.companyId === user.companyId);

    // Pneu reservado fica de fora da limpeza: apaga-lo deixaria o pedido que o
    // prendeu — reserva de cliente ou transferencia — apontando para o vazio.
    const reservedItems = scopedItems.filter(item => reservedQuantityOf(item) > 0);
    const itemsToClear = scopedItems.filter(item => reservedQuantityOf(item) === 0);

    if (scopedItems.length === 0) {
      throw new Error("Nenhum item localizado no estoque para apagar.");
    }
    if (itemsToClear.length === 0) {
      throw new Error(
        `Todos os ${reservedItems.length} produtos deste escopo estão presos por reservas de cliente, ` +
        `transferências ou pedidos de baixa em análise. Resolva-os nas abas Reservas e Aprovar Baixas ` +
        `antes de apagar o estoque.`
      );
    }

    // Delete in chunks of 400 documents to avoid the 500 document batch limit in Firestore
    const chunks: StockItem[][] = [];
    for (let i = 0; i < itemsToClear.length; i += 400) {
      chunks.push(itemsToClear.slice(i, i + 400));
    }

    for (const chunk of chunks) {
      const batch = writeBatch(db);
      chunk.forEach(item => {
        batch.delete(doc(db, "stock", item.id));

        // Log the deletion in movements
        const movementRef = doc(collection(db, "movements"));
        batch.set(movementRef, {
          sku: item.sku,
          brand: item.brand,
          model: item.model,
          size: item.size,
          type: "SAIDA",
          quantity: -item.quantity,
          balanceAfter: 0,
          companyId: item.companyId || user.companyId || "",
          companyName: item.companyName || user.companyName || "",
          userId: user.uid,
          userEmail: user.email,
          timestamp: serverTimestamp(),
          reason: `Exclusao em lote do estoque (${item.companyName || "empresa não identificada"}) por ${user.displayName}`
        });
      });
      await batch.commit();

      // Fotos dos pneus apagados: limpeza à parte, sem travar a exclusão.
      await Promise.all(
        chunk
          .filter(item => (Number(item.photoCount) || 0) > 0)
          .map(item => deleteProductPhotosDoc(item.id))
      );
      // Custo guardado (stock_costs) dos pneus apagados: idem.
      const costIds = chunk.filter(item => privateCosts.has(item.id)).map(item => item.id);
      if (costIds.length > 0) {
        await deletePrivateCosts(costIds).catch(err => console.warn("[CUSTO] custos guardados não apagados:", err));
      }
    }

    if (reservedItems.length > 0) {
      console.warn(
        `[ESTOQUE] ${reservedItems.length} produto(s) preservado(s) na limpeza por terem reserva de transferência ativa.`
      );
      alert(
        `Estoque apagado. ${reservedItems.length} produto(s) foram preservados porque estão presos por ` +
        `reservas de cliente, transferências ou pedidos de baixa — veja as abas Reservas e Aprovar Baixas.`
      );
    }
  };

  // ── RESTAURAÇÃO DE BACKUP ──────────────────────────────────────────
  //
  // ANTES esta função criava um documento NOVO para cada item do arquivo:
  // `doc(collection(db, "stock"))` gera um id aleatório, sempre. Não havia
  // busca por SKU, não havia substituição, não havia conferência. Restaurar
  // sobre um estoque que não estava vazio SOMAVA tudo de novo — o dono que
  // restaurasse "por garantia" depois de um susto ficava com o estoque dobrado,
  // sem como desfazer, porque os duplicados tinham ids diferentes e pareciam
  // produtos legítimos.
  //
  // AGORA cada item é casado por `companyId + sku` contra o estoque lido do
  // SERVIDOR (não o array em memória: restauração é operação de recuperação, e
  // o preço de uma leitura a mais não se compara ao de restaurar em cima de
  // dado velho). Existe → atualiza. Não existe → cria. Ambíguo → deixa de fora
  // e avisa.
  //
  // `dryRun` devolve o mesmo relatório sem gravar nada: é o que a tela mostra
  // para a pessoa conferir ANTES de confirmar.
  //
  // ── Por que é só do administrador ─────────────────────────────────
  // Uma restauração pode DIMINUIR saldo, e a regra do Firestore agora recusa
  // qualquer queda de `quantity` que não venha acompanhada de queda de
  // `reservedQuantity` — é a trava que obriga toda baixa a passar pela fila de
  // aprovação. Para o dono da loja, metade das restaurações falharia no meio,
  // deixando um estado pior que o inicial. O administrador passa pela trava, e
  // a operação é da mesma família da limpeza de estoque em lote, que já é
  // exclusiva dele.
  const handleRestoreBackup = async (
    backupItems: any[],
    dryRun: boolean = false
  ): Promise<RestoreResult> => {
    if (!user) throw new Error("Sessão expirada. Faça login novamente.");
    if (user.role !== "admin") {
      throw new Error(
        "Restaurar backup é uma operação do administrador. Ela pode reduzir saldo, e " +
        "reduzir saldo fora da fila de aprovação é exatamente o que o sistema passou a impedir."
      );
    }

    if (!Array.isArray(backupItems) || backupItems.length === 0) {
      throw new Error("Arquivo de backup vazio ou inválido.");
    }

    // Estoque atual, lido do servidor. A chave é companyId + sku: é o par que
    // identifica "o mesmo pneu" entre o arquivo e o banco.
    const liveSnap = await getDocs(collection(db, "stock"));
    const byKey = new Map<string, { ref: any; data: any; count: number }>();
    liveSnap.forEach(d => {
      const data: any = d.data();
      const key = `${data.companyId || ""}|${String(data.sku || "").trim().toUpperCase()}`;
      const found = byKey.get(key);
      if (found) {
        // Dois documentos com o MESMO sku na MESMA empresa. O sistema permite
        // (sku não é chave única), mas aqui não dá para adivinhar qual é o certo.
        found.count += 1;
      } else {
        byKey.set(key, { ref: d.ref, data, count: 1 });
      }
    });

    const report: RestorePreviewItem[] = [];
    const writes: { kind: "CRIAR" | "ATUALIZAR"; ref: any; item: any; live?: any }[] = [];
    const seenInFile = new Set<string>();

    for (const item of backupItems) {
      const sku = String(item?.sku || "").trim();
      const companyId = item?.companyId || user.companyId || "";
      const companyName = item?.companyName || user.companyName || "";
      const backupQuantity = Number(item?.quantity) || 0;
      const key = `${companyId}|${sku.toUpperCase()}`;

      if (!sku) {
        report.push({
          sku: "(sem código)", companyName, currentQuantity: null, backupQuantity,
          action: "IGNORAR", note: "Item do arquivo sem código — não dá para casar com o estoque."
        });
        continue;
      }

      // O mesmo pneu duas vezes DENTRO do arquivo: aplicar os dois faria o
      // segundo sobrescrever o primeiro, com o total errado no meio.
      if (seenInFile.has(key)) {
        report.push({
          sku, companyName, currentQuantity: null, backupQuantity,
          action: "IGNORAR", note: "Repetido no próprio arquivo de backup — só a primeira linha foi usada."
        });
        continue;
      }
      seenInFile.add(key);

      const live = byKey.get(key);

      if (live && live.count > 1) {
        report.push({
          sku, companyName, currentQuantity: Number(live.data.quantity) || 0, backupQuantity,
          action: "IGNORAR",
          note: `Existem ${live.count} cadastros com este código nesta empresa — resolva a duplicidade antes de restaurar.`
        });
        continue;
      }

      if (live) {
        const currentQuantity = Number(live.data.quantity) || 0;
        const reserved = reservedQuantityOf(live.data);

        // Restaurar nunca solta um pneu já prometido. Se o backup traz um saldo
        // menor do que o que está reservado hoje, o piso é a reserva.
        const target = Math.max(backupQuantity, reserved);
        const note = target !== backupQuantity
          ? `Backup pedia ${backupQuantity} un, mas ${reserved} un estão reservadas — gravado ${target} un.`
          : undefined;

        report.push({ sku, companyName, currentQuantity, backupQuantity, action: "ATUALIZAR", note });
        writes.push({ kind: "ATUALIZAR", ref: live.ref, item, live: { ...live.data, __target: target } });
      } else {
        report.push({ sku, companyName, currentQuantity: null, backupQuantity, action: "CRIAR" });
        writes.push({ kind: "CRIAR", ref: doc(collection(db, "stock")), item });
      }
    }

    const result: RestoreResult = {
      created: report.filter(r => r.action === "CRIAR").length,
      updated: report.filter(r => r.action === "ATUALIZAR").length,
      skipped: report.filter(r => r.action === "IGNORAR").length,
      items: report
    };

    // Conferência antes de gravar: devolve o mesmo relatório sem tocar no banco.
    if (dryRun) return result;

    // Cada item escreve 2 documentos (estoque + movimento); o limite do lote é 500.
    for (let i = 0; i < writes.length; i += 200) {
      const chunk = writes.slice(i, i + 200);
      const batch = writeBatch(db);

      for (const w of chunk) {
        const item = w.item;
        const companyId = item?.companyId || user.companyId || "";
        const companyName = item?.companyName || user.companyName || "";
        const backupQuantity = Number(item?.quantity) || 0;

        if (w.kind === "ATUALIZAR") {
          const target = Number(w.live.__target) || 0;
          const before = Number(w.live.quantity) || 0;

          // `reservedQuantity` NÃO entra na escrita: ele é o estado de hoje, não
          // do dia do backup. Sobrescrevê-lo soltaria pneus prometidos a
          // clientes e a pedidos em aberto.
          batch.update(w.ref, {
            sku: item.sku,
            brand: item.brand || w.live.brand || "",
            model: item.model || w.live.model || "",
            size: item.size || w.live.size || "",
            quantity: target,
            price: Number(item.price) || 0,
            priceCash: Number(item.priceCash || item.price) || 0,
            priceInstallment: Number(item.priceInstallment || item.price) || 0,
            costPrice: Number(item.costPrice) || 0,
            notes: item.notes || "",
            description: item.description || w.live.description || "",
            imageUrl: item.imageUrl || w.live.imageUrl || "",
            updatedAt: serverTimestamp()
          });

          const diff = target - before;
          const movementRef = doc(collection(db, "movements"));
          batch.set(movementRef, {
            sku: item.sku,
            brand: item.brand || "",
            model: item.model || "",
            size: item.size || "",
            type: diff > 0 ? "ENTRADA" : diff < 0 ? "SAIDA" : "AJUSTE",
            quantity: diff,
            balanceAfter: target,
            companyId,
            companyName,
            userId: user.uid,
            userEmail: user.email,
            timestamp: serverTimestamp(),
            reason: `Restauração de backup por ${user.displayName} — saldo ${before} → ${target}`,
            stockItemId: w.ref.id
          });
        } else {
          batch.set(w.ref, {
            sku: item.sku,
            brand: item.brand || "Desconhecida",
            model: item.model || "Produto Restaurado",
            size: item.size || "—",
            quantity: backupQuantity,
            price: Number(item.price) || 0,
            priceCash: Number(item.priceCash || item.price) || 0,
            priceInstallment: Number(item.priceInstallment || item.price) || 0,
            costPrice: Number(item.costPrice) || 0,
            notes: item.notes || "",
            description: item.description || "Restaurado via backup",
            imageUrl: item.imageUrl || "",
            companyId,
            companyName,
            userId: user.uid,
            userEmail: user.email,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });

          const movementRef = doc(collection(db, "movements"));
          batch.set(movementRef, {
            sku: item.sku,
            brand: item.brand || "Desconhecida",
            model: item.model || "Restaurado",
            size: item.size || "—",
            type: "ENTRADA",
            quantity: backupQuantity,
            balanceAfter: backupQuantity,
            companyId,
            companyName,
            userId: user.uid,
            userEmail: user.email,
            timestamp: serverTimestamp(),
            reason: `Restauração de backup por ${user.displayName} — cadastro recriado`,
            stockItemId: w.ref.id
          });
        }
      }

      await batch.commit();
    }

    return result;
  };

  // ── SINCRONIZAÇÃO COM O RELATÓRIO DO ERP ───────────────────────────
  //
  // ANTES o botão "Injetar Estoque <loja>" só CADASTRAVA o que faltava: código
  // que já existia era pulado. Servia para a primeira carga, mas um relatório
  // ATUALIZADO não mudava nada do que já estava no sistema — saldo que caiu,
  // preço que mudou e produto que esgotou ficavam como estavam. Com o relatório
  // da SAJ de 14/10, seriam 46 produtos esgotados (144 un) continuando à venda.
  //
  // AGORA, com o arquivo no formato novo (que traz a hora do relatório), o
  // saldo e o preço do ERP passam a valer — somados ao que o sistema
  // movimentou depois da emissão. A conta inteira e as regras de segurança
  // estão em utils/erpSync.ts; aqui ficam só a leitura e a gravação.
  //
  // `dryRun` devolve a prévia sem gravar nada. Na gravação o cálculo é refeito
  // com o estoque lido de novo do servidor, e cada produto confere, dentro da
  // transação, se saldo e reserva ainda são os do cálculo: se mudaram no meio,
  // o produto fica de fora e é avisado (rodar de novo termina o serviço).
  //
  // Só do administrador, pelo mesmo motivo da restauração de backup: zerar e
  // reduzir saldo fora da fila de aprovação é o que as regras do Firestore
  // impedem para todo o resto.
  const handleSyncStoreStock = async (
    company: Company,
    file: ErpStockFile,
    dryRun: boolean = false
  ): Promise<ErpSyncResult> => {
    if (!user) throw new Error("Sessão expirada. Faça login novamente.");
    if (user.role !== "admin") {
      throw new Error(
        "Sincronizar o estoque com o ERP é uma operação do administrador: ela pode reduzir e zerar " +
        "saldo, e reduzir saldo fora da fila de aprovação é exatamente o que o sistema passou a impedir."
      );
    }
    if (!company?.id) throw new Error("Empresa inválida.");
    if (!file || file.items.length === 0) throw new Error("O arquivo do ERP está vazio.");

    // Estoque da loja, lido do SERVIDOR — não o array em memória.
    const liveSnap = await getDocs(query(collection(db, "stock"), where("companyId", "==", company.id)));
    // Custo de verdade: mora em `stock_costs` (privado) depois que o navegador
    // move — ver utils/privateCosts.ts. Se a regra ainda não estiver publicada,
    // a leitura falha e vale o que estiver no documento público. Sem isso, todo
    // produto seria visto como "sem custo" a cada clique.
    const costSnap = await getDocs(
      query(collection(db, PRIVATE_COSTS_COLLECTION), where("companyId", "==", company.id))
    ).catch(() => null);
    const savedCosts = new Map<string, number>();
    costSnap?.forEach(d => {
      const value = Number(d.data().costPrice) || 0;
      if (value > 0) savedCosts.set(d.id, value);
    });
    const live = liveSnap.docs.map(d => {
      const data = d.data();
      return toErpLiveDoc(d.id, data, savedCosts.get(d.id) ?? (Number(data.costPrice) || 0));
    });

    // O que o sistema movimentou nesta loja depois da emissão do relatório.
    const reportMs = erpReportMillis(file.report);
    let movementDocs: any[] = [];
    if (reportMs > 0) {
      const movementsRef = collection(db, "movements");
      try {
        const snap = await getDocs(query(
          movementsRef,
          where("companyId", "==", company.id),
          where("timestamp", ">", Timestamp.fromMillis(reportMs)),
          orderBy("timestamp", "desc")
        ));
        movementDocs = snap.docs.map(d => d.data());
      } catch (err: any) {
        // Sem o índice composto (companyId + timestamp, ver
        // firestore.indexes.json) a consulta falha com failed-precondition — o
        // mesmo caso tratado no listener de movimentos lá em cima. Traz a
        // empresa inteira; o filtro por data acontece em
        // collectActivityAfterReport. Mais leitura, mesmo resultado.
        if (err?.code !== "failed-precondition") throw err;
        movementDocs = (await getDocs(query(movementsRef, where("companyId", "==", company.id)))).docs.map(d => d.data());
      }
    }

    const plan = planErpSync(file, live, collectActivityAfterReport(movementDocs, reportMs));
    const syncId = `SYNC-${plan.prefix || "ERP"}-${Date.now().toString(36).toUpperCase()}`;
    const summaryArgs = { companyName: company.name, report: file.report, syncId };

    if (dryRun) return summarizeErpSync(plan, { ...summaryArgs, applied: false });

    const origin = file.report
      ? `Sincronização com o ERP (${file.report.system}, relatório de ${file.report.issuedAt})`
      : `Carga do estoque de ${company.name} (arquivo do ERP)`;
    const priceText = (p?: { cash: number; installment: number }) =>
      p ? `à vista ${formatBRL(p.cash)}, a prazo ${formatBRL(p.installment)}` : "";

    const writes = plan.entries.filter(e => isErpSyncWrite(e.action));
    // O id do cadastro novo nasce aqui, fora da transação: se ela for repetida
    // pelo Firestore (concorrência), o documento continua sendo o mesmo.
    const newRefs = new Map(writes.filter(e => e.action === "CRIAR").map(e => [e, doc(collection(db, "stock"))] as const));
    const conflicts: string[] = [];

    // Até 100 produtos por transação (cada um grava 2 documentos). Se uma
    // falhar, as anteriores ficam — e clicar de novo termina só o que faltou.
    for (let i = 0; i < writes.length; i += 100) {
      const chunk = writes.slice(i, i + 100);
      const chunkConflicts: string[] = [];

      await runTransaction(db, async (transaction) => {
        chunkConflicts.length = 0;

        // --- LEITURAS --- (em paralelo: todas terminam antes da 1ª escrita)
        const fresh = new Map<string, any>();
        const reads = await Promise.all(
          chunk
            .filter(e => e.action !== "CRIAR" && e.stockItemId)
            .map(async e => [e.stockItemId!, await transaction.get(doc(db, "stock", e.stockItemId!))] as const)
        );
        for (const [id, snap] of reads) fresh.set(id, snap.exists() ? snap.data() : null);

        // --- ESCRITAS ---
        for (const e of chunk) {
          const movementRef = doc(collection(db, "movements"));

          if (e.action === "CRIAR") {
            const item = e.fileItem!;
            const ref = newRefs.get(e)!;
            const quantity = e.targetQuantity ?? 0;
            const cash = e.priceAfter?.cash ?? 0;
            const installment = e.priceAfter?.installment ?? 0;
            transaction.set(ref, {
              sku: item.sku,
              brand: item.brand || "",
              model: item.model || "",
              size: item.size || "—",
              quantity,
              price: Number(item.price ?? cash) || 0,
              priceCash: cash,
              priceInstallment: installment,
              costPrice: Number(item.costPrice) || 0,
              notes: item.notes || "",
              description: item.description || "",
              imageUrl: "",
              companyId: company.id,
              companyName: company.name,
              userId: user.uid,
              userEmail: user.email,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp()
            });
            transaction.set(movementRef, {
              sku: item.sku,
              brand: item.brand || "",
              model: item.model || "",
              size: item.size || "—",
              type: "IMPORTACAO",
              quantity,
              balanceAfter: quantity,
              companyId: company.id,
              companyName: company.name,
              userId: user.uid,
              userEmail: user.email,
              timestamp: serverTimestamp(),
              reason: `${origin} — produto novo: ${quantity} un`,
              stockItemId: ref.id,
              erpSyncId: syncId,
              erpReportAt: file.report?.issuedAtISO || ""
            });
            continue;
          }

          const data = fresh.get(e.stockItemId!);
          const before = Number(data?.quantity) || 0;
          // Saldo ou reserva mudou entre o cálculo e agora: a conta deste
          // produto está velha. Fica de fora e volta para a lista.
          if (!data || before !== e.currentQuantity || reservedQuantityOf(data) !== (e.reservedQuantity ?? 0)) {
            chunkConflicts.push(e.sku);
            continue;
          }

          const target = e.targetQuantity ?? before;
          const update: Record<string, any> = { updatedAt: serverTimestamp() };
          if (target !== before) update.quantity = target;
          if (e.priceChanged && e.priceAfter) {
            update.priceCash = e.priceAfter.cash;
            update.priceInstallment = e.priceAfter.installment;
            update.price = e.priceAfter.cash;
          }
          // Só preenche custo que está vazio. A tela de Cadastros grava o custo
          // no produto e o efeito "guardar custo" o move para stock_costs
          // (utils/privateCosts.ts) — mesmo caminho de todas as outras telas.
          if (e.costChanged && e.costAfter !== undefined) update.costPrice = e.costAfter;
          transaction.update(doc(db, "stock", e.stockItemId!), update);

          const parts: string[] = [];
          if (target !== before) {
            parts.push(
              (e.action === "ZERAR" ? "fora do relatório (saldo 0 no ERP): " : "") +
              `saldo ${before} → ${target} un` +
              (e.movedAfterReport !== 0
                ? ` (ERP ${e.reportQuantity ?? 0} ${e.movedAfterReport > 0 ? "+" : "−"} ` +
                  `${Math.abs(e.movedAfterReport)} movimentadas no sistema depois do relatório)`
                : "")
            );
          }
          if (e.priceChanged) parts.push(`preço: ${priceText(e.priceBefore)} → ${priceText(e.priceAfter)}`);
          if (e.costChanged) {
            parts.push(
              `custo: ${e.costBefore ? formatBRL(e.costBefore) : "sem custo"} → ${formatBRL(e.costAfter ?? 0)}`
            );
          }

          // AJUSTE, e não ENTRADA/SAÍDA: a diferença é acerto de inventário
          // contra o ERP, não uma venda ou compra feita agora. Gravada como
          // SAÍDA, entraria no gráfico de saídas e no ranking de medidas mais
          // vendidas (Histórico por Medida).
          transaction.set(movementRef, {
            sku: data.sku || e.sku,
            brand: data.brand || "",
            model: data.model || "",
            size: data.size || "",
            type: "AJUSTE",
            quantity: target - before,
            balanceAfter: target,
            companyId: data.companyId || company.id,
            companyName: data.companyName || company.name,
            userId: user.uid,
            userEmail: user.email,
            timestamp: serverTimestamp(),
            reason: `${origin} — ${parts.join(" · ")}`,
            stockItemId: e.stockItemId,
            erpSyncId: syncId,
            erpReportAt: file.report?.issuedAtISO || ""
          });
        }
      });

      conflicts.push(...chunkConflicts);
    }

    return summarizeErpSync(plan, { ...summaryArgs, applied: true, conflicts });
  };

  // Add a new company/branch (creates a new column in unified stock)
  const handleAddCompany = async (name: string, description: string = "") => {
    if (!user || user.role !== "admin") return;
    try {
      await addDoc(collection(db, "companies"), {
        name,
        description,
        createdAt: serverTimestamp()
      });
    } catch (e) {
      console.error("Erro ao adicionar empresa:", e);
      throw new Error("Erro ao salvar empresa no banco de dados.");
    }
  };

  // ─────────────────────────────────────────────────────────────────
  // Módulo de Entrada e Saída de Pneus (StockFlow)
  // ─────────────────────────────────────────────────────────────────

  // Grava uma operação inteira (vários pneus de uma vez) dentro de uma única
  // transação: lê o saldo atual de cada item, valida, e só então aplica as
  // atualizações de estoque + os registros de histórico. Assim uma saída nunca
  // derruba o saldo abaixo de zero mesmo com duas pessoas operando ao mesmo tempo.
  const handleRegisterStockFlow = async (payload: StockFlowPayload): Promise<StockFlowResult> => {
    if (!user) throw new Error("Sessão expirada. Faça login novamente.");
    if (user.role !== "admin" && user.role !== "alimentador") {
      throw new Error("Seu perfil não tem permissão para movimentar o estoque.");
    }

    const inputs = (payload.items || []).filter(i => i && i.stockItemId && i.quantity > 0);
    if (inputs.length === 0) throw new Error("Selecione pelo menos um pneu para movimentar.");
    if (new Set(inputs.map(i => i.stockItemId)).size !== inputs.length) {
      throw new Error("O mesmo pneu foi adicionado duas vezes na operação.");
    }
    // Cada item gera 2 documentos (estoque + histórico); o limite do Firestore é 500.
    if (inputs.length > 100) {
      throw new Error("Máximo de 100 pneus por operação. Divida em mais de uma movimentação.");
    }

    // ── SAIDA NAO GRAVA MAIS AQUI ────────────────────────────────────
    // Toda saida passa pela fila de aprovacao: esta funcao abre o PEDIDO e
    // prende o pneu; quem tira do estoque e handleApproveStockExit, executado
    // por OUTRA pessoa. A ENTRADA continua direta — errar para mais aparece no
    // inventario, errar para menos some com o pneu.
    if (payload.type === "SAIDA") {
      const req = await handleRequestStockExit({
        origin: "BALCAO",
        items: inputs,
        reason: payload.reason,
        docNumber: payload.docNumber,
        partyName: payload.partyName,
        partyDoc: payload.partyDoc,
        vehiclePlate: payload.vehiclePlate,
        observation: payload.observation,
        payments: payload.payments,
        // Avaria/garantia declarados na abertura: viajam no pedido e só
        // viram movimento quando o dono aprova (handleApproveStockExit).
        ...occurrenceFieldsOf(payload)
      });
      // O retorno mantem o formato de StockFlowResult porque a tela de sucesso e
      // o comprovante ja o consomem — mas `pendingApproval` avisa que NADA saiu
      // do estoque ainda, e e o que faz a tela dizer "aguardando aprovacao" em
      // vez de imprimir um comprovante de baixa que nao aconteceu.
      return {
        operationId: req.id,
        type: "SAIDA",
        pendingApproval: true,
        items: req.items.map(i => ({
          sku: i.sku,
          brand: i.brand,
          model: i.model,
          size: i.size,
          quantity: i.quantity,
          balanceBefore: i.balanceAtRequest,
          balanceAfter: i.balanceAtRequest, // nada mudou: o pedido so prendeu
          unitPrice: i.unitPrice,
          totalAmount: i.unitPrice * i.quantity,
          companyName: req.companyName
        })),
        totalUnits: req.totalUnits,
        totalAmount: req.totalAmount,
        reason: req.reason,
        docNumber: (payload.docNumber || "").trim(),
        partyName: (payload.partyName || "").trim(),
        partyDoc: (payload.partyDoc || "").trim(),
        vehiclePlate: (payload.vehiclePlate || "").trim().toUpperCase(),
        observation: (payload.observation || "").trim(),
        companyName: req.companyName,
        userName: user.displayName,
        date: req.date,
        ...occurrenceFieldsOf(payload)
      };
    }

    const isEntry = payload.type === "ENTRADA";
    const operationId = `OP-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const reason = (payload.reason || "").trim() || (isEntry ? "Entrada de pneus" : "Saída de pneus");
    const docNumber = (payload.docNumber || "").trim();
    const partyName = (payload.partyName || "").trim();
    const partyDoc = (payload.partyDoc || "").trim();
    const vehiclePlate = (payload.vehiclePlate || "").trim().toUpperCase();
    const observation = (payload.observation || "").trim();
    const occurrence = occurrenceFieldsOf(payload);

    // Texto legível que aparece na coluna "Motivação" da Auditoria & Histórico.
    const detailParts = [reason];
    if (docNumber) detailParts.push(`${isEntry ? "NF" : "OS"} ${docNumber}`);
    if (partyName) detailParts.push(`${isEntry ? "Fornecedor" : "Cliente"}: ${partyName}`);
    if (vehiclePlate) detailParts.push(`Placa ${vehiclePlate}`);
    if (occurrence.damageType) detailParts.push(`Avaria: ${occurrence.damageType}`);
    if (occurrence.warrantyProtocol) detailParts.push(`Garantia ${occurrence.warrantyProtocol}`);
    const readableReason = `${isEntry ? "Entrada" : "Saída"} de pneus — ${detailParts.join(" • ")} (${operationId})`;

    const resultItems: StockFlowResultItem[] = [];
    let companyNameForReceipt = user.companyName || "Central Stoque";

    await runTransaction(db, async (transaction) => {
      resultItems.length = 0; // a transação pode ser reexecutada pelo Firestore

      // --- TODAS AS LEITURAS PRIMEIRO (exigência do Firestore) ---
      const pending: { ref: any; data: any; before: number; after: number; input: StockFlowItemInput }[] = [];
      for (const input of inputs) {
        const stockRef = doc(db, "stock", input.stockItemId);
        const snap = await transaction.get(stockRef);
        if (!snap.exists()) {
          throw new Error("Um dos pneus selecionados não existe mais no estoque. Atualize a tela e refaça a operação.");
        }
        const data: any = snap.data();
        const before = Number(data.quantity) || 0;
        const after = isEntry ? before + input.quantity : before - input.quantity;

        // Saldo LIVRE = saldo total menos o que esta reservado — para um cliente
        // (reserva de vendedor) ou para outra filial. A leitura vem de dentro da
        // transacao, entao duas baixas simultaneas nao conseguem furar a mesma reserva.
        const reserved = reservedQuantityOf(data);

        if (!isEntry && after < 0) {
          throw new Error(
            `Saldo insuficiente para ${data.sku || "o item"} (${data.brand || ""} ${data.size || ""}). ` +
            `Disponível: ${Math.max(0, before - reserved)} un, solicitado: ${input.quantity} un.`
          );
        }

        if (!isEntry && reserved > 0 && after < reserved) {
          throw new Error(
            `${reserved} un de ${data.sku || "este pneu"} (${data.brand || ""} ${data.size || ""}) estão ` +
            `PRESAS por uma reserva de cliente, uma transferência ou um pedido de baixa em análise, e ` +
            `não podem ser baixadas — veja as abas Reservas e Aprovar Baixas. ` +
            `Livre para saída: ${Math.max(0, before - reserved)} un, ` +
            `solicitado: ${input.quantity} un.`
          );
        }

        pending.push({ ref: stockRef, data, before, after, input });
      }

      // Processo de garantia: a leitura do caso vem ANTES de qualquer
      // escrita (exigência do Firestore) — a loja é a do primeiro item lido,
      // e o retorno de garantia atualiza o MESMO documento da saída.
      let warrantyCaseRef: any = null;
      let warrantyCaseSnap: any = null;
      if (occurrence.warrantyProtocol && pending.length) {
        const caseCompanyId = pending[0].data.companyId || user.companyId || "";
        warrantyCaseRef = doc(db, "warranty_cases", warrantyCaseId(caseCompanyId, occurrence.warrantyProtocol));
        warrantyCaseSnap = await transaction.get(warrantyCaseRef);
      }

      // --- DEPOIS TODAS AS ESCRITAS ---
      if (warrantyCaseRef && pending.length) {
        const existing = warrantyCaseSnap?.exists() ? warrantyCaseSnap.data() : null;
        const first = pending[0].data;
        transaction.set(warrantyCaseRef, {
          protocol: occurrence.warrantyProtocol,
          protocolKey: warrantyProtocolKey(occurrence.warrantyProtocol || ""),
          status: warrantyStatusOf(occurrence.warrantyStatus, existing?.status),
          supplierName: occurrence.warrantySupplier || existing?.supplierName || "",
          customerName: partyName || existing?.customerName || "",
          tireLabel: existing?.tireLabel || `${first.brand || ""} ${first.model || ""} ${first.size || ""} (${first.sku || ""})`.trim(),
          companyId: first.companyId || user.companyId || "",
          companyName: first.companyName || user.companyName || "",
          openedAt: existing?.openedAt || serverTimestamp(),
          createdAt: existing?.createdAt || serverTimestamp(),
          updatedByUid: user.uid,
          updatedByName: user.displayName,
          updatedAt: serverTimestamp()
        }, { merge: true });
      }

      for (const entry of pending) {
        const { ref, data, before, after, input } = entry;
        const unitPrice = Number(input.unitPrice) || 0;
        const totalAmount = unitPrice * input.quantity;
        const itemCompanyId = data.companyId || user.companyId || "";
        const itemCompanyName = data.companyName || user.companyName || "";
        if (itemCompanyName) companyNameForReceipt = itemCompanyName;

        transaction.update(ref, {
          quantity: after,
          updatedAt: serverTimestamp()
        });

        const movementRef = doc(collection(db, "movements"));
        transaction.set(movementRef, {
          sku: data.sku || "N/A",
          brand: data.brand || "N/A",
          model: data.model || "N/A",
          size: data.size || "N/A",
          type: payload.type,
          quantity: isEntry ? input.quantity : -input.quantity,
          balanceAfter: after,
          companyId: itemCompanyId,
          companyName: itemCompanyName,
          userId: user.uid,
          userEmail: user.email,
          timestamp: serverTimestamp(),
          reason: readableReason,
          stockItemId: input.stockItemId,
          operationId,
          operationReason: reason,
          docNumber,
          partyName,
          partyDoc,
          vehiclePlate,
          observation,
          unitPrice,
          totalAmount,
          ...occurrence
        });

        resultItems.push({
          sku: data.sku || "N/A",
          brand: data.brand || "N/A",
          model: data.model || "N/A",
          size: data.size || "N/A",
          quantity: input.quantity,
          balanceBefore: before,
          balanceAfter: after,
          unitPrice,
          totalAmount,
          companyName: itemCompanyName
        });
      }
    });

    return {
      operationId,
      type: payload.type,
      items: resultItems,
      totalUnits: resultItems.reduce((acc, i) => acc + i.quantity, 0),
      totalAmount: resultItems.reduce((acc, i) => acc + i.totalAmount, 0),
      reason,
      docNumber,
      partyName,
      partyDoc,
      vehiclePlate,
      observation,
      companyName: companyNameForReceipt,
      userName: user.displayName,
      date: formatDate(new Date()),
      ...occurrence
    };
  };

  // Estorno de uma operação do módulo (admin). Relê os movimentos daquela
  // operationId no servidor — nunca confia só no que está em memória — devolve
  // o saldo ao estado anterior e grava movimentos de estorno no histórico.
  // O registro original é preservado: auditoria não se apaga, se compensa.
  const handleReverseStockFlowOperation = async (operationId: string) => {
    if (!user || user.role !== "admin") {
      throw new Error("Apenas administradores podem estornar uma movimentação.");
    }
    if (!operationId) throw new Error("Operação inválida.");

    const movementsRef = collection(db, "movements");

    // Já existe estorno para esta operação?
    const existingReversal = await getDocs(query(movementsRef, where("reversalOf", "==", operationId)));
    if (!existingReversal.empty) {
      throw new Error("Esta operação já foi estornada anteriormente.");
    }

    const originalSnap = await getDocs(query(movementsRef, where("operationId", "==", operationId)));
    if (originalSnap.empty) {
      throw new Error("Não foi possível localizar os registros desta operação.");
    }

    const originalLogs = originalSnap.docs.map(d => ({ id: d.id, ...(d.data() as any) }));

    // Resolve a referência de estoque de cada item ANTES de abrir a transação
    // (mesmo padrão de handleSignReceipt): consultas por query não podem rodar
    // dentro dela. Operações gravadas pelo módulo trazem o stockItemId exato;
    // registros mais antigos caem no fallback por empresa + SKU.
    const resolvedRefs = new Map<string, any>();
    for (const log of originalLogs) {
      if (log.stockItemId) {
        resolvedRefs.set(log.id, doc(db, "stock", log.stockItemId));
        continue;
      }
      const stockDocs = await getDocs(query(
        collection(db, "stock"),
        where("companyId", "==", log.companyId || ""),
        where("sku", "==", log.sku || "")
      ));
      resolvedRefs.set(log.id, stockDocs.empty ? null : stockDocs.docs[0].ref);
    }

    await runTransaction(db, async (transaction) => {
      // --- LEITURAS ---
      const pending: { ref: any; log: any; after: number; exists: boolean }[] = [];
      for (const log of originalLogs) {
        const stockRef = resolvedRefs.get(log.id);
        if (!stockRef) {
          // Produto já excluído do estoque: o estorno vira apenas registro de auditoria.
          pending.push({ ref: null, log, after: 0, exists: false });
          continue;
        }
        const fresh = await transaction.get(stockRef);
        if (!fresh.exists()) {
          pending.push({ ref: null, log, after: 0, exists: false });
          continue;
        }
        const current = Number((fresh.data() as any)?.quantity) || 0;
        // O movimento original já vem com sinal (+ entrada / − saída): estornar é somar o inverso.
        const after = current - (Number(log.quantity) || 0);
        if (after < 0) {
          throw new Error(
            `Não é possível estornar: o saldo atual de ${log.sku} (${current} un) é menor que a quantidade da operação.`
          );
        }
        pending.push({ ref: stockRef, log, after, exists: true });
      }

      // --- ESCRITAS ---
      for (const entry of pending) {
        const { ref, log, after, exists } = entry;
        if (exists && ref) {
          transaction.update(ref, { quantity: after, updatedAt: serverTimestamp() });
        }

        const movementRef = doc(collection(db, "movements"));
        transaction.set(movementRef, {
          sku: log.sku || "N/A",
          brand: log.brand || "N/A",
          model: log.model || "N/A",
          size: log.size || "N/A",
          // O estorno inverte o tipo: estornar uma entrada é uma saída, e vice-versa.
          type: (Number(log.quantity) || 0) > 0 ? "SAIDA" : "ENTRADA",
          quantity: -(Number(log.quantity) || 0),
          balanceAfter: after,
          companyId: log.companyId || "",
          companyName: log.companyName || "",
          userId: user.uid,
          userEmail: user.email,
          timestamp: serverTimestamp(),
          reason: `Estorno da operação ${operationId} por ${user.displayName}${exists ? "" : " (produto não localizado no estoque — apenas registro)"}`,
          operationId: `EST-${operationId}`,
          operationReason: `Estorno da operação ${operationId}`,
          reversalOf: operationId,
          docNumber: log.docNumber || "",
          partyName: log.partyName || "",
          partyDoc: log.partyDoc || "",
          vehiclePlate: log.vehiclePlate || "",
          observation: "",
          unitPrice: Number(log.unitPrice) || 0,
          totalAmount: Number(log.totalAmount) || 0
        });
      }
    });
  };

  // ─────────────────────────────────────────────────────────────────
  // FILA DE APROVAÇÃO DE BAIXA
  //
  // Nenhuma saída reduz estoque direto. As telas abrem um PEDIDO, o pneu é
  // preso na mesma transação, e uma SEGUNDA pessoa aplica a baixa.
  // ─────────────────────────────────────────────────────────────────

  // Abre o pedido e PRENDE o pneu. Uma transação só: se o saldo livre não
  // cobrir, nada é gravado e o pedido não chega a existir.
  const handleRequestStockExit = async (payload: StockExitPayload): Promise<StockExitResult> => {
    if (!user) throw new Error("Sessão expirada. Faça login novamente.");

    const inputs = (payload.items || []).filter(i => i && i.stockItemId && i.quantity > 0);
    if (inputs.length === 0) throw new Error("Selecione pelo menos um pneu para dar baixa.");
    if (new Set(inputs.map(i => i.stockItemId)).size !== inputs.length) {
      throw new Error("O mesmo pneu foi adicionado duas vezes no pedido.");
    }
    if (inputs.length > 100) {
      throw new Error("Máximo de 100 pneus por pedido. Divida em mais de um.");
    }

    const exitRef = doc(collection(db, "stock_exits"));
    const resultItems: StockExitItem[] = [];
    let companyId = user.companyId || "";
    let companyName = user.companyName || "";

    await runTransaction(db, async (transaction) => {
      resultItems.length = 0; // a transação pode ser reexecutada pelo Firestore

      // --- LEITURAS ---
      const pending: { ref: any; data: any; input: { stockItemId: string; quantity: number; unitPrice?: number } }[] = [];
      for (const input of inputs) {
        const stockRef = doc(db, "stock", input.stockItemId);
        const snap = await transaction.get(stockRef);
        if (!snap.exists()) {
          throw new Error("Um dos pneus selecionados não existe mais no estoque. Atualize a tela e refaça o pedido.");
        }
        const data: any = snap.data();
        const balance = Number(data.quantity) || 0;
        const reserved = reservedQuantityOf(data);
        const free = balance - reserved;

        // O saldo LIVRE é o que importa: o que já está preso por outro pedido de
        // baixa, por uma reserva de cliente ou por uma transferência não pode ser
        // prometido de novo.
        if (input.quantity > free) {
          throw new Error(
            `Saldo livre insuficiente para ${data.sku || "o item"} (${data.brand || ""} ${data.size || ""}). ` +
            `Em estoque: ${balance} un, já reservadas: ${reserved} un, livre: ${Math.max(0, free)} un, ` +
            `pedido: ${input.quantity} un.`
          );
        }

        pending.push({ ref: stockRef, data, input });
      }

      // --- ESCRITAS ---
      for (const entry of pending) {
        const { ref, data, input } = entry;
        const balance = Number(data.quantity) || 0;
        const reserved = reservedQuantityOf(data);

        // Prende o pneu. `quantity` NÃO muda — o pneu continua fisicamente na
        // loja; ele só deixa de estar disponível para outra promessa.
        transaction.update(ref, {
          reservedQuantity: reserved + input.quantity,
          updatedAt: serverTimestamp()
        });

        if (data.companyId) {
          companyId = data.companyId;
          companyName = data.companyName || companyName;
        }

        resultItems.push({
          stockItemId: input.stockItemId,
          sku: data.sku || "N/A",
          brand: data.brand || "N/A",
          model: data.model || "N/A",
          size: data.size || "N/A",
          quantity: input.quantity,
          unitPrice: Number(input.unitPrice) || 0,
          balanceAtRequest: balance
        });
      }

      transaction.set(exitRef, {
        companyId,
        companyName,
        origin: payload.origin,
        items: resultItems,
        totalUnits: resultItems.reduce((acc, i) => acc + i.quantity, 0),
        totalAmount: resultItems.reduce((acc, i) => acc + i.unitPrice * i.quantity, 0),
        reason: (payload.reason || "").trim() || "Saída de pneus",
        docNumber: (payload.docNumber || "").trim(),
        partyName: (payload.partyName || "").trim(),
        partyDoc: (payload.partyDoc || "").trim(),
        vehiclePlate: (payload.vehiclePlate || "").trim().toUpperCase(),
        observation: (payload.observation || "").trim(),
        // Avaria/garantia declarados na abertura do pedido.
        ...occurrenceFieldsOf(payload),
        // Formas de pagamento da venda (operação inteira); só valem para
        // saída "Venda". Sanitizadas; vazio = forma não informada.
        ...(payload.reason?.trim() === "Venda" && sanitizePayments(payload.payments).length
          ? { payments: sanitizePayments(payload.payments) }
          : {}),
        status: "PENDENTE",
        requestedByUid: user.uid,
        requestedByEmail: user.email,
        requestedByName: user.displayName,
        requestedByRole: user.role,
        requestedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    });

    return {
      id: exitRef.id,
      totalUnits: resultItems.reduce((acc, i) => acc + i.quantity, 0),
      totalAmount: resultItems.reduce((acc, i) => acc + i.unitPrice * i.quantity, 0),
      companyName,
      items: resultItems,
      reason: (payload.reason || "").trim() || "Saída de pneus",
      requestedByName: user.displayName,
      date: formatDate(new Date())
    };
  };

  // APLICA a baixa. Só aqui `quantity` cai — e cai junto com `reservedQuantity`,
  // na mesma escrita. É esse par que as regras do Firestore exigem como prova de
  // que a saída passou pela fila.
  const handleApproveStockExit = async (exitId: string): Promise<StockFlowResult> => {
    if (!user) throw new Error("Sessão expirada. Faça login novamente.");

    const operationId = `OP-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const resultItems: StockFlowResultItem[] = [];
    let head: any = null;

    await runTransaction(db, async (transaction) => {
      resultItems.length = 0;

      const exitRef = doc(db, "stock_exits", exitId);
      const exitSnap = await transaction.get(exitRef);
      if (!exitSnap.exists()) throw new Error("Este pedido não existe mais.");
      const exitData: any = exitSnap.data();
      head = exitData;

      if (exitData.status !== "PENDENTE") {
        throw new Error(
          exitData.status === "APROVADO"
            ? "Este pedido já foi aprovado — a baixa já está no estoque."
            : `Este pedido já foi ${String(exitData.status).toLowerCase()} e não pode mais ser aprovado.`
        );
      }
      // O DONO da loja confirma as próprias baixas — ver canReviewStockExit em
      // types.ts para o porquê. Quem não é dono daquela loja (nem admin) não
      // aprova nada, nem o que ele mesmo abriu.
      if (!canReviewStockExit({ ...exitData, status: "PENDENTE" }, user)) {
        throw new Error("Seu perfil não pode aprovar baixas desta loja.");
      }

      const items: StockExitItem[] = exitData.items || [];
      if (items.length === 0) throw new Error("Pedido sem itens.");

      // --- LEITURAS ---
      const pending: { ref: any; data: any; item: StockExitItem; after: number; afterReserved: number }[] = [];
      for (const item of items) {
        const stockRef = doc(db, "stock", item.stockItemId);
        const snap = await transaction.get(stockRef);
        if (!snap.exists()) {
          throw new Error(
            `O pneu ${item.sku} não existe mais no estoque — ele foi excluído depois que o pedido foi aberto. ` +
            `Recuse este pedido e refaça a operação.`
          );
        }
        const data: any = snap.data();
        const balance = Number(data.quantity) || 0;
        const reserved = reservedQuantityOf(data);

        const after = balance - item.quantity;
        if (after < 0) {
          throw new Error(
            `Saldo insuficiente para ${item.sku}: há ${balance} un e o pedido baixa ${item.quantity} un. ` +
            `Recuse o pedido e refaça com a quantidade certa.`
          );
        }

        pending.push({
          ref: stockRef,
          data,
          item,
          after,
          // A reserva DESTE pedido some (virou saída real); a de outros pedidos fica.
          afterReserved: Math.max(0, reserved - item.quantity)
        });
      }

      // Processo de garantia (se o pedido é de garantia): leitura do caso
      // antes das escritas, como na entrada — a aprovação é o momento em
      // que o processo nasce no acompanhamento.
      const exitOccurrence = occurrenceFieldsOf(exitData);
      let warrantyCaseRef: any = null;
      let warrantyCaseSnap: any = null;
      if (exitOccurrence.warrantyProtocol) {
        const caseCompanyId = exitData.companyId || "";
        warrantyCaseRef = doc(db, "warranty_cases", warrantyCaseId(caseCompanyId, exitOccurrence.warrantyProtocol));
        warrantyCaseSnap = await transaction.get(warrantyCaseRef);
      }

      // --- ESCRITAS ---
      if (warrantyCaseRef) {
        const existing = warrantyCaseSnap?.exists() ? warrantyCaseSnap.data() : null;
        const firstItem = items[0];
        transaction.set(warrantyCaseRef, {
          protocol: exitOccurrence.warrantyProtocol,
          protocolKey: warrantyProtocolKey(exitOccurrence.warrantyProtocol || ""),
          status: warrantyStatusOf(exitOccurrence.warrantyStatus, existing?.status),
          supplierName: exitOccurrence.warrantySupplier || existing?.supplierName || "",
          customerName: exitData.partyName || existing?.customerName || "",
          tireLabel: existing?.tireLabel || (firstItem ? `${firstItem.brand || ""} ${firstItem.model || ""} ${firstItem.size || ""} (${firstItem.sku || ""})`.trim() : ""),
          companyId: exitData.companyId || "",
          companyName: exitData.companyName || "",
          openedAt: existing?.openedAt || serverTimestamp(),
          createdAt: existing?.createdAt || serverTimestamp(),
          updatedByUid: user.uid,
          updatedByName: user.displayName,
          updatedAt: serverTimestamp()
        }, { merge: true });
      }

      for (const entry of pending) {
        const { ref, data, item, after, afterReserved } = entry;

        transaction.update(ref, {
          quantity: after,
          reservedQuantity: afterReserved,
          updatedAt: serverTimestamp()
        });

        const readable =
          `Saída aprovada — ${exitData.reason}` +
          (exitData.docNumber ? ` • OS ${exitData.docNumber}` : "") +
          (exitData.partyName ? ` • Cliente: ${exitData.partyName}` : "") +
          (exitData.vehiclePlate ? ` • Placa ${exitData.vehiclePlate}` : "") +
          (exitOccurrence.damageType ? ` • Avaria: ${exitOccurrence.damageType}` : "") +
          (exitOccurrence.warrantyProtocol ? ` • Garantia ${exitOccurrence.warrantyProtocol}` : "") +
          ` • pedido por ${exitData.requestedByName}, aprovado por ${user.displayName} (${operationId})`;

        const movementRef = doc(collection(db, "movements"));
        transaction.set(movementRef, {
          sku: item.sku,
          brand: item.brand,
          model: item.model,
          size: item.size,
          type: "SAIDA",
          quantity: -item.quantity,
          balanceAfter: after,
          companyId: data.companyId || exitData.companyId || "",
          companyName: data.companyName || exitData.companyName || "",
          userId: user.uid,
          userEmail: user.email,
          timestamp: serverTimestamp(),
          reason: readable,
          stockItemId: item.stockItemId,
          operationId,
          operationReason: exitData.reason,
          docNumber: exitData.docNumber || "",
          partyName: exitData.partyName || "",
          partyDoc: exitData.partyDoc || "",
          vehiclePlate: exitData.vehiclePlate || "",
          observation: exitData.observation || "",
          ...exitOccurrence,
          unitPrice: Number(item.unitPrice) || 0,
          totalAmount: (Number(item.unitPrice) || 0) * item.quantity,
          // Formas de pagamento da venda (operação inteira, não por pneu):
          // replicadas em cada movimento; os relatórios contam uma vez por
          // operação. Ausente = forma não informada.
          ...(exitData.reason === "Venda" && Array.isArray(exitData.payments) && exitData.payments.length
            ? { payments: exitData.payments }
            : {}),
          // Rastro dos dois lados: quem pediu e quem liberou ficam no próprio
          // movimento, não só no pedido.
          exitRequestId: exitId,
          requestedByUid: exitData.requestedByUid,
          requestedByName: exitData.requestedByName,
          approvedByUid: user.uid,
          approvedByName: user.displayName
        });

        resultItems.push({
          sku: item.sku,
          brand: item.brand,
          model: item.model,
          size: item.size,
          quantity: item.quantity,
          balanceBefore: Number(data.quantity) || 0,
          balanceAfter: after,
          unitPrice: Number(item.unitPrice) || 0,
          totalAmount: (Number(item.unitPrice) || 0) * item.quantity,
          companyName: data.companyName || exitData.companyName || ""
        });
      }

      transaction.update(exitRef, {
        status: "APROVADO",
        reviewedByUid: user.uid,
        reviewedByName: user.displayName,
        reviewedAt: serverTimestamp(),
        operationId,
        updatedAt: serverTimestamp()
      });
    });

    return {
      operationId,
      type: "SAIDA",
      items: resultItems,
      totalUnits: resultItems.reduce((acc, i) => acc + i.quantity, 0),
      totalAmount: resultItems.reduce((acc, i) => acc + i.totalAmount, 0),
      reason: head?.reason || "",
      docNumber: head?.docNumber || "",
      partyName: head?.partyName || "",
      partyDoc: head?.partyDoc || "",
      vehiclePlate: head?.vehiclePlate || "",
      observation: head?.observation || "",
      companyName: head?.companyName || user.companyName || "",
      userName: user.displayName,
      date: formatDate(new Date()),
      ...occurrenceFieldsOf(head)
    };
  };

  // Recusa ou cancelamento: os dois SOLTAM o pneu de volta. A diferença é quem
  // pode fazer — quem aprova recusa, quem pediu cancela — e o que fica escrito.
  const releaseStockExit = async (
    exitId: string,
    nextStatus: "RECUSADO" | "CANCELADO",
    note: string
  ) => {
    if (!user) throw new Error("Sessão expirada. Faça login novamente.");

    await runTransaction(db, async (transaction) => {
      const exitRef = doc(db, "stock_exits", exitId);
      const exitSnap = await transaction.get(exitRef);
      if (!exitSnap.exists()) throw new Error("Este pedido não existe mais.");
      const exitData: any = exitSnap.data();

      if (exitData.status !== "PENDENTE") {
        throw new Error(`Este pedido já foi ${String(exitData.status).toLowerCase()} e não pode mais ser alterado.`);
      }

      if (nextStatus === "RECUSADO") {
        if (!canReviewStockExit({ ...exitData, status: "PENDENTE" }, user)) {
          throw new Error("Seu perfil não pode recusar baixas desta loja.");
        }
      } else if (exitData.requestedByUid !== user.uid && user.role !== "admin") {
        throw new Error("Só quem abriu o pedido (ou um administrador) pode cancelá-lo.");
      }

      const items: StockExitItem[] = exitData.items || [];

      // --- LEITURAS ---
      const pending: { ref: any; afterReserved: number }[] = [];
      for (const item of items) {
        const stockRef = doc(db, "stock", item.stockItemId);
        const snap = await transaction.get(stockRef);
        // Pneu excluído no meio do caminho: não há reserva para devolver, e o
        // pedido morre assim mesmo — não pode ficar preso por um documento que
        // não existe mais.
        if (!snap.exists()) continue;
        const reserved = reservedQuantityOf(snap.data());
        pending.push({ ref: stockRef, afterReserved: Math.max(0, reserved - item.quantity) });
      }

      // --- ESCRITAS ---
      for (const entry of pending) {
        transaction.update(entry.ref, {
          reservedQuantity: entry.afterReserved,
          updatedAt: serverTimestamp()
        });
      }

      transaction.update(exitRef, {
        status: nextStatus,
        reviewedByUid: user.uid,
        reviewedByName: user.displayName,
        reviewedAt: serverTimestamp(),
        reviewNote: (note || "").trim(),
        updatedAt: serverTimestamp()
      });
    });
  };

  const handleRejectStockExit = (exitId: string, note: string) => releaseStockExit(exitId, "RECUSADO", note);
  const handleCancelStockExit = (exitId: string, note: string) => releaseStockExit(exitId, "CANCELADO", note);

  // ─────────────────────────────────────────────────────────────────
  // Sugestões de compra (o que o balcão pediu e o estoque não tinha)
  //
  // Nada aqui toca em estoque, saldo ou reserva: é um recado com fila e
  // desfecho. Quem escreve é o vendedor (e o admin); quem fecha é o dono da
  // loja destinatária. As regras do Firestore repetem essa divisão — este
  // arquivo só se antecipa aos erros para não devolver um "Missing or
  // insufficient permissions" seco na cara do vendedor.
  // ─────────────────────────────────────────────────────────────────
  const handleCreateSuggestion = async (data: {
    companyId: string;
    companyName: string;
    size: string;
    brand?: string;
    model?: string;
    quantity: number;
    customerName?: string;
    customerContact?: string;
    note?: string;
  }) => {
    if (!user) return;

    const size = (data.size || "").trim();
    if (!size) {
      throw new Error("Informe pelo menos a medida do pneu que o cliente procurou.");
    }
    // A loja é o endereço do recado: sem ela nenhum dono recebe a sugestão, e o
    // documento ficaria órfão no banco (nenhuma consulta da aba o alcançaria).
    if (!data.companyId) {
      throw new Error("Escolha a loja que deve receber esta sugestão.");
    }
    const quantity = Number(data.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new Error("Informe quantas unidades o cliente queria (pelo menos 1).");
    }

    await addDoc(collection(db, "suggestions"), {
      companyId: data.companyId,
      companyName: data.companyName || "",
      size,
      brand: (data.brand || "").trim(),
      model: (data.model || "").trim(),
      quantity,
      customerName: (data.customerName || "").trim(),
      customerContact: (data.customerContact || "").trim(),
      note: (data.note || "").trim(),
      requestedByUid: user.uid,
      requestedByName: user.displayName,
      requestedByEmail: user.email,
      requestedByRole: user.role,
      requestedByCompanyId: user.companyId || "",
      requestedByCompanyName: user.companyName || "",
      status: "ABERTA",
      createdAt: serverTimestamp()
    });
  };

  // Desfecho dado pelo dono da loja. "Reabrir" volta para ABERTA e por isso
  // limpa quem resolveu: senão o cartão continuaria exibindo "atendida por
  // Fulano" embaixo de uma sugestão que está de novo na fila.
  const handleResolveSuggestion = async (
    id: string,
    status: SuggestionStatus,
    note: string
  ) => {
    if (!user) return;
    const reopening = status === "ABERTA";
    await updateDoc(doc(db, "suggestions", id), {
      status,
      resolvedAt: reopening ? null : serverTimestamp(),
      resolvedByUid: reopening ? "" : user.uid,
      resolvedByName: reopening ? "" : user.displayName,
      resolutionNote: reopening ? "" : (note || "").trim()
    });
  };

  const handleDeleteSuggestion = async (id: string) => {
    if (!user) return;
    await deleteDoc(doc(db, "suggestions", id));
  };

  // ─────────────────────────────────────────────────────────────────
  // Inter-company Transfer Orders: create, cancel, sign delivery/receipt, admin reversal
  // ─────────────────────────────────────────────────────────────────

  // Create a new transfer request (immediate or scheduled for later). O saldo so
  // SAI do estoque quando as assinaturas sao coletadas — mas um ENVIO da propria
  // loja ja nasce com a quantidade RESERVADA (ver `reserveOnCreate` abaixo), de
  // modo que o pneu prometido para a outra filial nao possa ser vendido no meio.
  const handleCreateTransfer = async (data: {
    items: { sourceStockItemId: string; sku: string; brand: string; model: string; size: string; quantity: number; }[];
    sourceCompanyId: string;
    sourceCompanyName: string;
    destinationCompanyId: string;
    destinationCompanyName: string;
    reason: string;
    scheduledFor: Date | null;
    // "ENVIO" (a origem despacha, fluxo historico) ou "SOLICITACAO" (o destino
    // pede e a origem decide). Ausente = ENVIO, para nao mexer em chamadas antigas.
    requestKind?: TransferRequestKind;
    // Reserva de cliente (destino CLIENTE_COMPANY_ID): quem vai levar o pneu.
    customerName?: string;
  }) => {
    if (!user) return;

    if (!data.items || data.items.length === 0) {
      throw new Error("Adicione pelo menos um item.");
    }
    for (const item of data.items) {
      if (!item.quantity || item.quantity <= 0) {
        throw new Error("A quantidade de todos os itens deve ser maior que zero.");
      }
    }
    if (!data.sourceCompanyId) {
      throw new Error("Selecione a empresa de origem.");
    }
    if (!data.destinationCompanyId || data.sourceCompanyId === data.destinationCompanyId) {
      throw new Error("Selecione uma empresa de destino diferente da empresa de origem.");
    }

    // Reserva de CLIENTE: o pneu nao vai para outra filial, vai para o cliente
    // final do vendedor. O destino e um sentinela sem empresa correspondente, e
    // por isso este pedido segue regras proprias (ver CLIENTE_COMPANY_ID em types.ts).
    const isCustomerOrder = data.destinationCompanyId === CLIENTE_COMPANY_ID;
    const customerName = (data.customerName || "").trim();

    if (isCustomerOrder) {
      if (user.role !== "vendedor" && user.role !== "admin") {
        throw new Error("Apenas vendedores podem reservar pneus para um cliente.");
      }
      if (!customerName) {
        throw new Error("Informe o nome do cliente para quem o pneu está sendo reservado.");
      }
      if (data.sourceCompanyId === CLIENTE_COMPANY_ID) {
        throw new Error("Selecione a loja de origem do pneu.");
      }
    } else {
      // Um operador sem empresa vinculada na credencial nao passa nas regras do
      // Firestore (que comparam a empresa do pedido com a do perfil). Sem esta
      // checagem o erro chegaria como um "Missing or insufficient permissions" seco.
      // O vendedor nao entra aqui: ele nunca cria transferencia entre filiais.
      if (user.role !== "admin" && !user.companyId) {
        throw new Error(
          "Seu usuário não está vinculado a nenhuma empresa. Peça ao administrador para definir a empresa da sua credencial em Operadores e Senhas e faça login novamente."
        );
      }
    }

    // A reserva de cliente e sempre imediata: nada de agendamento, e a loja de
    // origem decide na hora. Por isso ela ignora scheduledFor.
    const isScheduled = !isCustomerOrder && !!data.scheduledFor && data.scheduledFor.getTime() > Date.now();
    const requestKind: TransferRequestKind =
      isCustomerOrder || data.requestKind === "SOLICITACAO" ? "SOLICITACAO" : "ENVIO";

    // Uma SOLICITACAO entre filiais so pode partir de quem vai RECEBER — e o
    // pedido "me manda esses pneus". Quem envia por conta propria usa o fluxo de
    // ENVIO. A reserva de cliente e a excecao: quem pede e o vendedor, e o
    // "destino" e o balcao, nao uma empresa do sistema.
    if (requestKind === "SOLICITACAO" && !isCustomerOrder && user.role !== "admin" && data.destinationCompanyId !== user.companyId) {
      throw new Error("Uma solicitação só pode ser aberta pela empresa que vai receber os pneus.");
    }

    // Solicitacao nasce parada, aguardando o aval da origem. A reserva de cliente
    // tambem nasce em SOLICITADO — mas ja com o pneu preso (ver reserveOnCreate
    // logo abaixo): o que falta nela e a confirmacao, nao o bloqueio.
    const initialStatus = requestKind === "SOLICITACAO"
      ? "SOLICITADO"
      : (isScheduled ? "AGENDADO" : "PENDENTE");

    // ── Reserva ja no nascimento do pedido ──────────────────────────
    // Prender o saldo na MESMA transacao que cria o pedido e o ponto do modulo:
    // entre "separei o pneu" e "alguem confirmou" podem passar dias, e nesse
    // intervalo o balcao nao pode vender o que ja esta prometido.
    //
    // Reservam no nascimento:
    //   • ENVIO aberto pela PROPRIA loja de origem;
    //   • RESERVA DE CLIENTE de um vendedor — QUALQUER loja, inclusive a de
    //     outra filial. E o que faz o pneu aparecer como reservado para todo
    //     mundo no instante do pedido, antes de qualquer aprovacao. As regras do
    //     Firestore abrem `reservedQuantity` (e so ele) para o vendedor.
    //
    // Nao reserva aqui: o ENVIO cuja origem e outra loja, e a SOLICITACAO comum
    // entre filiais — nos dois o estoque nao e de quem esta pedindo, e a reserva
    // entra quando a origem aprova (handleApproveTransferRequest).
    const reserveOnCreate =
      isCustomerOrder ||
      (requestKind === "ENVIO" &&
        (user.role === "admin" || data.sourceCompanyId === user.companyId));

    const payload: Record<string, any> = {
      items: data.items,
      sourceCompanyId: data.sourceCompanyId,
      sourceCompanyName: data.sourceCompanyName,
      destinationCompanyId: data.destinationCompanyId,
      destinationCompanyName: data.destinationCompanyName,
      reason: data.reason?.trim() || "",
      // Na reserva de cliente fica registrado de qual loja o vendedor veio: a
      // loja que recebe o pedido precisa distinguir "vendedor da casa" de
      // "vendedor de outra filial pedindo meu pneu".
      ...(isCustomerOrder
        ? {
            customerName,
            requestedByCompanyId: user.companyId || "",
            requestedByCompanyName: user.companyName || ""
          }
        : {}),
      requestKind,
      reservation: null,
      status: initialStatus,
      scheduledFor: isScheduled ? data.scheduledFor : null,
      requestedByUid: user.uid,
      requestedByEmail: user.email,
      requestedByName: user.displayName,
      requestedAt: serverTimestamp(),
      delivery: null,
      receipt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };

    try {
      if (!reserveOnCreate) {
        await addDoc(collection(db, "transfers"), payload);
      } else {
        await runTransaction(db, async (transaction) => {
          // --- TODAS AS LEITURAS PRIMEIRO (exigencia do Firestore) ---
          // Reler o estoque aqui, em vez de confiar no que a tela mostrava, e o
          // que impede duas telas de reservarem o mesmo ultimo pneu: a transacao
          // refaz a conta com o saldo do servidor e uma das duas repete ou falha.
          const pending: { ref: any; nextReserved: number }[] = [];
          for (const item of data.items) {
            if (!item.sourceStockItemId) {
              throw new Error(`O item ${item.sku || ""} do pedido não aponta para nenhum produto do estoque.`);
            }
            const stockRef = doc(db, "stock", item.sourceStockItemId);
            const stockSnap = await transaction.get(stockRef);
            if (!stockSnap.exists()) {
              throw new Error(`O produto ${item.sku || ""} não existe mais no estoque da origem.`);
            }

            const stockData: any = stockSnap.data();
            const total = Number(stockData.quantity) || 0;
            const reserved = reservedQuantityOf(stockData);
            const free = Math.max(0, total - reserved);
            const qty = Number(item.quantity) || 0;

            if (qty > free) {
              throw new Error(
                `Não há saldo livre suficiente de ${stockData.sku || item.sku} ` +
                `(${stockData.brand || ""} ${stockData.size || ""}). Livre: ${free} un` +
                `${reserved > 0 ? ` (${reserved} un já reservadas em outros pedidos)` : ""}, ` +
                `necessário: ${qty} un.`
              );
            }
            pending.push({ ref: stockRef, nextReserved: reserved + qty });
          }

          // --- DEPOIS TODAS AS ESCRITAS ---
          for (const entry of pending) {
            transaction.update(entry.ref, {
              reservedQuantity: entry.nextReserved,
              updatedAt: serverTimestamp()
            });
          }

          transaction.set(doc(collection(db, "transfers")), {
            ...payload,
            reservation: {
              active: true,
              reservedByUid: user.uid,
              reservedByName: user.displayName,
              reservedAt: serverTimestamp()
            }
          });
        });
      }
    } catch (err: any) {
      console.error("Erro ao criar pedido de transferência:", err);
      // Cota do Firebase estourada. O erro cru que chegava na tela era
      // "Quota exceeded." — em ingles, sem dizer de quem e a culpa nem o que
      // fazer, e facil de confundir com "o pneu acabou". Nada foi gravado: a
      // transacao tentou cinco vezes, apanhou nas cinco e desfez tudo. E um
      // problema do PROJETO, nao do usuario — nenhuma tela conserta, e enquanto
      // a cota nao voltar o sistema inteiro fica assim.
      if (err?.code === "resource-exhausted") {
        throw new Error(
          "O banco de dados do sistema atingiu o limite diário de operações do plano gratuito do Firebase " +
          "e recusou o pedido. Nenhum pneu foi reservado — pode tentar de novo sem medo de duplicar. " +
          "O limite zera à meia-noite do horário do Pacífico (por volta das 4h ou 5h daqui). " +
          "Para não travar de novo, avise o administrador: o projeto precisa passar para o plano Blaze no Firebase."
        );
      }
      if (err?.code === "permission-denied") {
        if (isCustomerOrder) {
          throw new Error(
            "O banco recusou a reserva por permissão. Confirme com o administrador se o seu acesso está " +
            "marcado como Vendedor e, se a sua credencial mudou recentemente, saia e entre novamente."
          );
        }
        // Causa quase sempre operacional: a empresa gravada no perfil (users/{uid},
        // escrito no login) nao bate com a empresa do pedido — tipicamente porque a
        // credencial trocou de empresa e a sessao ainda e a antiga.
        throw new Error(
          "O banco recusou o pedido por permissão. Verifique se a empresa de origem ou destino é a sua, " +
          "e se sua credencial mudou de empresa recentemente, saia e entre novamente no sistema."
        );
      }
      throw new Error(err?.message || "Erro ao salvar o pedido de transferência no banco de dados.");
    }
  };

  // ─────────────────────────────────────────────────────────────────
  // Reserva de estoque
  //
  // Reservar e o unico jeito de a empresa de ORIGEM garantir um pneu para outra
  // empresa antes de ele sair fisicamente. A quantidade reservada vive em
  // reservedQuantity no documento de estoque e e somada/subtraida SEMPRE aqui,
  // dentro de uma transacao junto com a mudanca de status do pedido — nunca em
  // duas escritas separadas, senao uma falha no meio deixaria pneu preso para
  // sempre ou pedido aprovado sem lastro.
  //
  // Sao estes os momentos em que este saldo muda:
  //   RESERVE  — a origem aprova a solicitacao, ou reserva um envio ja pendente;
  //   RELEASE  — a origem libera manualmente, ou o pedido e cancelado.
  // Fora daqui ficam outros dois, cada um ja dentro da propria transacao:
  // a CRIACAO de um envio pela loja de origem, que nasce reservado
  // (handleCreateTransfer), e o DESPACHO, quando o pneu sai de verdade
  // (handleCompleteDispatch, que mexe em `quantity` na mesma transacao).
  // ─────────────────────────────────────────────────────────────────
  const applyTransferReservation = async (
    transferId: string,
    direction: "RESERVE" | "RELEASE",
    options: {
      expectedStatuses: TransferStatus[];
      nextStatus?: TransferStatus;
      // Aceita uma funcao para os casos em que os campos extras dependem do
      // conteudo do pedido: assim eles saem do documento lido DENTRO da
      // transacao, e nao de uma copia possivelmente velha do estado da tela.
      extraTransferFields?: Record<string, any> | ((transferData: any) => Record<string, any>);
      releaseReason?: string;
      // Quando true, um pedido sem reserva ativa nao e erro: apenas segue com a
      // mudanca de status (usado pelo cancelamento, que vale reservado ou nao).
      allowNoReservation?: boolean;
    }
  ) => {
    if (!user) throw new Error("Sessão expirada. Entre novamente no sistema.");

    await runTransaction(db, async (transaction) => {
      const transferRef = doc(db, "transfers", transferId);
      const transferSnap = await transaction.get(transferRef);
      if (!transferSnap.exists()) throw new Error("Pedido de transferência não encontrado.");
      const transferData: any = transferSnap.data();

      if (!options.expectedStatuses.includes(transferData.status)) {
        throw new Error(
          `Este pedido não está mais no estado esperado (situação atual: ${transferData.status}). ` +
          `Atualize a tela e tente novamente.`
        );
      }

      const isReserved = transferData.reservation?.active === true;
      if (direction === "RESERVE" && isReserved) {
        throw new Error("Os itens deste pedido já estão reservados.");
      }
      if (direction === "RELEASE" && !isReserved && !options.allowNoReservation) {
        throw new Error("Este pedido não tem reserva ativa para liberar.");
      }

      const items = transferData.items || [];
      // Só a RESERVA precisa de itens: é ela que vai prender saldo. Liberar/cancelar
      // um pedido malformado (sem itens) tem que continuar funcionando — antes desta
      // feature o cancelamento era um updateDoc cego e nunca falhava por isso.
      if (direction === "RESERVE" && items.length === 0) {
        throw new Error("Pedido não contém itens.");
      }

      const mustTouchStock = direction === "RESERVE" || isReserved;

      // --- TODAS AS LEITURAS PRIMEIRO (exigência do Firestore) ---
      //
      // Indexado pelo CAMINHO do documento, não uma lista: se dois itens do mesmo
      // pedido apontarem para o mesmo pneu, a lista faria duas leituras do mesmo
      // saldo e duas escritas com valor ABSOLUTO — a segunda apagaria a primeira,
      // e metade da reserva ficaria presa para sempre depois de um cancelamento.
      // Somando no mapa, cada documento é lido uma vez e escrito uma vez.
      const pendingByPath = new Map<string, { ref: any; nextReserved: number }>();
      const trackStock = (ref: any, current: number, delta: number) => {
        const existing = pendingByPath.get(ref.path);
        const base = existing ? existing.nextReserved : current;
        pendingByPath.set(ref.path, { ref, nextReserved: Math.max(0, base + delta) });
      };
      if (mustTouchStock) {
        for (const item of items) {
          // Item sem referência de estoque: doc(db,"stock",undefined) derrubaria a
          // transação inteira, e num cancelamento isso deixaria o pedido impossível
          // de fechar. Na reserva é erro; na liberação, não há o que devolver.
          if (!item?.sourceStockItemId) {
            if (direction === "RELEASE") continue;
            throw new Error(`O item ${item?.sku || ""} do pedido não aponta para nenhum produto do estoque.`);
          }

          const stockRef = doc(db, "stock", item.sourceStockItemId);
          const stockSnap = await transaction.get(stockRef);

          if (!stockSnap.exists()) {
            // Na liberacao um produto sumido nao pode travar o cancelamento —
            // nao ha o que devolver. Na reserva, e erro de verdade.
            if (direction === "RELEASE") continue;
            throw new Error(`O produto ${item.sku || ""} não existe mais no estoque da origem.`);
          }

          const data: any = stockSnap.data();
          const total = Number(data.quantity) || 0;
          const reserved = reservedQuantityOf(data);
          const qty = Number(item.quantity) || 0;

          if (direction === "RESERVE") {
            // Se este mesmo pneu já apareceu antes no pedido, o livre tem que
            // descontar o que aquela linha acabou de prender.
            const alreadyHeld = pendingByPath.get(stockRef.path)?.nextReserved ?? reserved;
            const free = Math.max(0, total - alreadyHeld);
            if (qty > free) {
              throw new Error(
                `Não há saldo livre suficiente de ${data.sku || item.sku} ` +
                `(${data.brand || ""} ${data.size || ""}). Livre: ${free} un` +
                `${reserved > 0 ? ` (${reserved} un já reservadas em outros pedidos)` : ""}, ` +
                `necessário: ${qty} un.`
              );
            }
            trackStock(stockRef, reserved, qty);
          } else {
            trackStock(stockRef, reserved, -qty);
          }
        }
      }

      // --- DEPOIS TODAS AS ESCRITAS ---
      for (const entry of pendingByPath.values()) {
        transaction.update(entry.ref, {
          reservedQuantity: entry.nextReserved,
          updatedAt: serverTimestamp()
        });
      }

      const reservationField = direction === "RESERVE"
        ? {
            active: true,
            reservedByUid: user.uid,
            reservedByName: user.displayName,
            reservedAt: serverTimestamp()
          }
        : isReserved
        ? {
            ...transferData.reservation,
            active: false,
            releasedAt: serverTimestamp(),
            releasedReason: options.releaseReason || "Reserva liberada"
          }
        : (transferData.reservation || null);

      const extraFields = typeof options.extraTransferFields === "function"
        ? options.extraTransferFields(transferData)
        : (options.extraTransferFields || {});

      transaction.update(transferRef, {
        ...(options.nextStatus ? { status: options.nextStatus } : {}),
        ...extraFields,
        reservation: reservationField,
        updatedAt: serverTimestamp()
      });
    });
  };

  // Mensagem util no lugar do "Missing or insufficient permissions" seco.
  const describeTransferWriteError = (err: any, fallback: string) => {
    if (err?.code === "permission-denied") {
      // Dizer COM O QUE o servidor está te vendo resolve quase todos os casos
      // reais: quem teve a credencial promovida continua na sessão antiga até
      // recarregar a página, e o erro sozinho não contava isso.
      const papel =
        user?.role === "admin" ? "ADMINISTRADOR" :
        user?.role === "vendedor" ? "VENDEDOR" :
        "DONO DA LOJA";
      const loja = user?.companyName || (user?.companyId ? "" : "todas as empresas");
      return new Error(
        `O banco recusou a operação por permissão. Sua sessão está valendo como ${papel}` +
        (loja ? ` de ${loja}` : "") +
        ". Só a empresa de ORIGEM (ou um administrador) pode aprovar, recusar ou mexer na reserva " +
        "de um pedido. Se seu acesso foi alterado agora há pouco, recarregue a página (F5): o " +
        "sistema reconfere sua credencial ao abrir."
      );
    }
    return new Error(err?.message || fallback);
  };

  // A origem aprova uma SOLICITACAO comum entre filiais: os pneus ficam
  // reservados na hora e o pedido entra no fluxo normal de assinaturas. A partir
  // daqui ninguem consegue vender ou baixar essa quantidade.
  //
  // Reserva de CLIENTE nao passa por aqui — ela ja nasce com o pneu preso e e
  // decidida em handleConfirmReservationSale (pneu da propria loja do vendedor)
  // ou handleApproveReservationStep (pneu de outra loja, dois avais).
  const handleApproveTransferRequest = async (transferId: string) => {
    if (!user) return;
    const transfer = transfers.find(t => t.id === transferId);
    if (isCustomerReservation(transfer)) {
      throw new Error(
        "Esta é uma reserva de cliente — use a aba Reservas para confirmar ou aprovar."
      );
    }
    // Uma solicitacao agendada para o futuro volta para a fila de agendados;
    // as demais ja ficam prontas para assinatura de envio.
    const scheduledMillis = toMillis(transfer?.scheduledFor);
    const nextStatus: TransferStatus = scheduledMillis > Date.now() ? "AGENDADO" : "PENDENTE";

    try {
      await applyTransferReservation(transferId, "RESERVE", {
        expectedStatuses: ["SOLICITADO"],
        nextStatus,
        extraTransferFields: {
          approvedByUid: user.uid,
          approvedByName: user.displayName,
          approvedAt: serverTimestamp()
        }
      });
    } catch (err: any) {
      console.error("Erro ao aprovar solicitação de transferência:", err);
      throw describeTransferWriteError(err, "Erro ao aprovar a solicitação de transferência.");
    }
  };

  // ─────────────────────────────────────────────────────────────────
  // Reserva de pneu de OUTRA loja: os dois avais
  //
  // O vendedor da loja A reservou um pneu que esta na loja B. O pneu ja saiu do
  // saldo vendavel de B no instante do pedido — o que falta e decidir se ele
  // viaja. Como o pneu muda de dono e de endereco, a decisao nao e de uma pessoa
  // so: precisa do DONO DE B (que abre mao do pneu) e do ADMINISTRADOR (que
  // responde pela transferencia entre filiais). A ordem nao importa.
  //
  // Quando o segundo aval chega, o pedido deixa de ser reserva de cliente: o
  // destino sai do balcao ('CLIENTE') e passa a ser a loja do vendedor, e dali em
  // diante ele percorre as quatro assinaturas como qualquer transferencia — a
  // baixa acontece no despacho, nao aqui. `customerName` fica no documento como
  // registro de para quem o pneu esta indo.
  //
  // O passo "SOURCE" tambem e aberto ao admin: sem isso, uma loja sem dono ativo
  // deixaria a reserva presa para sempre. Ele precisa dar os dois cliques, e cada
  // um fica registrado com o nome de quem deu.
  // ─────────────────────────────────────────────────────────────────
  const handleApproveReservationStep = async (
    transferId: string,
    step: "SOURCE" | "ADMIN"
  ) => {
    if (!user) return;

    try {
      await runTransaction(db, async (transaction) => {
        const transferRef = doc(db, "transfers", transferId);
        const transferSnap = await transaction.get(transferRef);
        if (!transferSnap.exists()) throw new Error("Reserva não encontrada (pode ter sido excluída).");
        const t: any = transferSnap.data();

        if (t.status !== "SOLICITADO") {
          throw new Error(`Esta reserva não está mais em análise (situação atual: ${t.status}).`);
        }
        if (!isCrossStoreReservation(t)) {
          throw new Error(
            "Esta reserva é de um pneu da própria loja do vendedor — ela é encerrada com " +
            "\"Confirmar e dar baixa\", não com aprovação dupla."
          );
        }

        const isAdminUser = user.role === "admin";
        if (step === "ADMIN" && !isAdminUser) {
          throw new Error("Só o administrador do sistema pode dar este aval.");
        }
        if (step === "SOURCE" && !isAdminUser && t.sourceCompanyId !== user.companyId) {
          throw new Error("Só o dono da loja que tem o pneu pode dar este aval.");
        }

        const alreadySource = !!t.sourceApprovedByUid;
        const alreadyAdmin = !!t.adminApprovedByUid;
        if (step === "SOURCE" && alreadySource) {
          throw new Error(`A loja ${t.sourceCompanyName} já aprovou esta reserva.`);
        }
        if (step === "ADMIN" && alreadyAdmin) {
          throw new Error("O administrador já aprovou esta reserva.");
        }

        const completesApproval = (step === "SOURCE" || alreadySource) && (step === "ADMIN" || alreadyAdmin);

        // Rede de segurança para pedidos ANTIGOS: reservas abertas antes de a
        // criação passar a prender o pneu chegam aqui com reservation nula, e o
        // saldo delas nunca saiu do disponível. Deixar virar transferência sem
        // prender nada abriria a porta para a loja vender, no balcão, o pneu que
        // acabou de ser prometido. Então o segundo aval prende, se ninguém prendeu.
        //
        // TODAS AS LEITURAS ANTES DAS ESCRITAS (exigência do Firestore).
        const pendingHolds: { ref: any; nextReserved: number }[] = [];
        if (completesApproval && t.reservation?.active !== true) {
          for (const item of t.items || []) {
            if (!item?.sourceStockItemId) {
              throw new Error(`O item ${item?.sku || ""} da reserva não aponta para nenhum produto do estoque.`);
            }
            const stockRef = doc(db, "stock", item.sourceStockItemId);
            const stockSnap = await transaction.get(stockRef);
            if (!stockSnap.exists()) {
              throw new Error(`O produto ${item.sku || ""} não existe mais no estoque de ${t.sourceCompanyName}.`);
            }
            const stockData: any = stockSnap.data();
            const total = Number(stockData.quantity) || 0;
            const reserved = reservedQuantityOf(stockData);
            const free = Math.max(0, total - reserved);
            const qty = Number(item.quantity) || 0;
            if (qty > free) {
              throw new Error(
                `Não há saldo livre suficiente de ${stockData.sku || item.sku} em ${t.sourceCompanyName}. ` +
                `Livre: ${free} un, necessário: ${qty} un.`
              );
            }
            pendingHolds.push({ ref: stockRef, nextReserved: reserved + qty });
          }
        }

        for (const hold of pendingHolds) {
          transaction.update(hold.ref, {
            reservedQuantity: hold.nextReserved,
            updatedAt: serverTimestamp()
          });
        }

        const fields: Record<string, any> = { updatedAt: serverTimestamp() };
        if (step === "SOURCE") {
          fields.sourceApprovedByUid = user.uid;
          fields.sourceApprovedByName = user.displayName;
          fields.sourceApprovedAt = serverTimestamp();
        } else {
          fields.adminApprovedByUid = user.uid;
          fields.adminApprovedByName = user.displayName;
          fields.adminApprovedAt = serverTimestamp();
        }

        // Os dois avais reunidos: o pedido vira transferencia agora.
        if (completesApproval) {
          fields.status = "PENDENTE";
          fields.destinationCompanyId = t.requestedByCompanyId;
          fields.destinationCompanyName = t.requestedByCompanyName || "Loja do vendedor";
          fields.approvedByUid = user.uid;
          fields.approvedByName = user.displayName;
          fields.approvedAt = serverTimestamp();
          if (pendingHolds.length > 0) {
            fields.reservation = {
              active: true,
              reservedByUid: user.uid,
              reservedByName: user.displayName,
              reservedAt: serverTimestamp()
            };
          }
        }

        transaction.update(transferRef, fields);
      });
    } catch (err: any) {
      console.error("Erro ao aprovar a reserva:", err);
      if (err?.code === "permission-denied") {
        throw new Error(
          "O banco recusou o aval. Só o dono da loja que TEM o pneu ou o administrador podem " +
          "aprovar esta reserva. Se sua credencial mudou de empresa recentemente, saia e entre novamente."
        );
      }
      throw new Error(err?.message || "Erro ao aprovar a reserva.");
    }
  };

  // A origem recusa a solicitacao.
  //
  // Passou a ser uma transacao (era um updateDoc solto) porque a reserva de um
  // vendedor nasce com o pneu PRESO: recusar sem devolver `reservedQuantity`
  // deixaria o pneu bloqueado por um pedido morto, e ninguem repararia ate
  // faltar saldo para vender. `allowNoReservation` cobre a solicitacao comum
  // entre filiais, que chega aqui sem nada reservado.
  const handleRejectTransferRequest = async (transferId: string, reason: string) => {
    if (!user) return;
    try {
      await applyTransferReservation(transferId, "RELEASE", {
        expectedStatuses: ["SOLICITADO"],
        nextStatus: "RECUSADO",
        extraTransferFields: {
          rejectedByUid: user.uid,
          rejectedByName: user.displayName,
          rejectedAt: serverTimestamp(),
          rejectReason: reason?.trim() || "Solicitação recusada pela empresa de origem"
        },
        releaseReason: `Reserva recusada por ${user.displayName}`,
        allowNoReservation: true
      });
    } catch (err: any) {
      console.error("Erro ao recusar solicitação de transferência:", err);
      throw describeTransferWriteError(err, "Erro ao recusar a solicitação de transferência.");
    }
  };

  // Reserva avulsa: a origem prende os pneus de um ENVIO que ja estava pendente
  // ou agendado, sem esperar a assinatura. Serve para segurar mercadoria que
  // ainda vai demorar a sair.
  const handleReserveTransferItems = async (transferId: string) => {
    if (!user) return;
    try {
      await applyTransferReservation(transferId, "RESERVE", {
        expectedStatuses: ["AGENDADO", "PENDENTE"]
      });
    } catch (err: any) {
      console.error("Erro ao reservar itens da transferência:", err);
      throw describeTransferWriteError(err, "Erro ao reservar os itens da transferência.");
    }
  };

  // ─────────────────────────────────────────────────────────────────
  // Destravar pneu preso por pedido ja encerrado (so administrador)
  //
  // Todo caminho que encerra uma reserva devolve `reservedQuantity` na MESMA
  // transacao — cancelar, recusar, confirmar a venda, despachar, excluir. Entao
  // este estado nao deveria existir. Mas se um dia existir (escrita que morreu
  // no meio, documento de uma versao antiga, movimento apagado a mao), o pneu
  // fica preso por um pedido morto e NENHUM botao do fluxo normal alcanca ele:
  // as acoes de cancelamento exigem o pedido aberto, e ele nao esta mais.
  //
  // Esta rotina existe so para isso, e por isso e restrita ao administrador:
  // ela nao pergunta se o pedido faz sentido, so devolve o saldo.
  const handleForceReleaseReservation = async (transferId: string) => {
    if (!user) return;
    if (user.role !== "admin") {
      throw new Error("Somente o administrador pode destravar um pneu preso por um pedido encerrado.");
    }

    try {
      await runTransaction(db, async (transaction) => {
        const transferRef = doc(db, "transfers", transferId);
        const transferSnap = await transaction.get(transferRef);
        if (!transferSnap.exists()) throw new Error("Pedido não encontrado (pode ter sido excluído).");
        const transferData: any = transferSnap.data();

        if (transferData.reservation?.active !== true) {
          throw new Error("Este pedido não tem reserva ativa — o pneu já está liberado.");
        }
        // Pedido ABERTO com reserva ativa e o estado normal do sistema: ali o
        // caminho certo e cancelar (que devolve o saldo e encerra o pedido), nao
        // soltar o pneu por baixo de um pedido que continua valendo.
        const open = ["SOLICITADO", "AGENDADO", "PENDENTE", "EM_TRANSITO"];
        if (open.includes(transferData.status)) {
          throw new Error(
            `Este pedido ainda está aberto (${transferData.status}). Cancele-o — o cancelamento já ` +
            `devolve o pneu ao estoque.`
          );
        }

        // --- LEITURAS ---
        const pending: { ref: any; nextReserved: number }[] = [];
        for (const item of transferData.items || []) {
          if (!item?.sourceStockItemId) continue;
          const stockRef = doc(db, "stock", item.sourceStockItemId);
          const stockSnap = await transaction.get(stockRef);
          if (!stockSnap.exists()) continue;
          const reserved = reservedQuantityOf(stockSnap.data());
          pending.push({
            ref: stockRef,
            nextReserved: Math.max(0, reserved - (Number(item.quantity) || 0))
          });
        }

        // --- ESCRITAS ---
        for (const entry of pending) {
          transaction.update(entry.ref, {
            reservedQuantity: entry.nextReserved,
            updatedAt: serverTimestamp()
          });
        }
        transaction.update(transferRef, {
          reservation: {
            ...transferData.reservation,
            active: false,
            releasedAt: serverTimestamp(),
            releasedReason: `Pneu destravado por ${user.displayName} (pedido já encerrado)`
          },
          updatedAt: serverTimestamp()
        });
      });
    } catch (err: any) {
      console.error("Erro ao destravar a reserva:", err);
      throw new Error(err?.message || "Erro ao devolver o pneu ao estoque.");
    }
  };

  // Libera a reserva sem cancelar o pedido — o pneu volta a ficar vendavel.
  const handleReleaseTransferReservation = async (transferId: string) => {
    if (!user) return;
    try {
      await applyTransferReservation(transferId, "RELEASE", {
        expectedStatuses: ["AGENDADO", "PENDENTE"],
        releaseReason: `Reserva liberada manualmente por ${user.displayName}`
      });
    } catch (err: any) {
      console.error("Erro ao liberar reserva da transferência:", err);
      throw describeTransferWriteError(err, "Erro ao liberar a reserva da transferência.");
    }
  };

  // Cancel a transfer that hasn't been dispatched yet. Nothing physically moved,
  // mas se o pedido estava com reserva ativa ela precisa voltar ao estoque na
  // MESMA transacao do cancelamento — senao o pneu ficaria preso para sempre.
  const handleCancelTransfer = async (transferId: string, reason: string) => {
    if (!user) return;

    try {
      await applyTransferReservation(transferId, "RELEASE", {
        expectedStatuses: ["AGENDADO", "PENDENTE", "SOLICITADO"],
        nextStatus: "CANCELADO",
        extraTransferFields: {
          cancelledByUid: user.uid,
          cancelledByName: user.displayName,
          cancelledAt: serverTimestamp(),
          cancelReason: reason?.trim() || "Cancelado pelo solicitante"
        },
        releaseReason: `Pedido cancelado por ${user.displayName}`,
        allowNoReservation: true
      });
    } catch (err: any) {
      console.error("Erro ao cancelar transferência:", err);
      if (err?.code === "permission-denied") {
        throw new Error(
          "O banco recusou o cancelamento. Um pedido com reserva ativa só pode ser cancelado pela " +
          "empresa de ORIGEM (que é quem consegue liberar os pneus) ou por um administrador."
        );
      }
      throw new Error(err?.message || "Erro ao cancelar o pedido de transferência.");
    }
  };

  // ─────────────────────────────────────────────────────────────────
  // Exclusao definitiva do registro
  //
  // Duas pessoas apagam, e por motivos diferentes:
  //   • o ADMINISTRADOR, qualquer pedido (limpeza de dados de teste);
  //   • o DONO DA LOJA QUE TEM O PNEU, so o que ja morreu — recusado ou
  //     cancelado. E a faxina da fila dele: pedido encerrado nao serve para mais
  //     nada e so esconde o que ainda espera decisao.
  //
  // As duas condicoes estao repetidas na regra do Firestore. Aqui elas evitam a
  // ida ao banco e dao uma mensagem que explica; la elas e que valem.
  // ─────────────────────────────────────────────────────────────────
  const handleDeleteTransfer = async (transferId: string) => {
    if (!user) return;

    if (user.role !== "admin") {
      const target = transfers.find(t => t.id === transferId);
      if (!target) return;
      const closed = target.status === "RECUSADO" || target.status === "CANCELADO";
      const isSourceOwner = user.role === "alimentador" && !!user.companyId && target.sourceCompanyId === user.companyId;
      if (!closed || !isSourceOwner) {
        throw new Error(
          "Só a loja dona do pneu pode apagar um pedido, e apenas depois de ele ser recusado ou cancelado. " +
          "Pedidos em andamento não são apagados — cancele primeiro."
        );
      }
      // Reserva ativa num pedido encerrado e uma inconsistencia: apagar o
      // documento apagaria a unica pista de por que aquele pneu esta preso.
      if (target.reservation?.active === true) {
        throw new Error(
          "Este pedido está encerrado mas ainda tem pneu preso no estoque. Peça ao administrador para " +
          "usar \"Destravar pneu\" antes de apagar o registro."
        );
      }
    }

    try {
      await runTransaction(db, async (transaction) => {
        const transferRef = doc(db, "transfers", transferId);
        const transferSnap = await transaction.get(transferRef);
        // Já sumiu (outra aba apagou): nada a fazer, e nada a devolver.
        if (!transferSnap.exists()) return;

        const transferData: any = transferSnap.data();
        const wasReserved = transferData.reservation?.active === true;
        const items = transferData.items || [];

        // --- TODAS AS LEITURAS PRIMEIRO ---
        const pending: { ref: any; nextReserved: number }[] = [];
        if (wasReserved) {
          for (const item of items) {
            if (!item?.sourceStockItemId) continue;
            const stockRef = doc(db, "stock", item.sourceStockItemId);
            const stockSnap = await transaction.get(stockRef);
            if (!stockSnap.exists()) continue;
            const reserved = reservedQuantityOf(stockSnap.data());
            pending.push({
              ref: stockRef,
              nextReserved: Math.max(0, reserved - (Number(item.quantity) || 0))
            });
          }
        }

        // --- DEPOIS AS ESCRITAS ---
        for (const entry of pending) {
          transaction.update(entry.ref, {
            reservedQuantity: entry.nextReserved,
            updatedAt: serverTimestamp()
          });
        }
        transaction.delete(transferRef);
      });
    } catch (err: any) {
      console.error("Erro ao excluir transferência:", err);
      throw new Error(err?.message || "Erro ao excluir o pedido de transferência.");
    }
  };

  // ─────────────────────────────────────────────────────────────────
  // Assinaturas em duas vias
  //
  // Cada ponta (saida e chegada) coleta DUAS assinaturas: a do responsavel
  // interno, gravada na hora, e a do motorista, que chega depois — por link
  // publico no celular dele ou por foto do papel assinado. O estoque so se
  // move quando a segunda via chega.
  // ─────────────────────────────────────────────────────────────────

  // Via 1 da saida: o responsavel da origem assina e ja fica registrado.
  // Nada de estoque se move aqui; o pedido continua PENDENTE.
  const handleSignSenderDispatch = async (transferId: string, signatureDataUrl: string) => {
    if (!user) return;
    try {
      const senderRecord = {
        signedByUid: user.uid,
        signedByEmail: user.email,
        signedByName: user.displayName,
        signedAt: serverTimestamp(),
        signatureDataUrl,
        method: "DESENHO"
      };
      await updateDoc(doc(db, "transfers", transferId), {
        dispatch: { sender: senderRecord, driver: null },
        delivery: senderRecord, // espelho legado, lido por telas/relatorios antigos
        updatedAt: serverTimestamp()
      });
    } catch (err: any) {
      console.error("Erro ao registrar assinatura do remetente:", err);
      throw new Error(
        err?.code === "permission-denied"
          ? "Sem permissão para assinar por esta empresa. Confirme se você pertence à empresa de origem."
          : "Erro ao registrar a assinatura do remetente."
      );
    }
  };

  // Via 1 da chegada: o responsavel do destino assina. O pedido segue EM_TRANSITO
  // ate a via do motorista chegar.
  const handleSignReceiverArrival = async (transferId: string, signatureDataUrl: string) => {
    if (!user) return;
    try {
      const receiverRecord = {
        signedByUid: user.uid,
        signedByEmail: user.email,
        signedByName: user.displayName,
        signedAt: serverTimestamp(),
        signatureDataUrl,
        method: "DESENHO"
      };
      await updateDoc(doc(db, "transfers", transferId), {
        arrival: { receiver: receiverRecord, driver: null },
        receipt: receiverRecord, // espelho legado
        updatedAt: serverTimestamp()
      });
    } catch (err: any) {
      console.error("Erro ao registrar assinatura do recebedor:", err);
      throw new Error(
        err?.code === "permission-denied"
          ? "Sem permissão para assinar por esta empresa. Confirme se você pertence à empresa de destino."
          : "Erro ao registrar a assinatura do recebedor."
      );
    }
  };

  // Sign the delivery (source company confirms the goods are leaving). This is where
  // stock actually leaves the source company — decremented atomically inside a
  // transaction so a stale/insufficient balance or a duplicate signature attempt
  // fails cleanly instead of double-counting or driving stock negative.
  const handleCompleteDispatch = async (transferId: string, driverSignatureDataUrl: string, driverName: string, method: SignatureMethod) => {
    if (!user) return;

    try {
      await runTransaction(db, async (transaction) => {
        const transferRef = doc(db, "transfers", transferId);
        const transferSnap = await transaction.get(transferRef);
        if (!transferSnap.exists()) {
          throw new Error("Pedido de transferência não encontrado.");
        }
        const transferData: any = transferSnap.data();

        if (transferData.status !== "PENDENTE") {
          throw new Error("Este pedido não está mais aguardando assinatura de envio (talvez já tenha sido assinado).");
        }
        if (!transferData.dispatch?.sender) {
          throw new Error("A assinatura do remetente ainda não foi registrada.");
        }

        const items = transferData.items || [];
        if (items.length === 0) {
          throw new Error("Pedido não contém itens.");
        }

        // Se este pedido tinha reserva ativa, o despacho e o momento em que ela
        // deixa de existir: o pneu sai fisicamente, entao a quantidade some do
        // saldo total E do saldo reservado na mesma transacao.
        const wasReserved = transferData.reservation?.active === true;

        // --- ALL READS ---
        const stockDataToUpdate = [];
        for (const item of items) {
          const sourceStockRef = doc(db, "stock", item.sourceStockItemId);
          const sourceStockSnap = await transaction.get(sourceStockRef);

          if (!sourceStockSnap.exists()) {
            throw new Error(`O item de estoque ${item.sku} não foi encontrado (pode ter sido excluído).`);
          }
          const sourceData: any = sourceStockSnap.data();
          const currentQty = sourceData.quantity ?? 0;
          const currentReserved = reservedQuantityOf(sourceData);

          if (currentQty < item.quantity) {
            throw new Error(`Estoque insuficiente para ${item.sku}. Saldo atual: ${currentQty} un, necessário: ${item.quantity} un.`);
          }

          const newQty = currentQty - item.quantity;
          // A reserva DESTE pedido sai do contador; a de outros pedidos permanece.
          const newReserved = wasReserved
            ? Math.max(0, currentReserved - item.quantity)
            : currentReserved;

          // Um envio sem reserva propria nao pode comer o que outro pedido ja
          // prendeu — esse saldo esta prometido a outra empresa.
          if (newQty < newReserved) {
            throw new Error(
              `${newReserved} un de ${item.sku} estão reservadas para um cliente ou outro pedido. ` +
              `Livre para envio: ${Math.max(0, currentQty - currentReserved)} un, necessário: ${item.quantity} un.`
            );
          }

          // Mesma trava da conclusão de venda: a saída só é aceita pelo servidor
          // quando a reserva cai junto com a quantidade (exitWentThroughQueue,
          // no firestore.rules). Um pedido cuja reserva se perdeu pelo caminho
          // batia num "sem permissão" que não explicava nada.
          if (wasReserved && currentReserved < item.quantity && user.role !== "admin") {
            throw new Error(
              `O estoque não está mais segurando ${item.quantity} un de ${item.sku} para este ` +
              `pedido (preso hoje: ${currentReserved} un). Peça a um administrador para concluir ` +
              `este despacho — ele consegue acertar o saldo preso.`
            );
          }

          stockDataToUpdate.push({
            ref: sourceStockRef,
            newQty,
            newReserved,
            item: item
          });
        }

        // --- ALL WRITES ---
        for (const updateData of stockDataToUpdate) {
          // Vai sempre: é este campo que prova ao servidor que a saída consumiu
          // uma reserva, e não um saldo editado à mão.
          transaction.update(updateData.ref, {
            quantity: updateData.newQty,
            reservedQuantity: updateData.newReserved,
            updatedAt: serverTimestamp()
          });

          const movementRef = doc(collection(db, "movements"));
          transaction.set(movementRef, {
            sku: updateData.item.sku,
            brand: updateData.item.brand,
            model: updateData.item.model,
            size: updateData.item.size,
            type: "TRANSFERENCIA_SAIDA",
            quantity: -updateData.item.quantity,
            balanceAfter: updateData.newQty,
            companyId: transferData.sourceCompanyId,
            companyName: transferData.sourceCompanyName,
            userId: user.uid,
            userEmail: user.email,
            timestamp: serverTimestamp(),
            reason: `Transferência para ${transferData.destinationCompanyName} — assinado por ${user.displayName}`,
            transferId
          });
        }

        // A via do remetente ja esta gravada: preserva como veio, so acrescenta
        // a do motorista. Reescrever aqui apagaria quem realmente assinou.
        const senderRecord = transferData.dispatch.sender;

        transaction.update(transferRef, {
          status: "EM_TRANSITO",
          dispatch: {
            sender: senderRecord,
            driver: {
              signedByUid: "MOTORISTA",
              signedByEmail: "",
              signedByName: driverName.trim(),
              signedAt: serverTimestamp(),
              signatureDataUrl: driverSignatureDataUrl,
              method
            }
          },
          delivery: senderRecord,
          // A reserva se converte em saida real: fica registrada como encerrada,
          // preservando quem reservou e quando (auditoria nao se apaga).
          ...(wasReserved
            ? {
                reservation: {
                  ...transferData.reservation,
                  active: false,
                  releasedAt: serverTimestamp(),
                  releasedReason: "Reserva convertida em envio (pneus despachados)"
                }
              }
            : {}),
          updatedAt: serverTimestamp()
        });
      });
    } catch (err: any) {
      console.error("Erro ao assinar envio:", err);
      throw new Error(err.message || "Erro ao registrar a assinatura de envio.");
    }
  };

  const handleCompleteArrival = async (transferId: string, driverSignatureDataUrl: string, driverName: string, method: SignatureMethod) => {
    if (!user) return;

    try {
      const transferRef = doc(db, "transfers", transferId);
      const transferSnap = await getDoc(transferRef);
      if (!transferSnap.exists()) {
        throw new Error("Pedido de transferência não encontrado.");
      }
      const tData: any = transferSnap.data();

      if (tData.status !== "EM_TRANSITO") {
        throw new Error("Este pedido não está aguardando confirmação de recebimento.");
      }
      if (!tData.arrival?.receiver) {
        throw new Error("A assinatura do recebedor ainda não foi registrada.");
      }

      const items = tData.items || [];
      if (items.length === 0) {
        throw new Error("Pedido não contém itens.");
      }

      // Pre-fetch all destination references by SKU so we don't do queries inside transaction
      const destDocsMap = new Map<string, any>();
      for (const item of items) {
        const destStockQuery = query(
          collection(db, "stock"),
          where("companyId", "==", tData.destinationCompanyId),
          where("sku", "==", item.sku)
        );
        const destStockSnap = await getDocs(destStockQuery);
        if (!destStockSnap.empty) {
          destDocsMap.set(item.sku, destStockSnap.docs[0].ref);
        } else {
          destDocsMap.set(item.sku, null);
        }
      }

      // Valores do pneu na loja de ORIGEM (preços, custo e ficha), lidos antes
      // da transação. Antes, o cadastro novo no destino nascia com tudo zerado
      // e o pneu chegava sem preço — ver utils/transferValues.ts.
      const sourceDataMap = new Map<string, Record<string, unknown> | null>();
      for (const item of items) {
        const sourceId: string = item.sourceStockItemId || "";
        if (!sourceId || sourceDataMap.has(sourceId)) continue;
        const inMemory = stockRef.current.find(s => s.id === sourceId);
        if (inMemory) {
          sourceDataMap.set(sourceId, inMemory as unknown as Record<string, unknown>);
          continue;
        }
        try {
          const sourceSnap = await getDoc(doc(db, "stock", sourceId));
          sourceDataMap.set(sourceId, sourceSnap.exists() ? (sourceSnap.data() as Record<string, unknown>) : null);
        } catch (sourceErr) {
          console.warn("[TRANSFERÊNCIA] Não foi possível ler o pneu de origem:", sourceErr);
          sourceDataMap.set(sourceId, null);
        }
      }
      const sourceOf = (item: any) => sourceDataMap.get(item?.sourceStockItemId || "") || null;

      await runTransaction(db, async (transaction) => {
        // Re-read transfer in transaction
        const tSnap = await transaction.get(transferRef);
        const latestTData: any = tSnap.data();

        if (latestTData.status !== "EM_TRANSITO") {
          throw new Error("Este pedido não está aguardando confirmação de recebimento.");
        }
        if (!latestTData.arrival?.receiver) {
          throw new Error("A assinatura do recebedor ainda não foi registrada.");
        }

        // --- ALL READS ---
        // O destino e resolvido por SKU, e dois itens do pedido podem cair no
        // MESMO documento de destino (o mesmo pneu cadastrado duas vezes na
        // origem). Agrupar por SKU antes de escrever e obrigatorio: duas
        // escritas no mesmo doc dentro da transacao fariam a segunda
        // sobrescrever a primeira e as unidades da outra linha sumiriam.
        const stockDataToUpdate: any[] = [];
        const bySku = new Map<string, any>();

        for (const item of latestTData.items) {
          const grouped = bySku.get(item.sku);
          if (grouped) {
            grouped.newQty += item.quantity;
            grouped.items.push(item);
            continue;
          }

          let destStockRef = destDocsMap.get(item.sku);
          let baseQty = 0;
          let isNewStockDoc = false;
          let destData: any = {};

          if (destStockRef) {
            const freshDestSnap = await transaction.get(destStockRef);
            destData = freshDestSnap.data() || {};
            baseQty = destData.quantity ?? 0;
          } else {
            destStockRef = doc(collection(db, "stock"));
            isNewStockDoc = true;
          }

          const entry = {
            ref: destStockRef,
            newQty: baseQty + item.quantity,
            isNewStockDoc,
            destData,
            item,
            // Uma linha de movimento por item do pedido, mesmo quando varios
            // itens somam no mesmo documento de estoque.
            items: [item]
          };
          bySku.set(item.sku, entry);
          stockDataToUpdate.push(entry);
        }

        // --- ALL WRITES ---
        for (const updateData of stockDataToUpdate) {
          if (updateData.isNewStockDoc) {
            transaction.set(updateData.ref, {
              sku: updateData.item.sku,
              brand: updateData.item.brand,
              model: updateData.item.model,
              size: updateData.item.size,
              quantity: updateData.newQty,
              price: 0,
              priceCash: 0,
              priceInstallment: 0,
              // Preços, custo e ficha do pneu de origem (o que existir lá).
              ...transferredFields(sourceOf(updateData.item)),
              notes: `Criado via transferência de ${latestTData.sourceCompanyName}`,
              description: `${updateData.item.size} ${updateData.item.brand} ${updateData.item.model}`.trim(),
              imageUrl: "",
              companyId: latestTData.destinationCompanyId,
              companyName: latestTData.destinationCompanyName,
              userId: user.uid,
              userEmail: user.email,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp()
            });
          } else {
            transaction.update(updateData.ref, {
              quantity: updateData.newQty,
              // O que a loja de destino já preencheu vale; só o que está
              // zerado/vazio lá é completado com os valores da origem.
              ...missingTransferFields(updateData.destData, sourceOf(updateData.item)),
              updatedAt: serverTimestamp()
            });
          }

          // Este e o registro que faz a transferencia aparecer como ENTRADA na
          // tela de Entradas e Saidas da empresa de destino (e o par
          // TRANSFERENCIA_SAIDA, gravado no despacho, como saida na origem).
          for (const movementItem of updateData.items) {
            const movementRef = doc(collection(db, "movements"));
            transaction.set(movementRef, {
              sku: movementItem.sku,
              brand: movementItem.brand,
              model: movementItem.model,
              size: movementItem.size,
              type: "TRANSFERENCIA_ENTRADA",
              quantity: movementItem.quantity,
              balanceAfter: updateData.newQty,
              companyId: latestTData.destinationCompanyId,
              companyName: latestTData.destinationCompanyName,
              userId: user.uid,
              userEmail: user.email,
              timestamp: serverTimestamp(),
              reason: `Recebido de ${latestTData.sourceCompanyName} — assinado por ${user.displayName}`,
              transferId
            });
          }
        }

        // Preserva a via do recebedor exatamente como foi assinada.
        const receiverRecord = latestTData.arrival.receiver;

        transaction.update(transferRef, {
          status: "CONCLUIDO",
          arrival: {
            receiver: receiverRecord,
            driver: {
              signedByUid: "MOTORISTA",
              signedByEmail: "",
              signedByName: driverName.trim(),
              signedAt: serverTimestamp(),
              signatureDataUrl: driverSignatureDataUrl,
              method
            }
          },
          receipt: receiverRecord,
          updatedAt: serverTimestamp()
        });
      });
    } catch (err: any) {
      console.error("Erro ao assinar recebimento:", err);
      throw new Error(err.message || "Erro ao registrar a assinatura de recebimento.");
    }
  };

  // ─────────────────────────────────────────────────────────────────
  // Confirmação da reserva = baixa (reserva de cliente da própria loja)
  //
  // Fecha um pedido com destino CLIENTE_COMPANY_ID cujo pneu está na MESMA loja
  // em que o vendedor atende. O pneu já estava preso desde que o vendedor abriu
  // a reserva; o que este passo faz é a BAIXA — é o "só dá baixa quando o adm
  // confirma". Um clique só: confirmar a reserva e tirar o pneu do estoque são
  // a mesma coisa, e não existe estado intermediário entre eles.
  //
  // Numa única transação atômica:
  //   1. debita `quantity` do estoque da ORIGEM;
  //   2. devolve a mesma quantidade de `reservedQuantity` — a reserva deixou de
  //      existir porque virou saída real (mesma conversão que o despacho de uma
  //      transferência faz em handleCompleteDispatch);
  //   3. grava a SAIDA em `movements` com o cliente em partyName, para a venda
  //      aparecer em Entradas e Saídas como qualquer outra baixa;
  //   4. encerra o pedido em CONCLUIDO.
  // Não há dupla contagem: quem debita o saldo é só este passo — a criação da
  // reserva apenas prende o pneu, nunca baixa.
  // ─────────────────────────────────────────────────────────────────
  // `details` e o que a pessoa conferiu na tela de confirmacao: nome do cliente
  // como sai na nota, CPF/CNPJ, numero da OS, placa e o preco realmente
  // praticado. Tudo opcional — sem nada, a venda fecha exatamente como antes,
  // com o que o vendedor digitou na reserva e o preco a vista do cadastro.
  const handleCompleteSale = async (transferId: string, details?: SaleDetails) => {
    if (!user) return;

    const clean = (v: any) => String(v ?? "").trim();
    const typed = {
      customerName: clean(details?.customerName),
      customerDoc: clean(details?.customerDoc),
      docNumber: clean(details?.docNumber),
      vehiclePlate: clean(details?.vehiclePlate).toUpperCase(),
      observation: clean(details?.observation),
      unitPrices: details?.unitPrices || {},
      // Forma de pagamento conferida na confirmação (opcional). Só as formas
      // com valor, em centavos redondos — como a baixa de Entradas e Saídas.
      payments: sanitizePayments(details?.payments)
        .filter(p => p.amount > 0)
        .map(p => ({ method: p.method, amount: Math.round(p.amount * 100) / 100 }))
    };

    try {
      await runTransaction(db, async (transaction) => {
        const transferRef = doc(db, "transfers", transferId);
        const transferSnap = await transaction.get(transferRef);
        if (!transferSnap.exists()) {
          throw new Error("Reserva não encontrada (pode ter sido excluída).");
        }
        const transferData: any = transferSnap.data();

        if (!isCustomerReservation(transferData)) {
          throw new Error("Este pedido é uma transferência entre filiais — conclua pelo fluxo de assinaturas.");
        }
        // Reserva de pneu de OUTRA loja nunca sai do estoque por aqui: ela vira
        // transferencia depois dos dois avais e a baixa acontece no despacho
        // assinado. Concluir a venda na origem entregaria o pneu a ninguem — o
        // cliente esta na loja do vendedor, do outro lado da cidade.
        if (isCrossStoreReservation(transferData)) {
          throw new Error(
            `Esta reserva é de ${transferData.requestedByCompanyName || "outra loja"} — ela precisa dos dois ` +
            `avais e vira transferência. A baixa acontece quando o envio for assinado.`
          );
        }
        // SOLICITADO e o estado normal de uma reserva de cliente: ela nasce com o
        // pneu preso e e esta confirmacao que da a baixa. PENDENTE/AGENDADO ficam
        // aceitos para as reservas aprovadas por versoes anteriores do sistema.
        if (
          transferData.status !== "SOLICITADO" &&
          transferData.status !== "PENDENTE" &&
          transferData.status !== "AGENDADO"
        ) {
          throw new Error(`Esta reserva não está mais aberta (situação atual: ${transferData.status}).`);
        }
        if (user.role !== "admin" && transferData.sourceCompanyId !== user.companyId) {
          throw new Error("Só a loja que tem o pneu no estoque pode confirmar esta reserva.");
        }

        const items = transferData.items || [];
        if (items.length === 0) {
          throw new Error("Reserva não contém itens.");
        }

        // Com a reserva ativa, a baixa consome o próprio saldo reservado. Se ela
        // tiver sido liberada antes, a venda disputa o saldo livre como qualquer
        // outra saída — e pode legitimamente faltar pneu.
        const wasReserved = transferData.reservation?.active === true;
        const customerName =
          typed.customerName || (transferData.customerName || "").trim() || "Não informado";
        const observation = typed.observation || (transferData.reason || "").trim();
        const operationId = `VENDA-${transferId}`;

        // --- TODAS AS LEITURAS PRIMEIRO (exigência do Firestore) ---
        const stockDataToUpdate = [];
        for (const item of items) {
          if (!item?.sourceStockItemId) {
            throw new Error(`O item ${item?.sku || ""} da reserva não aponta para nenhum produto do estoque.`);
          }
          const sourceStockRef = doc(db, "stock", item.sourceStockItemId);
          const sourceStockSnap = await transaction.get(sourceStockRef);

          if (!sourceStockSnap.exists()) {
            throw new Error(`O pneu ${item.sku} não existe mais no estoque da loja.`);
          }

          const sourceData: any = sourceStockSnap.data();
          const currentQty = sourceData.quantity ?? 0;
          const currentReserved = reservedQuantityOf(sourceData);
          const qty = Number(item.quantity) || 0;

          if (currentQty < qty) {
            throw new Error(
              `Estoque insuficiente para ${item.sku}. Saldo atual: ${currentQty} un, necessário: ${qty} un.`
            );
          }

          const newQty = currentQty - qty;
          // A reserva DESTE pedido sai do contador; a de outros pedidos permanece.
          const reservedDrop = wasReserved ? Math.min(qty, currentReserved) : 0;
          const newReserved = currentReserved - reservedDrop;

          // A reserva tem que cair NA MESMA MEDIDA em que a quantidade cai. Essa
          // trava e a prova, para o servidor, de que a baixa veio de um pedido —
          // e nao de alguem editando o saldo a mao (exitWentThroughQueue, no
          // firestore.rules). Quando o pedido diz "preso" mas o estoque nao esta
          // segurando as unidades, os dois numeros se separaram em algum momento
          // e esta baixa viraria uma saida sem fila: o banco recusa, e recusa
          // com a mensagem seca de permissao, que nao explica nada. Dizer a
          // verdade aqui, antes de tentar, custa uma linha.
          //
          // O administrador passa: ele e quem conserta esses casos, e a regra do
          // servidor tambem o deixa passar.
          if (reservedDrop < qty && user.role !== "admin") {
            throw new Error(
              `O estoque não está mais segurando ${qty} un de ${item.sku} para este pedido ` +
              `(preso hoje: ${currentReserved} un). Dê esta saída pelo módulo de Entradas e Saídas — ` +
              `ela passa pela fila de aprovação — e depois cancele esta reserva.`
            );
          }

          // Uma venda sem reserva própria não pode comer o que outro pedido já
          // prendeu — aquele saldo está prometido a outra filial ou cliente.
          if (newQty < newReserved) {
            throw new Error(
              `${newReserved} un de ${item.sku} estão reservadas para outro pedido. ` +
              `Livre: ${Math.max(0, currentQty - currentReserved)} un, necessário: ${qty} un.`
            );
          }

          // Preco praticado na venda: o que foi digitado na confirmacao vale
          // mais do que a tabela. Sem digitacao (ou digitando zero), fica o
          // preco a vista do cadastro — o promocional, se o pneu estiver em
          // promocao hoje (ver activePromo em utils).
          const typedPrice = Number(typed.unitPrices[String(item.sourceStockItemId)]);
          const unitPrice =
            Number.isFinite(typedPrice) && typedPrice > 0
              ? typedPrice
              : saleCashPrice(sourceData);

          stockDataToUpdate.push({
            ref: sourceStockRef,
            newQty,
            newReserved,
            unitPrice,
            item
          });
        }

        // --- DEPOIS TODAS AS ESCRITAS ---
        for (const updateData of stockDataToUpdate) {
          const qty = Number(updateData.item.quantity) || 0;

          // `reservedQuantity` vai SEMPRE, mesmo quando o valor nao muda: e ele
          // que prova ao servidor que esta baixa consumiu uma reserva (ver a
          // conferencia de lockstep acima). Omitir o campo quando nao mudava
          // fazia a gravacao chegar ao banco com a cara de uma baixa solta.
          transaction.update(updateData.ref, {
            quantity: updateData.newQty,
            reservedQuantity: updateData.newReserved,
            updatedAt: serverTimestamp()
          });

          const movementRef = doc(collection(db, "movements"));
          transaction.set(movementRef, {
            sku: updateData.item.sku,
            brand: updateData.item.brand,
            model: updateData.item.model,
            size: updateData.item.size,
            type: "SAIDA",
            quantity: -qty,
            balanceAfter: updateData.newQty,
            companyId: transferData.sourceCompanyId,
            companyName: transferData.sourceCompanyName,
            userId: user.uid,
            userEmail: user.email,
            timestamp: serverTimestamp(),
            reason:
              `Saída de pneus — Venda • Cliente: ${customerName} • ` +
              `Reserva de ${transferData.requestedByName || "vendedor"} (${operationId})`,
            // Os campos abaixo são os mesmos que o módulo de Entradas e Saídas
            // grava: sem eles a venda não se agrupa como operação no histórico
            // nem aparece com o nome do cliente na coluna "Fornecedor / Cliente".
            stockItemId: updateData.item.sourceStockItemId,
            operationId,
            operationReason: "Venda",
            docNumber: typed.docNumber,
            partyName: customerName,
            partyDoc: typed.customerDoc,
            vehiclePlate: typed.vehiclePlate,
            observation,
            unitPrice: updateData.unitPrice,
            totalAmount: updateData.unitPrice * qty,
            // Formas de pagamento da venda inteira, repetidas em cada pneu (o
            // relatório conta uma vez por operação) — igual à baixa pela fila.
            // Sem elas, a venda de reserva saía sempre como "forma não
            // informada" e o relatório de Vendas não calculava a taxa.
            ...(typed.payments.length ? { payments: typed.payments } : {}),
            transferId,
            // Quem reservou (o vendedor) e quem confirmou a venda — os mesmos
            // campos da baixa pela fila. Sem eles o relatório Por usuário
            // creditava toda venda de reserva a quem confirmou, nunca ao
            // vendedor que atendeu o cliente.
            requestedByUid: transferData.requestedByUid || "",
            requestedByName: transferData.requestedByName || "",
            approvedByUid: user.uid,
            approvedByName: user.displayName
          });
        }

        // O que foi conferido na confirmação volta para o pedido, senão a aba
        // Reservas continuaria mostrando o nome antigo depois de a venda ter
        // saído certa no histórico. Grava SÓ o que mudou de fato: uma
        // confirmação sem edição escreve exatamente os mesmos campos de antes —
        // e por isso continua valendo mesmo nas regras publicadas hoje.
        const typedAnything =
          !!(typed.customerName || typed.customerDoc || typed.docNumber ||
             typed.vehiclePlate || typed.observation) ||
          Object.keys(typed.unitPrices).length > 0;

        const saleEdits: any = {};
        if (typed.customerName && typed.customerName !== (transferData.customerName || "").trim()) {
          saleEdits.customerName = typed.customerName;
        }
        if (observation !== (transferData.reason || "").trim()) {
          saleEdits.reason = observation;
        }
        if (typedAnything) {
          const unitPrices: Record<string, number> = {};
          for (const u of stockDataToUpdate) {
            unitPrices[String(u.item.sourceStockItemId)] = u.unitPrice;
          }
          saleEdits.sale = {
            customerName,
            customerDoc: typed.customerDoc,
            docNumber: typed.docNumber,
            vehiclePlate: typed.vehiclePlate,
            observation,
            unitPrices
          };
        }

        transaction.update(transferRef, {
          ...saleEdits,
          status: "CONCLUIDO",
          // A reserva vira saída real: fica registrada como encerrada,
          // preservando quem reservou e quando (auditoria não se apaga).
          ...(wasReserved
            ? {
                reservation: {
                  ...transferData.reservation,
                  active: false,
                  releasedAt: serverTimestamp(),
                  releasedReason: "Venda concluída e entregue ao cliente"
                }
              }
            : {}),
          // Confirmar E dar baixa sao o mesmo clique numa reserva da propria
          // loja, entao os dois carimbos saem juntos: quem aprovou e quem
          // fechou a venda sao a mesma pessoa, no mesmo instante.
          approvedByUid: user.uid,
          approvedByName: user.displayName,
          approvedAt: serverTimestamp(),
          sourceApprovedByUid: user.uid,
          sourceApprovedByName: user.displayName,
          sourceApprovedAt: serverTimestamp(),
          saleCompletedByUid: user.uid,
          saleCompletedByName: user.displayName,
          saleCompletedAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
      });
    } catch (err: any) {
      console.error("Erro ao confirmar a reserva:", err);
      throw describeTransferWriteError(err, "Erro ao confirmar a reserva e dar baixa.");
    }
  };


  // ─────────────────────────────────────────────────────────────────
  // Regularização do histórico de transferências
  //
  // Toda transferência assinada grava o seu movimento na MESMA transação que
  // muda o status do pedido — despacho grava TRANSFERENCIA_SAIDA na origem,
  // recebimento grava TRANSFERENCIA_ENTRADA no destino. Ainda assim o registro
  // pode não existir mais: pedidos concluídos por versões antigas do app (antes
  // do movimento passar a ser gravado), histórico limpo em Relatórios, ou
  // exclusão manual de movimentos por um admin.
  //
  // Esta rotina recria SÓ O REGISTRO que falta, com a data real da assinatura.
  // Nunca mexe em saldo: o pneu já saiu e já entrou fisicamente — mexer no
  // estoque aqui contaria a mesma transferência duas vezes. É idempotente:
  // confere no servidor o que já existe (por pedido, lado e SKU) antes de
  // gravar, então rodar de novo não duplica nada.
  // ─────────────────────────────────────────────────────────────────
  const handleSyncTransferMovements = async (): Promise<TransferSyncResult> => {
    if (!user) throw new Error("Sessão expirada. Entre novamente.");
    if (user.role !== "admin" && user.role !== "alimentador") {
      throw new Error("Somente o administrador ou o responsável da filial pode regularizar o histórico.");
    }

    // Alimentador só enxerga e só pode gravar movimentos da própria empresa
    // (ver a regra de movements em firestore.rules). Admin regulariza os dois lados.
    const scopedCompanyId = user.role === "alimentador" ? (user.companyId || "") : "";
    if (user.role === "alimentador" && !scopedCompanyId) {
      throw new Error("Seu usuário não está vinculado a uma empresa.");
    }

    const result: TransferSyncResult = { scanned: 0, alreadyOk: 0, repaired: 0, created: 0, blocked: 0 };
    const movementsRef = collection(db, "movements");

    // Só pedidos que já movimentaram estoque de verdade. EM_TRANSITO tem apenas
    // a saída; CONCLUIDO tem os dois lados. Os demais status não movimentam nada.
    //
    // Reserva de cliente fica de FORA, mesmo concluída: ela não é transferência
    // nenhuma. O pneu foi do balcão para a mão do cliente e já está gravado como
    // SAIDA (com o nome dele). Se entrasse aqui, esta rotina veria "falta a linha
    // de TRANSFERENCIA_SAIDA" — tipo diferente do que existe — e gravaria a mesma
    // venda uma segunda vez, além de tentar uma TRANSFERENCIA_ENTRADA para a
    // empresa sentinela 'CLIENTE', que não existe em `companies`.
    // As reservas CONVERTIDAS em transferência continuam entrando: ali o destino
    // é uma loja de verdade e as duas pontas se movimentam mesmo.
    const relevant = transfers.filter(
      t => (t.status === "EM_TRANSITO" || t.status === "CONCLUIDO") && !isCustomerReservation(t)
    );

    for (const t of relevant) {
      const items = (t.items || []).filter((item: any) => item && item.sku);
      if (items.length === 0) continue;

      const sides = [
        {
          type: "TRANSFERENCIA_SAIDA" as const,
          companyId: t.sourceCompanyId || "",
          companyName: t.sourceCompanyName || "",
          signedAt: t.dispatch?.driver?.signedAt || t.dispatch?.sender?.signedAt || t.delivery?.signedAt || t.updatedAt,
          signedByName: t.dispatch?.sender?.signedByName || t.delivery?.signedByName || "",
          reason: `Transferência para ${t.destinationCompanyName || "outra filial"}`
        },
        ...(t.status === "CONCLUIDO" ? [{
          type: "TRANSFERENCIA_ENTRADA" as const,
          companyId: t.destinationCompanyId || "",
          companyName: t.destinationCompanyName || "",
          signedAt: t.arrival?.driver?.signedAt || t.arrival?.receiver?.signedAt || t.receipt?.signedAt || t.updatedAt,
          signedByName: t.arrival?.receiver?.signedByName || t.receipt?.signedByName || "",
          reason: `Recebido de ${t.sourceCompanyName || "outra filial"}`
        }] : [])
      ];

      const mySides = sides.filter(s => s.companyId && (!scopedCompanyId || s.companyId === scopedCompanyId));
      if (mySides.length === 0) {
        result.blocked += 1;
        continue;
      }

      // A verdade é a do servidor, não a da lista em memória (que é uma janela
      // das últimas movimentações e pode não alcançar pedidos antigos).
      const existingSnap = await getDocs(
        scopedCompanyId
          ? query(movementsRef, where("transferId", "==", t.id), where("companyId", "==", scopedCompanyId))
          : query(movementsRef, where("transferId", "==", t.id))
      );

      // Conta por lado+SKU: assim uma gravação parcial também é completada, e
      // um pedido com o mesmo SKU repetido não perde a segunda linha.
      const existingCount = new Map<string, number>();
      existingSnap.forEach(docSnap => {
        const data: any = docSnap.data();
        const key = `${data.type}|${data.sku}`;
        existingCount.set(key, (existingCount.get(key) || 0) + 1);
      });

      result.scanned += 1;
      const batch = writeBatch(db);
      let createdHere = 0;

      for (const side of mySides) {
        for (const item of items) {
          const key = `${side.type}|${item.sku}`;
          const remaining = existingCount.get(key) || 0;
          if (remaining > 0) {
            existingCount.set(key, remaining - 1);
            continue;
          }

          const quantity = Number(item.quantity) || 0;
          const isEntry = side.type === "TRANSFERENCIA_ENTRADA";
          // Saldo do momento da regularização — o saldo da época da assinatura
          // não existe mais em lugar nenhum. O selo `rebuilt` avisa a tela.
          const currentBalance = stock.find(
            s => s.companyId === side.companyId && s.sku === item.sku
          )?.quantity ?? 0;

          batch.set(doc(movementsRef), {
            sku: item.sku,
            brand: item.brand || "",
            model: item.model || "",
            size: item.size || "",
            type: side.type,
            quantity: isEntry ? quantity : -quantity,
            balanceAfter: currentBalance,
            companyId: side.companyId,
            companyName: side.companyName,
            userId: user.uid,
            userEmail: user.email,
            timestamp: side.signedAt || serverTimestamp(),
            reason: side.signedByName
              ? `${side.reason} — assinado por ${side.signedByName}`
              : side.reason,
            transferId: t.id,
            rebuilt: true
          });
          createdHere += 1;
        }
      }

      if (createdHere === 0) {
        result.alreadyOk += 1;
        continue;
      }

      await batch.commit();
      result.repaired += 1;
      result.created += createdHere;
    }

    return result;
  };

  // Admin-only recovery path: reverses a transfer stuck "in transit" (delivery signed,
  // receipt never confirmed — e.g. goods lost, or created by mistake after dispatch).
  // Restores the source stock and closes the transfer out as cancelled.
  const handleReverseInTransitTransfer = async (transferId: string) => {
    if (!user || user.role !== "admin") return;

    try {
      await runTransaction(db, async (transaction) => {
        const transferRef = doc(db, "transfers", transferId);
        const transferSnap = await transaction.get(transferRef);
        if (!transferSnap.exists()) throw new Error("Pedido de transferência não encontrado.");
        const transferData: any = transferSnap.data();

        if (transferData.status !== "EM_TRANSITO") {
          throw new Error("Só é possível estornar pedidos em trânsito (entrega assinada, recebimento pendente).");
        }

        // Um pedido carrega uma LISTA de itens. A versao anterior lia
        // transferData.sourceStockItemId/quantity/sku — campos de quando a
        // transferencia era de um item so — entao o estorno falhava (ou pior,
        // gravava undefined) em qualquer pedido criado pela tela atual.
        const items = transferData.items || [];
        if (items.length === 0) {
          throw new Error("Pedido não contém itens para estornar.");
        }

        // --- TODAS AS LEITURAS ---
        const pending: { ref: any; item: any; restoredQty: number; exists: boolean }[] = [];
        for (const item of items) {
          const sourceStockRef = doc(db, "stock", item.sourceStockItemId);
          const sourceStockSnap = await transaction.get(sourceStockRef);
          const exists = sourceStockSnap.exists();
          const currentQty = exists ? (sourceStockSnap.data()?.quantity ?? 0) : 0;
          pending.push({
            ref: sourceStockRef,
            item,
            restoredQty: currentQty + (Number(item.quantity) || 0),
            exists
          });
        }

        // --- DEPOIS TODAS AS ESCRITAS ---
        for (const entry of pending) {
          const { ref, item, restoredQty, exists } = entry;

          if (exists) {
            transaction.update(ref, {
              quantity: restoredQty,
              updatedAt: serverTimestamp()
            });
          }

          const movementRef = doc(collection(db, "movements"));
          transaction.set(movementRef, {
            sku: item.sku || "N/A",
            brand: item.brand || "N/A",
            model: item.model || "N/A",
            size: item.size || "N/A",
            type: "AJUSTE",
            quantity: Number(item.quantity) || 0,
            balanceAfter: restoredQty,
            companyId: transferData.sourceCompanyId || "",
            companyName: transferData.sourceCompanyName || "",
            userId: user.uid,
            userEmail: user.email,
            timestamp: serverTimestamp(),
            reason: `Estorno de transferência abandonada em trânsito para ${transferData.destinationCompanyName}` +
              (exists ? "" : " (produto não localizado na origem — apenas registro)"),
            transferId
          });
        }

        transaction.update(transferRef, {
          status: "CANCELADO",
          cancelledByUid: user.uid,
          cancelledByName: user.displayName,
          cancelledAt: serverTimestamp(),
          cancelReason: "Estornado pelo administrador (transferência abandonada em trânsito)",
          updatedAt: serverTimestamp()
        });
      });
    } catch (err: any) {
      console.error("Erro ao estornar transferência:", err);
      throw new Error(err.message || "Erro ao estornar a transferência.");
    }
  };

  // Send support message and console logs via WhatsApp
  const handleSendErrorReport = () => {
    if (!user || !errorComment.trim()) return;

    let message = `*Central Stoque - Relato de Suporte*\n\n`;
    message += `*Usuário:* ${user.displayName}\n`;
    message += `*E-mail:* ${user.email}\n`;
    message += `*Perfil:* ${user.role.toUpperCase()}\n`;
    message += `*Empresa:* ${user.companyName || "Nenhuma"}\n\n`;
    message += `*Relato/Dificuldade:*\n${errorComment.trim()}\n\n`;

    if (sendLogs) {
      const logs = (window as any).getConsoleLogs() || [];
      if (logs.length > 0) {
        message += `*Logs do Console (Últimos 15):*\n\`\`\`\n`;
        const lastLogs = logs.slice(-15).join("\n");
        message += `${lastLogs}\n\`\`\``;
      }
    }

    const whatsappUrl = `https://wa.me/5573991422872?text=${encodeURIComponent(message)}`;
    window.open(whatsappUrl, "_blank");
    setShowReportModal(false);
  };

  // Loading indicator for authorization check
  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#0f172a] flex flex-col items-center justify-center font-sans gap-4 animate-fadeIn select-none">
        <div className="relative flex items-center justify-center">
          <div className="h-12 w-12 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
          <Warehouse className="h-5 w-5 text-blue-400 absolute" />
        </div>
        <div className="text-center space-y-1">
          <p className="text-white font-extrabold text-sm tracking-tight">Central Stoque</p>
          <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Verificando Credenciais...</span>
        </div>
      </div>
    );
  }

  // Not signed-in -> render Auth Screen
  if (!user) {
    // O perfil que a tela de login monta NAO e usado para definir o papel: ela
    // casou a credencial no cliente, e quem decide isso e o servidor. A sessao
    // so comeca depois que `users/{uid}` confirma quem e a pessoa — mesmo
    // caminho do F5, para nao existirem duas verdades sobre o mesmo usuario.
    return (
      <AuthScreen
        onAuthSuccess={async () => {
          const current = auth.currentUser;
          if (!current) return;
          const resolved = await resolveSessionProfile(current);
          if (!resolved) {
            await signOut(auth).catch(() => {});
            alert(
              "Não foi possível confirmar seu perfil de acesso no servidor. " +
              "Tente entrar novamente — se o problema continuar, peça para o " +
              "administrador recadastrar sua credencial."
            );
            return;
          }
          setUser(resolved);
          setActiveTab(resolved.role === "vendedor" ? "catalogo" : "unified");
        }}
      />
    );
  }

  // Calculate overview metrics for top panel header (own company's stock only —
  // ownScopedStock already resolves to everything for admin/vendedor)
  const filteredKpiStock = kpiCompanyId === "ALL" 
    ? ownScopedStock 
    : ownScopedStock.filter(item => item.companyId === kpiCompanyId);

  const totalStockItemsCount = filteredKpiStock.length;
  const totalPneumaticsSum = filteredKpiStock.reduce((acc, item) => acc + (Number(item.quantity) || 0), 0);
  // Quanto desse volume já tem dono. Fica ao lado do total físico porque os dois
  // números são verdadeiros ao mesmo tempo: o pneu está no galpão E não pode ser
  // vendido. Mostrar só o primeiro é o que faz alguém prometer o que não tem.
  const reservedPneumaticsSum = filteredKpiStock.reduce((acc, item) => acc + reservedQuantityOf(item), 0);
  // Reposição se mede pelo que dá para VENDER, não pelo que está na prateleira:
  // um pneu com 6 un, 5 delas reservadas, tem 1 un vendável e é caso de compra.
  // Enquanto esta conta usava `quantity`, o alerta ficava mudo justo nesse caso.
  const lowStockItems = filteredKpiStock.filter(item => isLowStock(item, availableQuantity(item))).length;
  // Capital imobilizado se mede pelo que a loja PAGOU, nao pelo que espera
  // receber — enquanto esta conta usava o preco de venda, o numero na tela era
  // o faturamento potencial do estoque com o nome de capital parado. O preco de
  // venda continua como reserva para o pneu antigo que ainda nao tem custo
  // informado: trocar por zero derrubaria o indicador de todo mundo no dia da
  // atualizacao. Ver `costPrice` em types.ts.
  const totalCostValue = filteredKpiStock.reduce(
    (acc, item) => acc + ((Number(item.costPrice) || Number(item.price) || 0) * (Number(item.quantity) || 0)),
    0
  );
  // Quantos itens ainda estao entrando nessa conta pelo preco de venda. E o que
  // separa "capital imobilizado" de "estimativa" na tela.
  const itemsWithoutCost = filteredKpiStock.filter(item => !(Number(item.costPrice) > 0)).length;

  // ── Visão Geral do vendedor: só o alerta de reposição ────────────────
  // O vendedor enxerga o estoque de TODAS as filiais (é o que permite achar o
  // pneu do cliente na loja vizinha), e a Visão Geral transformava esse acesso
  // num raio-x do grupo: quantos modelos cada loja tem, quantas unidades e —
  // pior — o capital imobilizado, R$ 2,3 milhões na tela de quem só precisa
  // saber se tem pneu para vender. Sobra o alerta de reposição, que é a única
  // dessas quatro contas que muda o que ele faz no balcão: avisa que o pneu
  // está no fim antes de ele prometer a entrega.
  const isSellerKpi = user.role === "vendedor";

  // ── Abas do menu ────────────────────────────────────────────────────
  // UMA lista para o menu lateral e para a barra de baixo do celular. Antes
  // eram duas cópias escritas à mão, e cada aba nova tinha que lembrar das
  // duas. `show` é quem enxerga a aba — a mesma regra que valia nas cópias.
  type NavTab = typeof activeTab;
  type NavItem = {
    tab: NavTab;
    icon: React.ComponentType<{ size?: number; className?: string }>;
    label: string;   // menu lateral
    short: string;   // barra do celular
    show: boolean;
    badge?: number;
    badgeTone?: "gold" | "red";
  };
  const isOwnerOrAdmin = user.role === "alimentador" || user.role === "admin";
  const notSeller = user.role !== "vendedor";
  // Na ordem dos grupos do menu (NAV_GROUPS): Painel, Estoque, Vendas,
  // Relatórios, Sistema. A barra do celular segue a mesma ordem.
  const navItems = ([
    { tab: "analytics", icon: TrendingUp, label: "Painel de Indicadores", short: "Painel", show: notSeller },
    // Solto no topo, junto do Painel (fora de NAV_TAB_GROUP): é consulta, não
    // estoque nem venda. O vendedor também usa — ele só LÊ o que já enxerga.
    { tab: "assistant", icon: Sparkles, label: "Assistente IA", short: "IA", show: true },
    // ── Estoque ──
    { tab: "unified", icon: Warehouse, label: "Estoque Unificado", short: "Geral", show: notSeller },
    { tab: "inventory", icon: Layers, label: "Cadastros e Ajustes", short: "Cadastros", show: isOwnerOrAdmin },
    { tab: "stock-flow", icon: ArrowDownUp, label: "Entradas e Saídas", short: "Ent/Saí", show: notSeller },
    { tab: "transfers", icon: ArrowLeftRight, label: "Transferências", short: "Transf.", show: notSeller },
    { tab: "pdf-import", icon: FileUp, label: "Importar Estoque", short: "Importar", show: notSeller },
    // ── Vendas ──
    { tab: "catalogo", icon: Search, label: "Catálogo e Reservas", short: "Catálogo", show: user.role === "admin" || user.role === "vendedor" },
    // Reservas é a fila que tem cliente esperando do outro lado, e a que trava
    // saldo enquanto ninguém decide.
    {
      tab: "reservations", icon: ShoppingBag, label: user.role === "vendedor" ? "Minhas Reservas" : "Reservas", short: "Reservas",
      show: true, badge: pendingReservationsCount, badgeTone: "gold"
    },
    // Fila de baixa: só para quem decide. O vendedor não abre pedido de baixa
    // (o equivalente dele é a reserva de cliente, que o dono confirma).
    { tab: "exit-approvals", icon: ShieldCheck, label: "Aprovar Baixas", short: "Baixas", show: notSeller, badge: pendingExitCount, badgeTone: "red" },
    // Sugestões: a demanda que o estoque não atendeu.
    { tab: "suggestions", icon: Lightbulb, label: "Sugestões", short: "Sugestões", show: canSeeSuggestions, badge: pendingSuggestionsCount, badgeTone: "gold" },
    // ── Relatórios ──
    // Central profissional imprimível (um por usuário, tipos separados,
    // Premissas de cálculo). Disponível para todo mundo; escopo por filial.
    { tab: "relatorios", icon: FileText, label: "Central de Relatórios", short: "Relatórios", show: true },
    { tab: "reports", icon: Activity, label: "Auditoria & Histórico", short: "Auditoria", show: notSeller },
    // Colada em Auditoria de propósito: as duas leem a mesma coleção; aqui o
    // eixo é a MEDIDA, que é a unidade em que pneu é comprado.
    { tab: "size-history", icon: Ruler, label: "Histórico por Medida", short: "Medidas", show: notSeller },
    // Custo vs preços de venda: mesmo público de Cadastros e Ajustes — quem
    // responde pela loja. Custo e margem não são assunto de balcão.
    { tab: "price-comparison", icon: Scale, label: "Custo vs À Vista vs A Prazo", short: "Custo", show: isOwnerOrAdmin },
    // ── Sistema ──
    {
      tab: "users-admin", icon: Users,
      label: user.role === "admin" ? "Operadores e Senhas" : "Meus Vendedores",
      short: user.role === "admin" ? "Operadores" : "Vendedores",
      show: canManageUsers
    },
    { tab: "how-to-use", icon: BookOpen, label: "Como Usar o Sistema", short: "Ajuda", show: true }
  ] as NavItem[]).filter(item => item.show);

  // Menu largo (com os nomes) só a partir de 1024px e se a pessoa não recolheu.
  const wideNav = !sidebarCollapsed;
  const badgeClass = (tone?: "gold" | "red") =>
    tone === "red" ? "bg-red-500 text-white" : "bg-gold-500 text-slate-900";

  return (
    <div className="min-h-screen bg-slate-50/70 flex flex-col md:flex-row font-sans transition-colors text-slate-800">
      
      {/* ====== MENU LATERAL (a partir de 768px) ======
          Coluna só de ícones no tablet e quando recolhido; com os nomes a partir
          de 1024px. A lista de abas ROLA quando não cabe na altura (notebook de
          tela baixa): antes ela passava do fim da tela e as últimas abas ficavam
          inalcançáveis, embaixo do cartão do usuário. */}
      <aside
        className={`hidden md:flex ${wideNav ? "md:w-[72px] lg:w-64" : "md:w-[72px]"} bg-[#0b0f19] text-white flex-col border-r border-gold-500/10 sticky top-0 h-screen z-40 shrink-0 transition-[width] duration-200`}
      >
        {/* Topo: logo, sino e as abas */}
        <div className={`flex flex-col flex-1 min-h-0 gap-5 ${wideNav ? "p-3 lg:p-5" : "p-3"}`}>
          <div className={`flex items-center gap-2 ${wideNav ? "flex-col lg:flex-row lg:justify-between" : "flex-col"}`}>
            <div className="flex items-center gap-3 min-w-0">
              <div className="h-10 w-10 rounded-xl bg-gradient-to-tr from-gold-600 via-gold-500 to-amber-200 text-[#0f172a] flex items-center justify-center shadow-lg shadow-gold-500/20 font-black hover:scale-105 active:scale-95 transition-all duration-300 border border-gold-300/30 shrink-0">
                <Warehouse className="h-5 w-5 stroke-[2.2]" />
              </div>
              <div className={wideNav ? "hidden lg:block min-w-0" : "hidden"}>
                <h1 className="text-sm font-black text-white tracking-tight leading-none uppercase flex items-center gap-1">
                  Central Stoque <span className="text-[9px] text-gold-400 font-black tracking-normal lowercase italic bg-gold-500/10 px-1.5 py-0.5 rounded-md border border-gold-500/20">v2.0</span>
                </h1>
              </div>
            </div>
            <NotificationBell
              notifications={notifications}
              unreadCount={unreadCount}
              onMarkAllAsRead={markAllAsRead}
              onNotificationClick={handleNotificationClick}
              theme="dark"
              align="left"
            />
          </div>

          {/* Telas em grupos (Estoque, Vendas, Relatórios, Sistema) — ver
              components/SidebarNav.tsx. */}
          <SidebarNav
            items={navItems}
            activeTab={activeTab}
            onSelect={setActiveTab}
            openGroup={openNavGroup}
            onOpenGroupChange={setOpenNavGroup}
            wide={wideNav}
          />
        </div>

        {/* Base: recolher o menu, usuário, senha e sair — sempre à vista */}
        <div className={`border-t border-slate-900 bg-slate-950/40 shrink-0 ${wideNav ? "p-3 lg:p-4" : "p-3"}`}>
          <button
            type="button"
            onClick={toggleSidebar}
            className={`hidden lg:flex w-full items-center gap-2 mb-3 px-2 py-1.5 rounded-lg text-[11px] font-bold text-slate-400 hover:text-white hover:bg-slate-900 transition-all cursor-pointer ${
              wideNav ? "justify-start" : "justify-center"
            }`}
            title={wideNav ? "Recolher o menu (só ícones)" : "Mostrar o menu com os nomes"}
            aria-label={wideNav ? "Recolher o menu" : "Expandir o menu"}
          >
            {wideNav ? (
              <>
                <PanelLeftClose size={15} className="shrink-0" /> Recolher menu
              </>
            ) : (
              <PanelLeftOpen size={15} />
            )}
          </button>

          <div className={`flex items-center gap-2.5 ${wideNav ? "flex-col lg:flex-row lg:justify-between" : "flex-col"}`}>
            <div className="flex items-center gap-2.5 min-w-0" title={user.displayName}>
              <div className="h-9 w-9 rounded-lg bg-slate-900 border border-gold-500/30 flex items-center justify-center text-gold-400 font-extrabold text-xs uppercase shadow-inner shrink-0">
                {user.displayName.substring(0, 2)}
              </div>
              <div className={wideNav ? "hidden lg:block text-left leading-none space-y-1 min-w-0" : "hidden"}>
                <span className="text-xs font-extrabold text-white block truncate max-w-[110px]" title={user.displayName}>
                  {user.displayName}
                </span>
                {user.role === "admin" ? (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[7px] font-black bg-gold-600/20 text-gold-400 border border-gold-500/30 uppercase tracking-widest font-mono">
                    <ShieldCheck size={8} className="stroke-[2.5px]" /> Admin Master
                  </span>
                ) : user.role === "vendedor" ? (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[7px] font-bold bg-blue-900/40 border border-blue-500/30 text-blue-300 uppercase tracking-wider">
                    Vendedor
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[7px] font-bold bg-slate-800 border border-slate-700 text-slate-300 uppercase tracking-wider">
                    Dono da Empresa
                  </span>
                )}
                {/* Linha de atuação: quem vê uma linha só sabe por quê. */}
                {lineScope && (
                  <span
                    className="ml-1 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[7px] font-black bg-amber-500/15 border border-amber-400/30 text-amber-300 uppercase tracking-wider"
                    title="Este acesso vê só esta linha de produtos"
                  >
                    {lineScopeShort(lineScope)}
                  </span>
                )}
              </div>
            </div>

            <div className={`flex items-center gap-0.5 ${wideNav ? "flex-col lg:flex-row" : "flex-col"}`}>
              {user.credentialId && (
                <button
                  type="button"
                  onClick={() => {
                    setChangePasswordError("");
                    setNewPassword("");
                    setShowChangePasswordModal(true);
                  }}
                  className="p-1.5 text-slate-400 hover:text-gold-400 rounded-lg hover:bg-slate-900 transition-all cursor-pointer shrink-0"
                  title="Alterar minha senha de acesso"
                >
                  <Key size={14} />
                </button>
              )}
              <button
                type="button"
                onClick={handleLogout}
                className="p-1.5 text-slate-400 hover:text-red-400 rounded-lg hover:bg-slate-900 transition-all cursor-pointer shrink-0"
                title="Sair do sistema"
              >
                <LogOut size={15} />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* ====== MOBILE HEADER: Visible only on cellphones ====== */}
      <header className="md:hidden bg-[#0b0f19] border-b border-gold-500/10 text-white p-4 flex items-center justify-between z-40 sticky top-0 backdrop-blur-md bg-opacity-95">
        <div className="flex items-center gap-2.5">
          <div className="h-8 w-8 rounded-lg bg-gradient-to-tr from-gold-600 via-gold-500 to-amber-200 text-[#0f172a] flex items-center justify-center border border-gold-300/30">
            <Warehouse className="h-4.5 w-4.5 stroke-[2.2]" />
          </div>
          <div>
            <h1 className="text-xs font-black text-white tracking-tight leading-none uppercase">
              Central Stoque <span className="text-[8px] text-gold-400 font-bold lowercase italic px-1 py-0.2 rounded border border-gold-500/10">v2.0</span>
            </h1>
          </div>
        </div>
        
        <div className="flex items-center gap-1">
          <NotificationBell
            notifications={notifications}
            unreadCount={unreadCount}
            onMarkAllAsRead={markAllAsRead}
            onNotificationClick={handleNotificationClick}
            theme="dark"
            align="right"
          />
          {/* Trocar a senha também pelo celular — antes só havia no menu do computador. */}
          {user.credentialId && (
            <button
              type="button"
              onClick={() => {
                setChangePasswordError("");
                setNewPassword("");
                setShowChangePasswordModal(true);
              }}
              className="p-1.5 text-slate-400 hover:text-gold-400 rounded-lg hover:bg-slate-900 transition-all"
              title="Alterar minha senha de acesso"
              aria-label="Alterar minha senha de acesso"
            >
              <Key size={16} />
            </button>
          )}
          <button
            type="button"
            onClick={handleLogout}
            className="p-1.5 text-slate-400 hover:text-red-400 rounded-lg hover:bg-slate-900 transition-all"
            title="Sair do sistema"
          >
            <LogOut size={16} />
          </button>
        </div>
      </header>

      {/* Barra de baixo do celular. Rola de lado (são mais abas do que cabem) e
          se reposiciona sozinha na aba aberta — ver mobileNavRef. O espaço de
          baixo respeita a barra de gestos do iPhone quando o app está instalado. */}
      <nav
        ref={mobileNavRef}
        aria-label="Menu principal"
        className="no-scrollbar md:hidden bg-[#0b0f19] border-t border-gold-500/20 fixed bottom-0 inset-x-0 z-40 flex items-stretch divide-x divide-slate-800 shadow-[0_-4px_25px_rgba(0,0,0,0.2)] overflow-x-auto overscroll-x-contain"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        {navItems.map(item => {
          const Icon = item.icon;
          const active = activeTab === item.tab;
          const badge = item.badge || 0;
          return (
            <button
              key={item.tab}
              type="button"
              data-active={active ? "true" : undefined}
              onClick={() => setActiveTab(item.tab)}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              className={`relative h-16 min-w-[68px] flex-1 shrink-0 flex flex-col items-center justify-center gap-1 px-1 transition-all ${
                active ? "text-gold-400 bg-slate-950 font-black shadow-inner" : "text-slate-400 hover:bg-slate-900/10"
              }`}
            >
              <Icon size={18} />
              {badge > 0 && (
                <span className={`absolute top-2 right-1/2 translate-x-4 inline-flex items-center justify-center min-w-[15px] h-[15px] px-1 rounded-full text-[8px] font-black ${badgeClass(item.badgeTone)}`}>
                  {badge}
                </span>
              )}
              <span className="text-[9px] font-extrabold uppercase tracking-wide whitespace-nowrap">{item.short}</span>
            </button>
          );
        })}
      </nav>

      {/* Right Side Content Panel */}
      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        <main className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 mb-[calc(5rem+env(safe-area-inset-bottom))] md:mb-6 flex-1 space-y-6">
        
        {/* Sub-Header KPI Dashlet Cards */}
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-black tracking-tight text-slate-800">Visão Geral</h2>
            {(user.role === "admin" || user.role === "vendedor") && (
              <select
                value={kpiCompanyId}
                onChange={(e) => setKpiCompanyId(e.target.value)}
                className="text-xs font-bold text-slate-700 bg-white border border-slate-200 rounded-xl px-3 py-1.5 shadow-sm outline-none cursor-pointer focus:ring-2 focus:ring-gold-500/20 focus:border-gold-500 transition-all"
              >
                <option value="ALL">Todas as Lojas</option>
                {companies.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            )}
          </div>
          <div className={`grid gap-5 font-sans ${
            isSellerKpi ? "grid-cols-1 sm:max-w-xs" : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4"
          }`}>

            {/* Card 1: Total SKUs */}
            {!isSellerKpi && (
            <div className="bg-white p-5 rounded-2xl border border-slate-200/70 shadow-[0_4px_20px_rgba(0,0,0,0.015)] flex items-center justify-between hover:scale-[1.01] transition-transform duration-250">
            <div className="space-y-1">
              <span className="text-[10px] font-extrabold text-slate-400 uppercase tracking-widest block">Modelos Cadastrados</span>
              <p className="text-2xl font-black text-slate-900 tracking-tight">{totalStockItemsCount}</p>
            </div>
            <div className="h-11 w-11 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center border border-blue-100 shadow-inner">
              <PackageCheck size={20} className="stroke-[1.8]" />
            </div>
          </div>
          )}

          {/* Card 2: Total Sum of physical pneumatics units */}
          {!isSellerKpi && (
          <div className="bg-white p-5 rounded-2xl border border-slate-200/70 shadow-[0_4px_20px_rgba(0,0,0,0.015)] flex items-center justify-between hover:scale-[1.01] transition-transform duration-250">
            <div className="space-y-1">
              <span className="text-[10px] font-extrabold text-slate-400 uppercase tracking-widest block">Volume de Pneus</span>
              <p className="text-2xl font-black text-slate-900 tracking-tight">
                {totalPneumaticsSum} <span className="text-xs font-bold text-slate-500 font-sans uppercase">unid.</span>
              </p>
              {reservedPneumaticsSum > 0 && (
                <span className="inline-flex items-center gap-1 text-[10px] font-black text-amber-700 uppercase tracking-wider">
                  {reservedPneumaticsSum} un reservadas · {Math.max(0, totalPneumaticsSum - reservedPneumaticsSum)} livres
                </span>
              )}
            </div>
            <div className="h-11 w-11 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center border border-sky-100 shadow-inner">
              <TrendingUp size={20} className="stroke-[1.8]" />
            </div>
          </div>
          )}

          {/* Card 3: Alert items — o único que sobra para o vendedor */}
          <div className="bg-white p-5 rounded-2xl border border-slate-200/70 shadow-[0_4px_20px_rgba(0,0,0,0.015)] flex items-center justify-between hover:scale-[1.01] transition-transform duration-250">
            <div className="space-y-1">
              <span className="text-[10px] font-extrabold text-slate-400 uppercase tracking-widest block">Alertas de Reposição</span>
              <p className="text-2xl font-black text-red-600 tracking-tight flex items-baseline gap-1">
                {lowStockItems} <span className="text-xs font-bold text-slate-500 font-sans uppercase">críticos</span>
              </p>
            </div>
            <div className={`h-11 w-11 rounded-xl flex items-center justify-center border shadow-inner transition-colors duration-300 ${
              lowStockItems > 0 
                ? "bg-red-50 text-red-600 border-red-100 animate-pulse" 
                : "bg-slate-50 text-slate-400 border-slate-100"
            }`}>
              <PackageOpen size={20} className="stroke-[1.8]" />
            </div>
          </div>

          {/* Card 4: Capital Imobilizado */}
          {!isSellerKpi && (
          <div className="bg-white p-5 rounded-2xl border border-slate-200/70 shadow-[0_4px_20px_rgba(0,0,0,0.015)] flex items-center justify-between hover:scale-[1.01] transition-transform duration-250">
              <div className="space-y-1">
                <span className="text-[10px] font-extrabold text-slate-400 uppercase tracking-widest block">Capital Imobilizado</span>
                <p className="text-xl font-black text-emerald-600 tracking-tight">
                  {new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(totalCostValue)}
                </p>
                {/* Sem esta linha, um total inflado pelo preco de venda seria
                    indistinguivel de um total real — e a conta so fica certa
                    quando o custo de cada produto estiver preenchido. */}
                {itemsWithoutCost > 0 && (
                  <span className="text-[10px] font-bold text-amber-600 block leading-tight">
                    {itemsWithoutCost} produto{itemsWithoutCost > 1 ? "s" : ""} sem custo informado — contando pelo preço de venda
                  </span>
                )}
              </div>
              <div className="h-11 w-11 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center border border-emerald-100 shadow-inner">
                <DollarSign size={20} className="stroke-[1.8]" />
              </div>
            </div>
          )}

          </div>
        </div>

        {/* Pneus que chegaram por transferência sem preço (antes da correção de
            27/11/2026): aviso com a lista e o botão que puxa os valores da origem. */}
        {transferRepairList.length > 0 &&
          (activeTab === "inventory" || activeTab === "unified" || activeTab === "transfers" || activeTab === "analytics") && (
            <div className="mb-4 p-4 rounded-2xl border border-amber-200 bg-amber-50 text-amber-900 space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <ArrowLeftRight size={18} className="shrink-0 text-amber-600" />
                <p className="flex-1 text-xs font-semibold leading-relaxed">
                  <strong>
                    {transferRepairList.length} pneu{transferRepairList.length > 1 ? "s" : ""} chegaram por transferência sem preço
                  </strong>{" "}
                  (à vista, a prazo e custo zerados). O sistema achou os valores na loja de origem. Confira a lista e puxe com um
                  clique: só o que está zerado é preenchido.
                </p>
                <button
                  type="button"
                  onClick={handleRepairTransferValues}
                  disabled={repairingTransfers}
                  className="shrink-0 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black uppercase tracking-wider cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
                >
                  {repairingTransfers ? <Loader2 size={13} className="animate-spin" /> : null}
                  {repairingTransfers ? "Corrigindo…" : "Puxar valores da origem"}
                </button>
              </div>
              <details className="text-[11px] font-semibold">
                <summary className="cursor-pointer text-amber-800 font-bold">Ver a lista</summary>
                <ul className="mt-2 space-y-1 max-h-56 overflow-y-auto pr-1">
                  {transferRepairList.map(repair => {
                    const brl = (value: unknown) =>
                      Number(value) > 0 ? Number(value).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "—";
                    return (
                      <li key={repair.item.id} className="flex flex-wrap gap-x-2 border-b border-amber-100 pb-1">
                        <span className="font-black">{repair.item.companyName}</span>
                        <span className="font-mono">{repair.item.sku}</span>
                        <span>
                          {repair.item.size} {repair.item.brand} {repair.item.model}
                        </span>
                        <span className="text-amber-700">
                          ← {repair.source?.companyName}: à vista {brl(repair.fields.priceCash ?? repair.fields.price)}, a prazo{" "}
                          {brl(repair.fields.priceInstallment)}
                          {repair.fields.costPrice !== undefined ? `, custo ${brl(repair.fields.costPrice)}` : ""}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </details>
            </div>
          )}

        {/* Dynamic Tab Panel switches */}
        <div className="transition-all duration-200">
        {/* Keyed by activeTab so a caught error resets automatically when the user
            switches away instead of leaving this panel permanently broken. */}
        <ErrorBoundary key={activeTab} variant="panel">
        <Suspense fallback={
          <div className="flex items-center justify-center py-20 text-slate-400">
            <div className="h-5 w-5 border-2 border-gold-500 border-t-transparent rounded-full animate-spin"></div>
          </div>
        }>
          {activeTab === "catalogo" && (
            <PublicStock
              user={user}
              lineScope={lineScope}
              movements={visibleMovements}
              onCreateTransfer={handleCreateTransfer}
              onCreateSuggestion={handleCreateSuggestion}
            />
          )}

          {/* Assistente IA local: mesma aba do Estoque Unificado, aberta
              direto pelo menu. Lê o que a pessoa já enxerga (linha de atuação
              incluída) e não escreve nada. */}
          {activeTab === "assistant" && (
            <div className="bg-white p-4 sm:p-6 rounded-3xl border border-slate-200 shadow-sm">
              <AssistantChat
                items={visibleStock}
                movements={visibleMovements}
                companies={companies}
                user={user}
              />
            </div>
          )}


          {activeTab === "unified" && (
            <div className="space-y-4">
              {loadingData && (
                <div className="bg-blue-50 border border-blue-100/60 text-blue-800 px-4 py-3 rounded-xl text-xs flex items-center justify-center gap-2 shadow-sm animate-fadeIn">
                  <div className="h-3 w-3 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
                  Sincronizando estoque operacional em tempo real...
                </div>
              )}
              <UnifiedStock
                items={visibleStock}
                movements={visibleMovements}
                user={user}
                companies={companies}
                onUpdateItem={handleUpdateItem} 
                onAddItem={handleAddItem} 
                onAddCompany={handleAddCompany}
                onRegisterFlow={
                  user.role === "admin" || user.role === "alimentador"
                    ? handleRegisterStockFlow
                    : undefined
                }
              />
            </div>
          )}

          {activeTab === "inventory" && (
            <div className="space-y-4">
              {loadingData && (
                <div className="bg-blue-50 border border-blue-100/60 text-blue-800 px-4 py-3 rounded-xl text-xs flex items-center justify-center gap-2 shadow-sm animate-fadeIn">
                  <div className="h-3 w-3 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
                  Sincronizando estoque operacional em tempo real...
                </div>
              )}
              <StockTable
                items={ownScopedStock}
                allItems={visibleStock}
                movements={visibleMovements}
                movementsTruncated={movementsTruncated}
                isAdmin={user.role === "admin"}
                user={user}
                companies={companies}
                onAddItem={handleAddItem}
                onUpdateItem={handleUpdateItem}
                onDeleteItem={handleDeleteItem}
                onClearStock={handleClearCompanyStock}
                onRestoreBackup={handleRestoreBackup}
                onSyncStoreStock={user.role === "admin" ? handleSyncStoreStock : undefined}
                onRegisterFlow={
                  user.role === "admin" || user.role === "alimentador"
                    ? handleRegisterStockFlow
                    : undefined
                }
              />
            </div>
          )}

          {/* Custo vs À Vista vs A Prazo. Recebe `ownScopedStock` pela mesma
              razão de Cadastros e Ajustes: o dono compara os pneus da loja
              dele, o administrador compara os de todas. */}
          {activeTab === "price-comparison" && (user.role === "admin" || user.role === "alimentador") && (
            <div className="space-y-4">
              {loadingData && (
                <div className="bg-blue-50 border border-blue-100/60 text-blue-800 px-4 py-3 rounded-xl text-xs flex items-center justify-center gap-2 shadow-sm animate-fadeIn">
                  <div className="h-3 w-3 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
                  Sincronizando estoque operacional em tempo real...
                </div>
              )}
              <PriceComparison
                items={ownScopedStock}
                companies={companies}
                user={user}
                isAdmin={user.role === "admin"}
                onUpdateItem={handleUpdateItem}
              />
            </div>
          )}

          {activeTab === "size-history" && user.role !== "vendedor" && (
            <SizeHistory
              stock={visibleStock}
              companies={companies}
              user={user}
              lineScope={lineScope}
              movementInScope={movementInScope}
            />
          )}

          {activeTab === "stock-flow" && (
            <StockFlow
              stock={visibleStock}
              movements={visibleMovements}
              movementsTruncated={movementsTruncated}
              onLoadMore={() => setMovementsLimit(prev => prev + MOVEMENTS_STEP)}
              loadingMore={loadingData}
              companies={companies}
              user={user}
              transfers={visibleTransfers}
              onRegister={handleRegisterStockFlow}
              onReverse={user.role === "admin" ? handleReverseStockFlowOperation : undefined}
              onSyncTransfers={
                user.role === "admin" || user.role === "alimentador"
                  ? handleSyncTransferMovements
                  : undefined
              }
            />
          )}

          {activeTab === "pdf-import" && (
            <PDFImporter
              onSaveImportedItems={handleSaveImportedItems}
              userEmail={user.email}
              companies={companies}
              user={user}
            />
          )}

          {activeTab === "relatorios" && (
            <ReportsCenter
              items={visibleStock}
              companies={companies}
              user={user}
              movements={visibleMovements}
              movementsTruncated={movementsTruncated}
              loadingMore={loadingData}
              onLoadMoreMovements={() => setMovementsLimit(prev => prev + MOVEMENTS_STEP)}
              lineScope={lineScope}
            />
          )}

          {activeTab === "reports" && (
            <MovementReports
              logs={visibleMovements}
              isAdmin={user.role === "admin"}
              onDeleteLog={handleDeleteMovementLog}
              onClearLogs={handleClearMovementLogs}
              truncated={movementsTruncated}
              loadingMore={loadingData}
              onLoadMore={() => setMovementsLimit(prev => prev + MOVEMENTS_STEP)}
            />
          )}

          {activeTab === "analytics" && (
            <DashboardAnalytics
              items={visibleStock}
              movements={visibleMovements}
              movementsTruncated={movementsTruncated}
              companies={companies}
              user={user}
            />
          )}

          {activeTab === "reservations" && (
            <Reservations
              reservations={reservations}
              // Pedidos de baixa em análise prendem pneu igual a uma reserva.
              // Sem isto, a pessoa via "reservado" no estoque e encontrava esta
              // tela vazia — a resposta não existia em lugar nenhum.
              pendingExits={visibleStockExits.filter(e => e.status === "PENDENTE")}
              companies={companies}
              user={user}
              onConfirmSale={handleCompleteSale}
              onApproveStep={handleApproveReservationStep}
              onReject={handleRejectTransferRequest}
              onCancel={handleCancelTransfer}
              onForceRelease={handleForceReleaseReservation}
              onDelete={handleDeleteTransfer}
              stock={visibleStock}
            />
          )}

          {activeTab === "exit-approvals" && user.role !== "vendedor" && (
            <ExitApprovals
              exits={visibleStockExits}
              stock={visibleStock}
              companies={companies}
              user={user}
              onApprove={handleApproveStockExit}
              onReject={handleRejectStockExit}
              onCancel={handleCancelStockExit}
            />
          )}

          {activeTab === "suggestions" && canSeeSuggestions && (
            <Suggestions
              suggestions={visibleSuggestions}
              companies={companies}
              user={user}
              onResolve={handleResolveSuggestion}
              onDelete={handleDeleteSuggestion}
            />
          )}

          {activeTab === "transfers" && (
            <TransferOrders
              transfers={stockTransfers}
              stock={visibleStock}
              companies={companies}
              user={user}
              onCreateTransfer={handleCreateTransfer}
              onCancelTransfer={handleCancelTransfer}
              onApproveRequest={handleApproveTransferRequest}
              onRejectRequest={handleRejectTransferRequest}
              onReserveItems={handleReserveTransferItems}
              onReleaseReservation={handleReleaseTransferReservation}
              onSignSenderDispatch={handleSignSenderDispatch}
              onCompleteDispatch={handleCompleteDispatch}
              onSignReceiverArrival={handleSignReceiverArrival}
              onCompleteArrival={handleCompleteArrival}
              onReverseTransfer={handleReverseInTransitTransfer}
              onDeleteTransfer={handleDeleteTransfer}
            />
          )}

          {activeTab === "users-admin" && canManageUsers && (
            <UsersAdmin
              companies={companies}
              currentUser={{ role: user.role, companyId: user.companyId, companyName: user.companyName, lineScope }}
              stock={stock}
              costProtection={{
                status: privateCostsStatus,
                publicWithCost: publicCostEntries.filter(entry => entry.value > 0).length,
                publicFields: publicCostEntries.length,
                saved: privateCosts.size
              }}
            />
          )}

          {activeTab === "how-to-use" && (
            <HowToUse />
          )}
        </Suspense>
        </ErrorBoundary>
        </div>

        </main>
      </div>

      {/* CHANGE PASSWORD MODAL */}
      {showChangePasswordModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50 animate-fadeIn">
          <div className="bg-white rounded-3xl p-6 max-w-md w-full border border-slate-200 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                <Key size={16} className="text-gold-600" /> Alterar Minha Senha
              </h3>
              <button 
                onClick={() => setShowChangePasswordModal(false)}
                className="p-1 text-slate-400 hover:text-slate-650 hover:bg-slate-150 rounded-lg transition-colors cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
            
            {changePasswordError && (
              <div className="bg-red-50 text-red-700 p-3 rounded-xl text-xs font-semibold border-l-4 border-red-500">
                {changePasswordError}
              </div>
            )}
            
            <form onSubmit={handleChangePassword} className="space-y-4">
              <div>
                <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1.5">
                  Nova Senha Secreta *
                </label>
                <input
                  type="password"
                  required
                  placeholder="Mínimo de 4 caracteres recomendados"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full px-3 py-2 text-xs text-slate-800 bg-white border border-slate-200 rounded-xl outline-none focus:ring-4 focus:ring-gold-500/10 focus:border-gold-500 transition-all font-semibold"
                />
                <span className="text-[10px] text-slate-400 mt-1 block font-semibold leading-relaxed">
                  Atenção: Ao alterar sua senha, você passará a utilizar essa nova credencial na etapa 2 do login.
                </span>
              </div>
              
              <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={() => setShowChangePasswordModal(false)}
                  className="px-4 py-2 border border-slate-200 text-slate-500 rounded-xl text-xs font-extrabold hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={changePasswordLoading}
                  className="px-4 py-2 bg-gradient-to-r from-gold-600 to-amber-550 text-white rounded-xl text-xs font-extrabold shadow-md hover:scale-[1.01] active:scale-[0.99] transition-all cursor-pointer flex items-center gap-1.5"
                >
                  {changePasswordLoading && <Loader2 size={12} className="animate-spin" />}
                  Salvar Nova Senha
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* NOTIFICATION TOAST: pops up for brand-new transfer/stock events regardless of active tab */}
      <NotificationToast notifications={notifications} onNotificationClick={handleNotificationClick} />

      {/* FLOATING REPORT ERROR BUTTON */}
      <button
        onClick={() => {
          setErrorComment("");
          setSendLogs(true);
          setShowReportModal(true);
        }}
        className="fixed bottom-20 md:bottom-6 right-6 z-40 flex items-center gap-2 px-4 py-3 bg-red-600 hover:bg-red-700 text-white rounded-full shadow-lg font-bold text-xs transition-all hover:scale-105 active:scale-95 cursor-pointer border border-red-500/10"
        title="Reportar erro ou dificuldade via WhatsApp"
      >
        <span className="relative flex h-2 w-2">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75"></span>
          <span className="relative inline-flex rounded-full h-2 w-2 bg-white"></span>
        </span>
        Reportar Erro / Dificuldade
      </button>

      {/* REPORT ERROR MODAL */}
      {showReportModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50 animate-fadeIn">
          <div className="bg-white rounded-3xl p-6 max-w-md w-full border border-slate-200 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider flex items-center gap-1.5 text-red-600">
                <Warehouse size={16} /> Reportar Suporte / Dificuldade
              </h3>
              <button 
                onClick={() => setShowReportModal(false)}
                className="p-1 text-slate-400 hover:text-slate-650 hover:bg-slate-150 rounded-lg transition-colors cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="text-xs text-slate-500 leading-relaxed font-semibold">
              Descreva o problema, dificuldade ou sugestão de melhoria. Seu relato será enviado diretamente via WhatsApp, junto com os logs do sistema para análise.
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-[10px] font-black text-slate-500 uppercase tracking-wider mb-1.5">
                  Seu Relato / Dificuldade / Sugestão *
                </label>
                <textarea
                  required
                  rows={4}
                  value={errorComment}
                  onChange={(e) => setErrorComment(e.target.value)}
                  placeholder="Ex: Estou com dificuldade para importar a tabela... / Gostaria de relatar um erro na tela..."
                  className="w-full px-3 py-2 text-xs text-slate-800 bg-white border border-slate-200 rounded-xl outline-none focus:ring-4 focus:ring-red-500/10 focus:border-red-500 transition-all font-semibold resize-none"
                />
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="sendLogs"
                  checked={sendLogs}
                  onChange={(e) => setSendLogs(e.target.checked)}
                  className="rounded text-red-600 focus:ring-red-500 h-4 w-4 border-slate-300 cursor-pointer"
                />
                <label htmlFor="sendLogs" className="text-xs font-bold text-slate-600 cursor-pointer select-none">
                  Incluir logs técnicos do sistema (Recomendado)
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setShowReportModal(false)}
                className="px-4 py-2 border border-slate-200 text-slate-500 rounded-xl text-xs font-extrabold hover:bg-slate-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSendErrorReport}
                disabled={!errorComment.trim()}
                className="px-4 py-2 bg-gradient-to-r from-red-600 to-red-500 text-white rounded-xl text-xs font-extrabold shadow-md hover:scale-[1.01] active:scale-[0.99] transition-all cursor-pointer disabled:opacity-50"
              >
                Enviar via WhatsApp
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
