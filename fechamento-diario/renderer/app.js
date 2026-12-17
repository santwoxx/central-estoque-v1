import { initializeApp } from 'firebase/app';
import {
  initializeAuth,
  indexedDBLocalPersistence,
  signInAnonymously,
  signInWithCredential,
  GoogleAuthProvider,
  onAuthStateChanged,
  signOut
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  getDocFromServer,
  doc,
  setDoc,
  Timestamp
} from 'firebase/firestore';

// ─────────────────────────────────────────────────────────────────
// FECHAMENTO CENTRAL ESTOQUE — tela
//
// Esta parte entra no sistema e LÊ o banco. Quem monta a planilha e grava no
// disco é o processo principal (electron/main.js), que pede os dados do dia
// por `onCollect` — às 18h, na recuperação de um dia perdido, ou no botão.
//
// A única escrita no banco é o próprio perfil da sessão (users/{uid}), no
// login — exigido pelas regras do Firestore para liberar a leitura.
//
// SESSÃO: nenhuma senha fica guardada no computador. A versão anterior salvava
// usuário e senha em texto puro para entrar sozinha todo dia. Agora o login do
// Firebase fica guardado pelo próprio Firebase (como no navegador), e o papel e
// a loja são relidos do servidor em users/{uid} a cada abertura — o mesmo que o
// sistema faz no navegador desde que parou de confiar no localStorage.
// ─────────────────────────────────────────────────────────────────

const firebaseConfig = {
  apiKey: 'AIzaSyDXen38LRqBt2qkCkS2nlAPhWVhyZfwDs4',
  authDomain: 'central-autocar.firebaseapp.com',
  projectId: 'central-autocar',
  storageBucket: 'central-autocar.firebasestorage.app',
  messagingSenderId: '560659713877',
  appId: '1:560659713877:web:6cb4be62d099494a5c29dc'
};

const fbApp = initializeApp(firebaseConfig);
// Sem resolvedor de popup: o login Google acontece no navegador (google.html),
// e aqui só entra o comprovante. Isso também evita carregar scripts do Google
// dentro do programa.
const auth = initializeAuth(fbApp, { persistence: indexedDBLocalPersistence });
const db = getFirestore(fbApp);

// Mesma lista das regras do Firestore (isAdminEmail) e do sistema.
const ADMIN_EMAILS = [
  'brisasofc@gmail.com',
  'natandsantosmarinho10@gmail.com',
  'isaacbomfim.te@gmail.com',
  'isaacbomfim.00@gmail.com'
];

let session = null; // { uid, email, role, displayName, companyId, companyName }

// ── Utilidades ───────────────────────────────────────────────────

const $ = (id) => document.getElementById(id);

function showView(name) {
  ['boot', 'login', 'step2', 'main'].forEach((v) => {
    $(`view-${v}`).classList.toggle('hidden', v !== name);
  });
}

function showMessage(container, kind, text) {
  container.innerHTML = text ? `<div class="msg ${kind}">${text}</div>` : '';
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// Timestamp do Firestore, Date, número ou nada → milissegundos.
function toMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  if (value instanceof Date) return value.getTime();
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

function dayLabel(key) {
  const [y, m, d] = key.split('-');
  return `${d}/${m}/${y}`;
}

function brl(v) {
  return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function friendlyError(err) {
  const code = (err && err.code) || '';
  if (code === 'resource-exhausted') {
    return 'O banco atingiu o limite diário do plano gratuito do Firebase e recusou a leitura. Nada foi perdido — o programa tenta de novo sozinho.';
  }
  if (code === 'permission-denied') {
    return 'O banco recusou a leitura por permissão. Saia da conta e entre de novo — se o seu papel mudou no sistema, é isso que atualiza.';
  }
  if (code === 'unavailable' || code === 'auth/network-request-failed') {
    return 'Sem conexão com a internet no momento.';
  }
  return (err && err.message) || String(err);
}

// ── Perfil da sessão ─────────────────────────────────────────────
// Relido do SERVIDOR: é o documento que as regras do Firestore usam para
// decidir o que esta sessão pode ler. Se não existe, a sessão não serve.
async function readProfile(user) {
  const email = (user.email || '').toLowerCase().trim();
  const isAdminEmail = ADMIN_EMAILS.includes(email);

  // Falha de REDE sobe como erro (quem chama tenta de novo); só documento que
  // de fato não existe vira `null`. Confundir os dois deslogava a pessoa toda
  // vez que o computador ligava antes da internet — e aí o fechamento das 18h
  // encontrava o programa sem sessão.
  const snap = await getDocFromServer(doc(db, 'users', user.uid));
  const data = snap.exists() ? snap.data() : null;

  if (!data && !isAdminEmail) return null;

  let role = data && data.role === 'user' ? 'alimentador' : (data && data.role) || 'alimentador';
  if (isAdminEmail) role = 'admin';

  return {
    uid: user.uid,
    email: user.email || '',
    role,
    displayName: (data && data.displayName) || user.displayName || 'Usuário',
    companyId: (data && data.companyId) || '',
    companyName: (data && data.companyName) || ''
  };
}

// O fechamento é de quem opera estoque. Vendedor não tem loja para fechar.
function canClose(profile) {
  return profile && (profile.role === 'admin' || profile.role === 'alimentador');
}

// ── Credencial do sistema (usuário e senha) ──────────────────────
// Mesmo caminho do sistema no navegador. `limit(5)` não é enfeite: a regra de
// segurança só aceita listar credenciais com limite pequeno.
async function matchCredential(username, password) {
  const snap = await getDocs(
    query(
      collection(db, 'custom_credentials'),
      where('username', '==', String(username).trim().toLowerCase()),
      limit(5)
    )
  );
  if (snap.empty) throw new Error('Usuário não encontrado.');

  let matched = null;
  snap.forEach((d) => {
    const data = d.data();
    if (data.password === password) matched = { id: d.id, ...data };
  });
  if (!matched) throw new Error('Senha incorreta.');
  return matched;
}

async function writeProfile(uid, email, cred) {
  try {
    await setDoc(doc(db, 'users', uid), {
      role: cred.role || 'user',
      displayName: cred.displayName || cred.username || 'Usuário',
      email,
      companyId: cred.companyId || '',
      companyName: cred.companyName || '',
      // A regra do Firestore confere que papel e loja gravados aqui são mesmo os
      // desta credencial. Sem este id, ninguém consegue gravar o próprio perfil.
      credentialId: cred.id || '',
      updatedAt: new Date()
    });
  } catch (err) {
    console.error(err);
    throw new Error('Não consegui registrar seu perfil de acesso no servidor. Verifique a conexão e tente de novo.');
  }
}

async function finishLogin(user) {
  const profile = await readProfile(user);
  if (!profile) throw new Error('Não consegui confirmar seu perfil no servidor.');
  if (!canClose(profile)) {
    await signOut(auth);
    throw new Error('Este programa é para o dono da loja ou o administrador. Vendedor não faz fechamento de caixa.');
  }
  session = profile;
  await enterMain();
  window.fechamento.ready(true);
}

// ── Login sem Google (usuário e senha) ───────────────────────────
async function handleLogin() {
  const username = $('username').value;
  const password = $('password').value;
  const btn = $('btn-login');
  if (!username || !password) {
    showMessage($('login-msg'), 'error', 'Preencha usuário e senha.');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Entrando…';
  showMessage($('login-msg'), '', '');

  try {
    const result = await signInAnonymously(auth);
    const cred = await matchCredential(username, password);
    if (cred.associatedEmail && cred.associatedEmail.trim() !== '') {
      await signOut(auth);
      throw new Error(
        `Esta conta está ligada ao Google (${escapeHtml(cred.associatedEmail)}). Use o botão <b>Entrar com Google</b>.`
      );
    }
    await writeProfile(result.user.uid, 'anonimo@sistema.local', cred);
    $('password').value = '';
    await finishLogin(result.user);
  } catch (err) {
    console.error(err);
    showMessage($('login-msg'), 'error', friendlyError(err));
  } finally {
    btn.disabled = false;
    btn.textContent = 'Entrar';
  }
}

// ── Login com Google (navegador + segunda etapa) ─────────────────
async function handleGoogle() {
  const btn = $('btn-google');
  btn.disabled = true;
  btn.textContent = 'Continue no navegador que abriu…';
  showMessage($('login-msg'), '', '');

  try {
    const answer = await window.fechamento.googleStart();
    if (!answer || !answer.ok) throw new Error((answer && answer.error) || 'Login no navegador não concluído.');

    const result = await signInWithCredential(auth, GoogleAuthProvider.credential(answer.idToken));
    const email = (result.user.email || '').toLowerCase().trim();

    // Conta mestra: entra sem a segunda etapa, como no sistema. O e-mail vem
    // assinado pelo Google e é a mesma prova que as regras do Firestore usam.
    if (ADMIN_EMAILS.includes(email)) {
      await setDoc(doc(db, 'users', result.user.uid), {
        role: 'admin',
        displayName: result.user.displayName || 'Administrador',
        email,
        companyId: '',
        companyName: '',
        updatedAt: new Date()
      }).catch(() => {});
      await finishLogin(result.user);
      return;
    }

    $('google-email').textContent = result.user.email || '';
    showMessage($('step2-msg'), '', '');
    showView('step2');
    $('username2').focus();
  } catch (err) {
    console.error(err);
    showMessage($('login-msg'), 'error', friendlyError(err));
  } finally {
    btn.disabled = false;
    btn.textContent = 'Entrar com Google';
  }
}

async function handleStep2() {
  const user = auth.currentUser;
  const btn = $('btn-step2');
  const username = $('username2').value;
  const password = $('password2').value;

  if (!user || user.isAnonymous) {
    showView('login');
    return;
  }
  if (!username || !password) {
    showMessage($('step2-msg'), 'error', 'Preencha usuário e senha.');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Conferindo…';
  showMessage($('step2-msg'), '', '');

  try {
    const cred = await matchCredential(username, password);
    const googleEmail = (user.email || '').toLowerCase().trim();
    const bound = (cred.associatedEmail || '').toLowerCase().trim();
    if (bound && bound !== googleEmail) {
      throw new Error(
        `Esta credencial pertence à conta Google ${escapeHtml(cred.associatedEmail)}, e você entrou como ${escapeHtml(user.email)}.`
      );
    }
    await writeProfile(user.uid, user.email || '', cred);
    $('password2').value = '';
    await finishLogin(user);
  } catch (err) {
    console.error(err);
    showMessage($('step2-msg'), 'error', friendlyError(err));
  } finally {
    btn.disabled = false;
    btn.textContent = 'Confirmar';
  }
}

// ── Leitura do dia ───────────────────────────────────────────────
//
// ESCOPO: o administrador recebe TODAS as lojas numa planilha só (com a coluna
// Empresa e o resumo por loja). O dono da loja recebe a dele.
function isGlobal() {
  return session.role === 'admin' || !session.companyId;
}

function belongs(data) {
  if (isGlobal()) return true;
  if (data.companyId) return data.companyId === session.companyId;
  // Estoque antigo sem companyId, só com o nome da loja.
  return String(data.companyName || '').toLowerCase() === String(session.companyName || '').toLowerCase();
}

// ── Contatos cadastrados (fornecedores e clientes) ──────────────
//
// Baixados TODO fechamento, no escopo de quem está logado: o administrador
// recebe os de todas as lojas; o dono, só os da loja dele (a consulta já
// nasce com o filtro que a regra exige, e belongs() confere de novo).
//
// Falha de leitura NÃO derruba o fechamento — a planilha e o JSON saem com
// o aviso na cara (faltou/partiesError) em vez de uma lista vazia fingindo
// que não há nenhum cadastro. A causa típica é a regra do Firestore ainda
// não publicada com os blocos suppliers/customers.
async function loadParties() {
  const out = { suppliers: [], customers: [], faltou: [], error: '' };
  const load = async (collectionName, kind, list) => {
    try {
      const ref = collection(db, collectionName);
      const q = isGlobal() ? ref : query(ref, where('companyId', '==', session.companyId));
      const snap = await getDocs(q);
      snap.forEach((d) => {
        const data = d.data();
        if (belongs(data)) list.push({ id: d.id, kind, ...data });
      });
    } catch (err) {
      console.warn(`[contatos] ${collectionName} não lido:`, err && err.code);
      out.faltou.push(collectionName);
      out.error = friendlyError(err);
    }
  };
  await load('suppliers', 'FORNECEDOR', out.suppliers);
  await load('customers', 'CLIENTE', out.customers);
  return out;
}

function serializeParty(p) {
  return {
    id: p.id,
    kind: p.kind || (p.companyId ? 'CLIENTE' : ''),
    name: p.name || '',
    document: p.document || '',
    contactName: p.contactName || '',
    phone: p.phone || '',
    email: p.email || '',
    address: p.address || '',
    city: p.city || '',
    state: p.state || '',
    notes: p.notes || '',
    companyId: p.companyId || '',
    companyName: p.companyName || '',
    active: p.active !== false,
    createdAt: toMillis(p.createdAt),
    updatedAt: toMillis(p.updatedAt)
  };
}

async function loadDay(dayKey) {
  const [y, m, d] = dayKey.split('-').map(Number);
  const start = new Date(y, m - 1, d, 0, 0, 0, 0);
  const end = new Date(y, m - 1, d + 1, 0, 0, 0, 0);
  const startTs = Timestamp.fromDate(start);
  const endTs = Timestamp.fromDate(end);
  const inDay = (ms) => ms >= start.getTime() && ms < end.getTime();

  // ESTOQUE — a coleção inteira, filtrada pelo escopo aqui.
  const stockSnap = await getDocs(collection(db, 'stock'));
  const stockDocs = [];
  stockSnap.forEach((s) => {
    const data = s.data();
    if (belongs(data)) stockDocs.push({ id: s.id, ...data });
  });

  // MOVIMENTAÇÕES DO DIA — recorte por data no servidor. Para uma loja, o filtro
  // por empresa + data usa o índice composto (companyId + timestamp); se ele
  // faltar, busca a loja toda e corta o dia aqui, em vez de devolver vazio.
  const movementDocs = [];
  const movRef = collection(db, 'movements');
  try {
    const q = isGlobal()
      ? query(movRef, where('timestamp', '>=', startTs), where('timestamp', '<', endTs), orderBy('timestamp', 'desc'))
      : query(
          movRef,
          where('companyId', '==', session.companyId),
          where('timestamp', '>=', startTs),
          where('timestamp', '<', endTs),
          orderBy('timestamp', 'desc')
        );
    const snap = await getDocs(q);
    snap.forEach((s) => movementDocs.push({ id: s.id, ...s.data() }));
  } catch (err) {
    if (err && err.code === 'failed-precondition' && !isGlobal()) {
      const snap = await getDocs(query(movRef, where('companyId', '==', session.companyId)));
      snap.forEach((s) => {
        const data = s.data();
        if (inDay(toMillis(data.timestamp))) movementDocs.push({ id: s.id, ...data });
      });
    } else {
      throw err;
    }
  }

  // MOVIMENTAÇÕES DO MÊS até o dia do fechamento — para as abas mensais da
  // planilha (vendas do mês, resumo e clientes que compraram). Só o que falta:
  // do dia 1º até o começo do dia já lido acima, para não pagar duas vezes
  // pelas leituras do mesmo dia. Falha aqui NÃO derruba o fechamento: a
  // planilha sai com as abas do mês avisando o motivo (monthError).
  const monthStart = new Date(y, m - 1, 1, 0, 0, 0, 0);
  const monthDocs = [];
  let monthError = '';
  if (monthStart.getTime() < start.getTime()) {
    const monthStartTs = Timestamp.fromDate(monthStart);
    const inMonthBeforeDay = (ms) => ms >= monthStart.getTime() && ms < start.getTime();
    try {
      const q = isGlobal()
        ? query(movRef, where('timestamp', '>=', monthStartTs), where('timestamp', '<', startTs), orderBy('timestamp', 'desc'))
        : query(
            movRef,
            where('companyId', '==', session.companyId),
            where('timestamp', '>=', monthStartTs),
            where('timestamp', '<', startTs),
            orderBy('timestamp', 'desc')
          );
      const snap = await getDocs(q);
      snap.forEach((s) => monthDocs.push({ id: s.id, ...s.data() }));
    } catch (err) {
      if (err && err.code === 'failed-precondition' && !isGlobal()) {
        try {
          const snap = await getDocs(query(movRef, where('companyId', '==', session.companyId)));
          snap.forEach((s) => {
            const data = s.data();
            if (inMonthBeforeDay(toMillis(data.timestamp))) monthDocs.push({ id: s.id, ...data });
          });
        } catch (err2) {
          monthError = friendlyError(err2);
        }
      } else {
        monthError = friendlyError(err);
      }
    }
  }

  // TRANSFERÊNCIAS que andaram no dia. Para o administrador, recorte por data
  // no servidor (antes lia a coleção inteira). Para a loja, as três consultas
  // que as regras liberam: o que sai, o que chega e o que os vendedores dela
  // pediram em outra filial.
  const transferMap = new Map();
  const trRef = collection(db, 'transfers');
  const trQueries = isGlobal()
    ? [query(trRef, where('updatedAt', '>=', startTs))]
    : [
        query(trRef, where('sourceCompanyId', '==', session.companyId)),
        query(trRef, where('destinationCompanyId', '==', session.companyId)),
        query(trRef, where('requestedByCompanyId', '==', session.companyId))
      ];
  for (const q of trQueries) {
    try {
      const snap = await getDocs(q);
      snap.forEach((s) => transferMap.set(s.id, { id: s.id, ...s.data() }));
    } catch (err) {
      console.warn('Consulta de transferências recusada:', err && err.code);
    }
  }
  const transferDocs = Array.from(transferMap.values()).filter(
    (t) => inDay(toMillis(t.updatedAt)) || inDay(toMillis(t.requestedAt))
  );

  // BAIXAS PENDENTES — pneus presos esperando aprovação, agora.
  const pendingDocs = [];
  const exRef = collection(db, 'stock_exits');
  try {
    const q = isGlobal()
      ? query(exRef, where('status', '==', 'PENDENTE'))
      : query(exRef, where('companyId', '==', session.companyId), where('status', '==', 'PENDENTE'));
    const snap = await getDocs(q);
    snap.forEach((s) => pendingDocs.push({ id: s.id, ...s.data() }));
  } catch (err) {
    if (err && err.code === 'failed-precondition' && !isGlobal()) {
      const snap = await getDocs(query(exRef, where('companyId', '==', session.companyId)));
      snap.forEach((s) => {
        const data = s.data();
        if (data.status === 'PENDENTE') pendingDocs.push({ id: s.id, ...data });
      });
    } else {
      console.warn('Consulta de baixas pendentes recusada:', err && err.code);
    }
  }

  // CONTATOS — fornecedores e clientes cadastrados, retrato de agora (como
  // o estoque): no dia recuperado eles são os do momento da recuperação.
  const parties = await loadParties();

  return { stockDocs, movementDocs, transferDocs, pendingDocs, parties, monthDocs, monthError };
}

// Converte o que veio do banco em dados simples para o processo principal:
// sem Timestamp do Firestore, só número (ms) e texto.
function serialize(dayKey, catchUp, raw) {
  const now = new Date();
  const items = (list) =>
    (list || []).map((i) => ({
      sku: i.sku || '',
      size: i.size || '',
      brand: i.brand || '',
      model: i.model || '',
      quantity: Number(i.quantity) || 0
    }));

  // Um movimento do banco → o formato simples que o processo principal lê.
  // Usado no dia E no mês (as abas mensais), para os dois nunca divergirem.
  const serializeMovement = (m) => ({
    id: m.id,
    when: toMillis(m.timestamp),
    companyId: m.companyId || '',
    companyName: m.companyName || '',
    type: m.type || '',
    operationId: m.operationId || '',
    operationReason: m.operationReason || '',
    reason: m.reason || '',
    sku: m.sku || '',
    size: m.size || '',
    brand: m.brand || '',
    model: m.model || '',
    quantity: Number(m.quantity) || 0,
    balanceAfter: typeof m.balanceAfter === 'number' ? m.balanceAfter : undefined,
    partyName: m.partyName || m.clientName || '',
    partyDoc: m.partyDoc || m.clientDoc || '',
    docNumber: m.docNumber || '',
    vehiclePlate: m.vehiclePlate || m.clientVehicle || '',
    unitPrice: Number(m.unitPrice ?? m.priceUnit) || 0,
    totalAmount: Number(m.totalAmount) || 0,
    // Avaria/garantia do lançamento (utils/occurrences.ts na web): vai
    // para a planilha e para o JSON do dia, não só para a tela.
    damageType: m.damageType || '',
    damageDisposition: m.damageDisposition || '',
    damageResponsible: m.damageResponsible || '',
    warrantyProtocol: m.warrantyProtocol || '',
    warrantySupplier: m.warrantySupplier || '',
    warrantyStatus: m.warrantyStatus || '',
    warrantyOutcome: m.warrantyOutcome || '',
    userEmail: m.userEmail || '',
    requestedByName: m.requestedByName || '',
    approvedByName: m.approvedByName || '',
    stockItemId: m.stockItemId || '',
    reversalOf: m.reversalOf || ''
  });

  // O mês é o já lido antes do dia + o dia (sem repetir documento).
  // Se a leitura do mês falhou, vai VAZIO: é melhor a aba do mês dizer
  // "não foi possível baixar" do que mostrar só as vendas de hoje como se
  // fossem o mês inteiro. O aviso do motivo vai em monthError.
  const monthError = raw.monthError || '';
  const monthById = new Map();
  if (!monthError) {
    for (const m of [...(raw.monthDocs || []), ...raw.movementDocs]) monthById.set(m.id, m);
  }

  return {
    day: dayKey,
    dayLabel: dayLabel(dayKey),
    generatedAt: now.toISOString(),
    generatedLabel: now.toLocaleString('pt-BR'),
    generatedBy: session.displayName,
    scopeLabel: isGlobal() ? 'Todas as empresas' : session.companyName || 'Loja',
    catchUp,

    stock: raw.stockDocs.map((s) => ({
      id: s.id,
      companyId: s.companyId || '',
      companyName: s.companyName || '',
      sku: s.sku || '',
      size: s.size || '',
      brand: s.brand || '',
      model: s.model || '',
      quantity: Number(s.quantity) || 0,
      reserved: Math.max(0, Number(s.reservedQuantity) || 0),
      priceCash: Number(s.priceCash || s.price) || 0,
      priceInstallment: Number(s.priceInstallment || s.priceCash || s.price) || 0
    })),

    // Formato que a tela "Restaurar Backup" do sistema lê.
    rawStock: raw.stockDocs.map((s) => ({
      sku: s.sku || '',
      brand: s.brand || '',
      model: s.model || '',
      size: s.size || '',
      quantity: Number(s.quantity) || 0,
      price: Number(s.price) || 0,
      priceCash: Number(s.priceCash) || 0,
      priceInstallment: Number(s.priceInstallment) || 0,
      costPrice: Number(s.costPrice) || 0,
      notes: s.notes || '',
      description: s.description || '',
      imageUrl: s.imageUrl || '',
      companyId: s.companyId || '',
      companyName: s.companyName || ''
    })),

    movements: raw.movementDocs.map(serializeMovement),
    // O mês inteiro até o dia do fechamento (inclui o dia). Vazio quando a
    // leitura do mês falhou — e aí monthError diz o motivo na planilha.
    monthMovements: Array.from(monthById.values()).map(serializeMovement),
    monthError,

    transfers: raw.transferDocs.map((t) => ({
      id: t.id,
      status: t.status || '',
      sourceCompanyName: t.sourceCompanyName || '',
      destinationCompanyName: t.destinationCompanyName || '',
      customerName: t.customerName || '',
      items: items(t.items),
      requestedByName: t.requestedByName || '',
      requestedAt: toMillis(t.requestedAt),
      updatedAt: toMillis(t.updatedAt)
    })),

    pendingExits: raw.pendingDocs.map((p) => ({
      requestedAt: toMillis(p.requestedAt),
      companyName: p.companyName || '',
      requestedByName: p.requestedByName || '',
      reason: p.reason || '',
      partyName: p.partyName || '',
      items: items(p.items),
      totalUnits: Number(p.totalUnits) || 0,
      totalAmount: Number(p.totalAmount) || 0
    })),

    suppliers: (raw.parties ? raw.parties.suppliers : []).map(serializeParty),
    customers: (raw.parties ? raw.parties.customers : []).map(serializeParty),
    faltou: raw.parties ? raw.parties.faltou : [],
    partiesError: raw.parties ? raw.parties.error : ''
  };
}

// ── Backup completo (a cada 7 dias, automático) ─────────────────
//
// Espelho do backup completo da WEB (frontend/src/utils/fullBackup.ts,
// backupVersion 2.2): o arquivo que sair daqui, a tela Restaurar do
// administrador lê sem conversão. O escopo é o de quem está logado —
// administrador: tudo; dono da loja: só a loja dele (estoque, movimentos,
// transferências, baixas, sugestões e contatos dela; credenciais só dos
// vendedores dela, que é o que a regra do Firestore libera; usuários e
// pedidos de assinatura ficam de fora e isso fica ESCRITO em
// `conteudo.detalhes`, não escondido).
//
// Seções obrigatórias (stock, companies, custom_credentials): se a leitura
// falhar, o backup inteiro falha — um arquivo sem estoque não restaura
// nada e fingir que salvou seria pior. As demais entram em
// `conteudo.faltou`, como na web, para a pessoa ver o que não veio.
const FULL_BACKUP_MOVEMENTS_DAYS = 35;

function localDayKey(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Timestamp/Date viram número/ISO: o JSON precisa de valor simples, e o
// Restaurar da web aceita os dois (ele espalha o documento como veio).
function plainValue(v) {
  if (v === null || v === undefined) return null;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(plainValue);
  if (typeof v === 'object') {
    const out = {};
    Object.keys(v).forEach((k) => { out[k] = plainValue(v[k]); });
    return out;
  }
  return v;
}

function plainDocs(snap, filter) {
  const rows = [];
  snap.forEach((d) => {
    const data = plainValue(d.data());
    if (!filter || filter(data)) rows.push({ id: d.id, ...data });
  });
  return rows;
}

async function loadFullBackup() {
  const faltou = [];
  const detalhes = [];

  // Seção opcional que falha volta null (a chave nem entra no arquivo);
  // obrigatória que falha derruba o backup inteiro com o motivo.
  const section = async (name, loader, required = false) => {
    try {
      return await loader();
    } catch (err) {
      console.warn(`[backup completo] ${name} não lido:`, err && err.code);
      if (required) {
        throw new Error(`Não consegui ler ${name} para o backup completo: ${friendlyError(err)}`);
      }
      faltou.push(name);
      return null;
    }
  };

  const set = (data, name, rows) => { if (rows !== null) data[name] = rows; };

  const data = {
    backupVersion: '2.3',
    exportedAt: new Date().toISOString(),
    day: localDayKey(),
    scopeLabel: isGlobal() ? 'Todas as empresas' : session.companyName || 'Loja'
  };

  // Estoque completo, com o custo guardado (stock_costs) devolvido para
  // dentro do produto — mesmo acerto que o backup da web faz.
  const stock = await section('stock', async () =>
    plainDocs(await getDocs(collection(db, 'stock')), belongs), true);
  const costs = await section('stock_costs', async () =>
    plainDocs(await getDocs(collection(db, 'stock_costs')), belongs));
  if (costs) {
    const savedById = new Map(costs.map((c) => [c.id, Number(c.costPrice) || 0]));
    data.stock = stock.map((row) => {
      const saved = savedById.get(row.id) || 0;
      return Number(row.costPrice) > 0 || saved <= 0 ? row : { ...row, costPrice: saved };
    });
    data.stock_costs = costs;
  } else {
    data.stock = stock;
  }

  const companies = await section('companies', async () =>
    plainDocs(await getDocs(collection(db, 'companies'))), true);
  data.companies = isGlobal() ? companies : companies.filter((c) => c.id === session.companyId);

  data.custom_credentials = await section('custom_credentials', async () => {
    if (isGlobal()) return plainDocs(await getDocs(collection(db, 'custom_credentials')));
    return plainDocs(await getDocs(query(
      collection(db, 'custom_credentials'),
      where('role', '==', 'vendedor'),
      where('companyId', '==', session.companyId)
    )));
  }, true);

  const sinceMs = Date.now() - FULL_BACKUP_MOVEMENTS_DAYS * 86400000;
  const since = Timestamp.fromMillis(sinceMs);
  set(data, 'movements', await section('movements', async () => {
    try {
      const ref = collection(db, 'movements');
      const q = isGlobal()
        ? query(ref, where('timestamp', '>=', since))
        : query(ref, where('companyId', '==', session.companyId), where('timestamp', '>=', since));
      return plainDocs(await getDocs(q));
    } catch (err) {
      if (!isGlobal() && err && err.code === 'failed-precondition') {
        const rows = plainDocs(await getDocs(query(collection(db, 'movements'), where('companyId', '==', session.companyId))));
        return rows.filter((m) => toMillis(m.timestamp) >= sinceMs);
      }
      throw err;
    }
  }));

  if (isGlobal()) {
    set(data, 'users', await section('users', async () => plainDocs(await getDocs(collection(db, 'users')))));
    set(data, 'signature_requests', await section('signature_requests', async () =>
      plainDocs(await getDocs(collection(db, 'signature_requests')))));
  } else {
    detalhes.push('arquivos de usuário e pedidos de assinatura do motorista só entram no backup do administrador');
  }

  set(data, 'transfers', await section('transfers', async () => {
    const ref = collection(db, 'transfers');
    if (isGlobal()) return plainDocs(await getDocs(ref));
    const byId = new Map();
    for (const field of ['sourceCompanyId', 'destinationCompanyId', 'requestedByCompanyId']) {
      const snap = await getDocs(query(ref, where(field, '==', session.companyId)));
      snap.forEach((d) => byId.set(d.id, d));
    }
    const snapLike = { forEach: (cb) => byId.forEach((d) => cb(d)) };
    return plainDocs(snapLike);
  }));

  set(data, 'stock_exits', await section('stock_exits', async () => {
    const ref = collection(db, 'stock_exits');
    return plainDocs(await getDocs(isGlobal() ? ref : query(ref, where('companyId', '==', session.companyId))));
  }));

  set(data, 'suggestions', await section('suggestions', async () => {
    const ref = collection(db, 'suggestions');
    if (isGlobal()) return plainDocs(await getDocs(ref));
    const byId = new Map();
    for (const companyId of [session.companyId, 'ALL']) {
      const snap = await getDocs(query(ref, where('companyId', '==', companyId)));
      snap.forEach((d) => byId.set(d.id, d));
    }
    return plainDocs({ forEach: (cb) => byId.forEach((d) => cb(d)) });
  }));

  // Contatos: as duas coleções novas entram inteiras no escopo — sem elas o
  // backup completo perderia exatamente o cadastro que existe para não se
  // perder. Falha aqui vai para `faltou` com o nome da coleção.
  const parties = await loadParties();
  data.suppliers = parties.suppliers.map(serializeParty);
  data.customers = parties.customers.map(serializeParty);
  parties.faltou.forEach((name) => { if (!faltou.includes(name)) faltou.push(name); });
  if (parties.faltou.length) {
    detalhes.push(`contatos não lidos (${parties.faltou.join(', ')}): ${parties.error}`);
  }

  // Processos de garantia abertos (o status que anda entre o lançamento e
  // o retorno) — sem eles o backup perderia o acompanhamento dos casos.
  set(data, 'warranty_cases', await section('warranty_cases', async () => {
    const ref = collection(db, 'warranty_cases');
    return plainDocs(await getDocs(isGlobal() ? ref : query(ref, where('companyId', '==', session.companyId))));
  }));
  data.conteudo = {
    movimentos: `últimos ${FULL_BACKUP_MOVEMENTS_DAYS} dias`,
    fotos: false,
    faltou,
    escopo: isGlobal() ? 'todas as empresas' : `loja ${session.companyName || session.companyId}`,
    exportadoPor: session.displayName,
    geradoPor: 'Fechamento Central Estoque (backup automático do executável)',
    detalhes
  };
  return data;
}

// O processo principal pede os dados — às 18h, na recuperação ou no botão.
// Com purpose:'full-backup', pede o backup completo da semana em vez do dia.
window.fechamento.onCollect(async (req) => {
  if (!session || !auth.currentUser) return { ok: false, reason: 'login' };
  try {
    if (req.purpose === 'full-backup') {
      return { ok: true, data: await loadFullBackup() };
    }
    const raw = await loadDay(req.day);
    // Dia recuperado sem movimento nenhum (domingo, feriado): não vale arquivo.
    if (req.catchUp && raw.movementDocs.length === 0 && raw.transferDocs.length === 0) {
      return { ok: true, skipped: true };
    }
    return { ok: true, data: serialize(req.day, !!req.catchUp, raw) };
  } catch (err) {
    console.error(err);
    return { ok: false, error: friendlyError(err) };
  }
});

// ── Tela principal ───────────────────────────────────────────────
async function refreshState() {
  const state = await window.fechamento.getState();
  $('folder').textContent = state.folder;
  $('autostart').checked = !!state.autostart;
  $('version').textContent = `Versão ${state.version}`;
  renderLastClosed(state.lastClosedDay);
  renderLastFullBackup(state.lastFullBackupAt);
  renderAutoCard(!!state.autostart, state.closeHour);
}

function renderLastClosed(day) {
  $('last-closed').textContent = day ? dayLabel(day) : 'ainda nenhum';
}

function renderLastFullBackup(at) {
  const el = $('last-full-backup');
  if (!el) return;
  el.textContent = at ? new Date(at).toLocaleDateString('pt-BR') : 'ainda nenhum — sai no próximo fechamento';
}

// ── IA local do assistente ──────────────────────────────────────
// O processo principal instala (Ollama + modelo); aqui só mostramos o
// estado e o progresso, e damos os botões de instalar, cancelar e desligar
// a instalação automática.
function renderAiStatus(status) {
  if (!status) return;
  const lines = [];
  if (status.running) {
    lines.push(`IA local ligada${status.models && status.models.length ? ` · modelo(s): ${status.models.slice(0, 4).join(', ')}` : ' · nenhum modelo baixado ainda'}`);
  } else {
    lines.push('IA local ainda não instalada neste computador.');
  }
  lines.push(`Modelo do assistente: ${status.model || ''}`);
  if (status.lastError) lines.push(`Último erro: ${status.lastError}`);
  $('ai-status').innerHTML = lines.map(escapeHtml).join('<br>');
  $('ai-auto').checked = !!status.setupWanted;
  $('btn-ai-setup').disabled = !!status.busy;
  $('btn-ai-cancel').style.display = status.busy ? '' : 'none';
  if (status.progress && status.progress.text) renderAiProgress(status.progress);
}

function renderAiProgress(progress) {
  if (!progress) return;
  const percent = typeof progress.percent === 'number' && progress.percent > 0 ? ` (${progress.percent}%)` : '';
  $('ai-progress').textContent = `${progress.text || ''}${percent}`;
  if (progress.step === 'done' || progress.step === 'error') refreshAi();
}

async function refreshAi() {
  try {
    renderAiStatus(await window.fechamento.aiGetStatus());
  } catch (err) {
    console.warn('Não consegui ler o estado da IA local:', err);
  }
}

function renderAutoCard(autostart, hour) {
  $('auto-pill').textContent = autostart ? 'Automático ligado' : 'Atenção';
  $('auto-pill').classList.toggle('off', !autostart);
  $('auto-title').textContent = autostart
    ? `Todo dia às ${hour}h a planilha é salva sozinha`
    : `Às ${hour}h só salva se o programa estiver aberto`;
  $('auto-text').textContent = autostart
    ? 'Mesmo com esta janela fechada — o programa fica na bandeja, perto do relógio. Se o computador estiver desligado às 18h, o dia é recuperado na próxima vez que ligar. Todo fechamento baixa o estoque em geral, as vendas do dia e do mês, os clientes que compraram e os fornecedores/clientes cadastrados, numa pasta com a data do dia; e a cada 7 dias o programa salva ainda o backup completo do sistema (stock, movimentos recentes, acessos e contatos) na pasta backup-completo.'
    : 'Marque "Abrir junto com o Windows" abaixo. Sem isso, se o computador reiniciar, o programa não estará rodando na hora do fechamento.';
}

async function enterMain() {
  $('who-scope').textContent = isGlobal()
    ? 'Todas as empresas'
    : session.companyName || 'Loja';
  $('who-user').textContent =
    `${session.displayName}${session.role === 'admin' ? ' · Administrador' : ' · Dono da loja'}`;
  showMessage($('main-msg'), '', '');
  showView('main');
  await refreshState();
  await refreshAi();
}

async function handleSaveNow() {
  const btn = $('btn-save');
  btn.disabled = true;
  btn.textContent = 'Lendo o banco e montando a planilha…';
  showMessage($('main-msg'), '', '');

  try {
    const r = await window.fechamento.runNow();
    if (!r || !r.ok) throw new Error((r && r.error) || 'Não consegui salvar.');
    const s = r.stats;
    showMessage(
      $('main-msg'),
      s.divergences || s.lockedFallback ? 'warn' : 'ok',
      (s.lockedFallback
        ? `A planilha de hoje estava aberta no Excel, então salvei uma cópia separada: ` +
          `<b>${escapeHtml(s.fileName)}</b>. Feche o Excel para o próximo salvamento substituir o arquivo do dia.<br>`
        : '') +
      `Fechamento salvo: ${s.sales} venda(s), ${brl(s.salesValue)}` +
        (s.monthSales ? ` · mês: ${s.monthSales} venda(s), ${brl(s.monthSalesValue)}` : '') +
        (s.monthError
          ? `<br><b>Atenção:</b> as vendas do mês não foram baixadas — ${escapeHtml(s.monthError)} A planilha do dia foi salva mesmo assim.`
          : '') +
        (s.partiesError
          ? `<br><b>Atenção:</b> fornecedores/clientes não foram baixados hoje — ${escapeHtml(s.partiesError)} Publique as regras do banco e salve de novo.`
          : ` · ${s.suppliers || 0} fornecedor(es) e ${s.customers || 0} cliente(s) baixados`) +
        (s.pending ? ` · ${s.pending} baixa(s) esperando aprovação` : '') +
        (s.divergences
          ? `<br><b>Atenção:</b> ${s.divergences} pneu(s) com saldo diferente do histórico — veja a aba Conferência.`
          : '')
    );
    renderLastClosed(r.day);
  } catch (err) {
    showMessage($('main-msg'), 'error', friendlyError(err));
  } finally {
    btn.disabled = false;
    btn.textContent = 'Salvar o fechamento de hoje agora';
  }
}

async function handleFullBackupNow() {
  const btn = $('btn-full-backup');
  btn.disabled = true;
  btn.textContent = 'Lendo o banco e montando o backup completo…';
  showMessage($('main-msg'), '', '');

  try {
    const r = await window.fechamento.runFullBackup();
    if (!r || !r.ok) throw new Error((r && r.error) || 'Não consegui salvar o backup completo.');
    const c = r.counts || {};
    const faltou = r.faltou || [];
    showMessage(
      $('main-msg'),
      faltou.length ? 'warn' : 'ok',
      `<b>Backup completo salvo</b> em <b>${escapeHtml(r.fileName || '')}</b>: ` +
        `${c.stock || 0} produto(s) · ${c.movements || 0} movimento(s) (35 dias) · ` +
        `${c.suppliers || 0} fornecedor(es) · ${c.customers || 0} cliente(s) · ` +
        `${c.companies || 0} empresa(s).` +
        (faltou.length
          ? `<br><b>Não veio:</b> ${escapeHtml(faltou.join(', '))} — o arquivo diz o mesmo em conteudo.faltou. Publique as regras do banco se foi fornecedores/clientes.`
          : '') +
        `<br>Guarde este arquivo em lugar seguro: ele tem as senhas dos operadores, como o backup completo do sistema.`
    );
    renderLastFullBackup(new Date().toISOString());
  } catch (err) {
    showMessage($('main-msg'), 'error', friendlyError(err));
  } finally {
    btn.disabled = false;
    btn.textContent = 'Baixar o backup completo agora';
  }
}

// ── Ligações ─────────────────────────────────────────────────────
$('btn-login').addEventListener('click', handleLogin);
$('password').addEventListener('keydown', (e) => { if (e.key === 'Enter') handleLogin(); });
$('btn-google').addEventListener('click', handleGoogle);
$('btn-step2').addEventListener('click', handleStep2);
$('password2').addEventListener('keydown', (e) => { if (e.key === 'Enter') handleStep2(); });
$('btn-other-google').addEventListener('click', async () => {
  await signOut(auth).catch(() => {});
  showView('login');
  handleGoogle();
});
$('btn-save').addEventListener('click', handleSaveNow);
$('btn-full-backup').addEventListener('click', handleFullBackupNow);

$('btn-ai-setup').addEventListener('click', async () => {
  const btn = $('btn-ai-setup');
  btn.disabled = true;
  $('ai-progress').textContent = 'Começando…';
  try {
    const r = await window.fechamento.aiSetup();
    if (!r || !r.ok) throw new Error((r && r.error) || 'A IA local não foi instalada.');
    $('ai-progress').textContent = `IA local pronta (${r.model}).`;
  } catch (err) {
    $('ai-progress').textContent = friendlyError(err);
  } finally {
    btn.disabled = false;
    refreshAi();
  }
});
$('btn-ai-cancel').addEventListener('click', async () => {
  await window.fechamento.aiCancel();
  $('ai-progress').textContent = 'Cancelando…';
});
$('ai-auto').addEventListener('change', async (e) => {
  const enabled = await window.fechamento.aiSetAuto(e.target.checked);
  e.target.checked = !!enabled;
});
window.fechamento.onAiProgress(renderAiProgress);

$('btn-folder').addEventListener('click', async () => {
  const chosen = await window.fechamento.chooseFolder();
  if (chosen) $('folder').textContent = chosen;
});
$('btn-open').addEventListener('click', () => window.fechamento.openFolder());

$('autostart').addEventListener('change', async (e) => {
  const enabled = await window.fechamento.setAutoStart(e.target.checked);
  e.target.checked = enabled;
  const state = await window.fechamento.getState();
  renderAutoCard(enabled, state.closeHour);
});

$('btn-logout').addEventListener('click', async () => {
  await signOut(auth).catch(() => {});
  session = null;
  showMessage($('login-msg'), '', '');
  showView('login');
  window.fechamento.ready(false);
});

$('btn-quit').addEventListener('click', () => window.fechamento.quit());

window.fechamento.onState((state) => {
  renderLastClosed(state.lastClosedDay);
  if (state.lastFullBackupAt) renderLastFullBackup(state.lastFullBackupAt);
});

// ── Abertura ─────────────────────────────────────────────────────
// Espera o Firebase devolver a sessão guardada. Se existir e o perfil no
// servidor confirmar, o programa já está pronto para o fechamento das 18h sem
// ninguém digitar nada.
(async function boot() {
  const user = await new Promise((resolve) => {
    const unsub = onAuthStateChanged(auth, (u) => {
      unsub();
      resolve(u);
    });
  });

  if (user) {
    // Tenta até conseguir falar com o servidor. No boot do Windows a rede
    // costuma chegar alguns segundos depois do programa.
    for (let attempt = 1; ; attempt++) {
      try {
        const profile = await readProfile(user);
        if (profile && canClose(profile)) {
          session = profile;
          await enterMain();
          window.fechamento.ready(true);
          return;
        }
        break; // perfil de fato inexistente ou sem permissão de fechamento
      } catch (err) {
        const offline = err && (err.code === 'unavailable' || err.code === 'deadline-exceeded' || !navigator.onLine);
        if (!offline) {
          console.warn('Sessão salva não confirmada:', err);
          break;
        }
        const wait = Math.min(30, attempt * 5);
        $('view-boot').querySelector('.sub').textContent =
          `Sem conexão com a internet — tentando de novo em ${wait} segundos. O login continua salvo.`;
        await new Promise((r) => setTimeout(r, wait * 1000));
      }
    }
    await signOut(auth).catch(() => {});
  }

  showView('login');
  window.fechamento.ready(false);
})();
