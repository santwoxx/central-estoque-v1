const fs = require('fs');
const path = require('path');

// ─────────────────────────────────────────────────────────────────
// Gravação do fechamento do dia.
//
// Separado do main.js porque aqui não há nada do Electron, só Node puro — e
// esta é a parte que mexe no disco do usuário e monta a planilha, então ela
// pode (e deve) ser testada com `node` antes de virar instalador.
//
// O QUE SAI, por dia:
//   <pasta>/<AAAA-MM>/Fechamento <escopo> <AAAA-MM-DD>.xlsx  — para ler
//   <pasta>/<AAAA-MM>/backup/fechamento-<escopo>-<AAAA-MM-DD>.json — para restaurar
//
// E, a cada 7 dias (configurado no main.js), o BACKUP COMPLETO do sistema:
//   <pasta>/backup-completo/<AAAA-MM>/backup-completo-<escopo>-<AAAA-MM-DD>.json
// no mesmo formato do backup completo da web (backupVersion 2.2), incluindo
// os cadastros de fornecedores e clientes — é a cópia de segurança que
// restaura o sistema inteiro, não só o estoque do dia. Ver writeFullBackup.
//
// ANTES eram quatro CSVs soltos numa pasta por dia. Uma planilha com abas é o
// que o dono abre no fim do dia; o JSON continua existindo porque é o formato
// que a tela "Restaurar Backup" do sistema lê.
// ─────────────────────────────────────────────────────────────────

// O nome do arquivo nasce de texto que vem da TELA (nome da loja), e a tela é
// a parte que roda código de fora. Nada do que vem de lá pode virar caminho:
// basename() derruba qualquer pasta embutida e a troca deixa só caracteres
// seguros.
function safeName(value) {
  const base = path
    .basename(String(value || ''))
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9 ._-]/g, '_')
    .trim();
  // "." e ".." atravessam o filtro (ponto é válido) e voltariam a ser caminho.
  if (/^\.+$/.test(base)) return 'arquivo';
  return base.slice(0, 120) || 'arquivo';
}

// Data do dia no formato AAAA-MM-DD, validada: é ela que vira nome de pasta.
function safeDay(day) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? day : null;
}

// ── Tempo ────────────────────────────────────────────────────────
// O exceljs grava Date como UTC. Sem este ajuste, uma venda das 17:42 em
// Brasília apareceria na planilha como 20:42. Desloca pelo fuso da máquina —
// que é a da loja — para a hora da planilha ser a hora do relógio da parede.
function excelLocal(ms) {
  if (!ms) return null;
  const d = new Date(ms);
  return new Date(ms - d.getTimezoneOffset() * 60000);
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// Motivo que conta como venda: o que o módulo de saída, a venda de reserva e a
// baixa aprovada gravam em `operationReason`. O `reason` longo só entra quando o
// curto não existe (registros antigos).
function isSale(m) {
  if (m.type !== 'SAIDA') return false;
  return /venda/i.test(m.operationReason || m.reason || '');
}

// Ordem de medida igual à do sistema (frontend/src/utils.ts → compareTireSize):
// largura, depois perfil, depois aro. "175/70 R13" antes de "185/65 R15".
const NO_PROFILE = 82;
const INCH_TO_MM = 25.4;
function tireSizeKey(size) {
  const raw = String(size || '').toUpperCase().replace(/,/g, '.');
  const rimMatch = raw.match(/R\s*(\d{2}(?:\.\d+)?)/);
  const rim = rimMatch ? parseFloat(rimMatch[1]) : Infinity;
  const inch = raw.match(/(\d{2}(?:\.\d+)?)\s*X\s*(\d+(?:\.\d+)?)/);
  if (inch) return { width: parseFloat(inch[1]) * INCH_TO_MM, profile: parseFloat(inch[2]), rim };
  const w = raw.match(/(?:^|[^0-9])(\d{3})(?:\s*\/|\s|$|[A-Z])/);
  const pr = raw.match(/\/\s*(\d{2,3})/);
  return {
    width: w ? parseFloat(w[1]) : Infinity,
    profile: pr ? parseFloat(pr[1]) : NO_PROFILE,
    rim
  };
}
function compareTireSize(a, b) {
  const ka = tireSizeKey(a);
  const kb = tireSizeKey(b);
  return ka.width - kb.width || ka.profile - kb.profile || ka.rim - kb.rim || String(a || '').localeCompare(String(b || ''));
}

// Motivo de uma saída que não é venda, sem o que varia de registro para
// registro (código da operação, saldo de antes/depois, nome da loja entre
// parênteses). Sem isto, cada linha de uma exclusão em lote viraria um motivo
// próprio e o agrupamento não agruparia nada.
function reasonLabel(m) {
  let r = String(m.operationReason || m.reason || 'Sem motivo informado');
  r = r.replace(/\b(?:EST-)?OP-[A-Z0-9-]+/g, '').replace(/\s+—\s+.*$/, '').replace(/\s*\(.*$/, '');
  r = r.replace(/\s{2,}/g, ' ').trim();
  return r || 'Sem motivo informado';
}

// Quem fez a saída. O agrupamento por motivo corta o "por Fulano" do texto — e
// numa exclusão em lote, quem fez é justamente o que o dono precisa saber.
// Ordem: quem aprovou a baixa; o nome que o próprio sistema escreve no motivo
// ("... por Natan Marinho"); o e-mail da sessão.
function actorOf(m) {
  if (m.approvedByName) return m.approvedByName;
  const fromReason = String(m.reason || '').match(/\bpor\s+([^—(]+?)\s*(?:—|\(|$)/);
  if (fromReason) return fromReason[1].trim();
  const email = String(m.userEmail || '');
  return email && email !== 'anonimo@sistema.local' ? email : '';
}

// O Excel recusa nome de aba com : \ / ? * [ ] e acima de 31 caracteres.
function sheetName(base, used) {
  let name = String(base).replace(/[:\\/?*\[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Aba';
  let n = 2;
  while (used.has(name.toLowerCase())) {
    const suffix = ` ${n++}`;
    name = name.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(name.toLowerCase());
  return name;
}

function moneyOf(m) {
  const total = num(m.totalAmount);
  if (total) return Math.abs(total);
  return Math.abs(num(m.unitPrice) * num(m.quantity));
}

// ── Conferência: o detector de pneu sumido ──────────────────────
//
// O saldo do cadastro tem que ser igual ao `balanceAfter` do ÚLTIMO movimento
// daquele pneu no dia. Se não é, o saldo mudou depois do último registro sem
// deixar rastro — que é exatamente a assinatura de uma baixa gravada por cima
// de outra, ou de uma alteração feita fora do sistema.
//
// Só vale para o dia de HOJE: num dia recuperado depois (computador desligado
// às 18h), o estoque lido é o de agora, não o do fim daquele dia, e a conta
// daria divergência em todo pneu que se mexeu desde então.
function computeDivergences(stock, movements) {
  const lastByKey = new Map();
  for (const m of movements) {
    if (typeof m.balanceAfter !== 'number') continue;
    const keys = [];
    if (m.stockItemId) keys.push(`id:${m.stockItemId}`);
    keys.push(`sku:${m.companyId || ''}|${String(m.sku || '').toUpperCase()}`);
    for (const k of keys) {
      const prev = lastByKey.get(k);
      if (!prev || num(m.when) >= num(prev.when)) lastByKey.set(k, m);
    }
  }

  // Um sku repetido na mesma loja deixa o casamento por código ambíguo — nesse
  // caso só vale o casamento por id do documento.
  const skuCount = new Map();
  for (const s of stock) {
    const k = `${s.companyId || ''}|${String(s.sku || '').toUpperCase()}`;
    skuCount.set(k, (skuCount.get(k) || 0) + 1);
  }

  const out = [];
  for (const s of stock) {
    const skuKey = `${s.companyId || ''}|${String(s.sku || '').toUpperCase()}`;
    let last = lastByKey.get(`id:${s.id}`);
    if (!last && skuCount.get(skuKey) === 1) last = lastByKey.get(`sku:${skuKey}`);
    if (!last) continue;

    const current = num(s.quantity);
    const expected = num(last.balanceAfter);
    if (current !== expected) {
      out.push({
        companyName: s.companyName || '',
        sku: s.sku || '',
        size: s.size || '',
        description: `${s.brand || ''} ${s.model || ''}`.trim(),
        current,
        expected,
        diff: current - expected,
        lastWhen: last.when,
        lastType: last.type || ''
      });
    }
  }
  return out;
}

// ── Estilo ───────────────────────────────────────────────────────
const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
const HEADER_FONT = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
const TOTAL_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
const WARN_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
const MONEY = '"R$" #,##0.00';
const HOUR = 'hh:mm';
const DATETIME = 'dd/mm/yyyy hh:mm';

// Cria uma aba em forma de tabela: cabeçalho escuro congelado, filtro, largura
// de coluna e formato de número definidos uma vez só.
function addTable(wb, name, columns, rows, opts = {}) {
  const ws = wb.addWorksheet(name, {
    views: [{ state: 'frozen', ySplit: 1 }],
    properties: { defaultRowHeight: 18 }
  });
  ws.columns = columns.map((c) => ({
    header: c.header,
    key: c.key,
    width: c.width || 14,
    style: c.fmt ? { numFmt: c.fmt } : {}
  }));

  const head = ws.getRow(1);
  head.font = HEADER_FONT;
  head.fill = HEADER_FILL;
  head.height = 22;
  head.alignment = { vertical: 'middle' };

  if (rows.length === 0) {
    const r = ws.addRow({ [columns[0].key]: opts.emptyText || 'Nada registrado neste dia.' });
    r.font = { italic: true, color: { argb: 'FF64748B' } };
    return ws;
  }

  rows.forEach((row) => ws.addRow(row));
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };

  if (opts.totals) {
    const t = ws.addRow(opts.totals);
    t.font = { bold: true };
    t.fill = TOTAL_FILL;
  }
  return ws;
}

// ── A planilha ───────────────────────────────────────────────────
async function buildWorkbook(data) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Fechamento Central Estoque';
  wb.created = new Date();

  const stock = Array.isArray(data.stock) ? data.stock : [];
  const movements = (Array.isArray(data.movements) ? data.movements : [])
    .slice()
    .sort((a, b) => num(a.when) - num(b.when));
  const transfers = Array.isArray(data.transfers) ? data.transfers : [];
  const pending = Array.isArray(data.pendingExits) ? data.pendingExits : [];
  // Cadastros de contato (fornecedores/clientes) baixados hoje. Ausente ou
  // vazio com partiesError = a leitura falhou (regra ainda não publicada,
  // por exemplo) — a aba sai dizendo isso em vez de fingir lista vazia.
  const suppliers = (Array.isArray(data.suppliers) ? data.suppliers : [])
    .slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR'));
  const customers = (Array.isArray(data.customers) ? data.customers : [])
    .slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR'));
  const sales = movements.filter(isSale);
  const divergences = data.catchUp ? [] : computeDivergences(stock, movements);

  // ── Resumo, por loja ──
  const companyNames = new Set();
  stock.forEach((s) => companyNames.add(s.companyName || '—'));
  movements.forEach((m) => companyNames.add(m.companyName || '—'));
  pending.forEach((p) => companyNames.add(p.companyName || '—'));

  const summaryRows = Array.from(companyNames)
    .sort((a, b) => a.localeCompare(b, 'pt-BR'))
    .map((name) => {
      const mv = movements.filter((m) => (m.companyName || '—') === name);
      const st = stock.filter((s) => (s.companyName || '—') === name);
      const sl = mv.filter(isSale);
      const units = st.reduce((a, s) => a + num(s.quantity), 0);
      const reserved = st.reduce((a, s) => a + num(s.reserved), 0);
      return {
        company: name,
        salesUnits: sl.reduce((a, m) => a + Math.abs(num(m.quantity)), 0),
        salesValue: sl.reduce((a, m) => a + moneyOf(m), 0),
        otherOut: mv
          .filter((m) => m.type === 'SAIDA' && !isSale(m))
          .reduce((a, m) => a + Math.abs(num(m.quantity)), 0),
        entries: mv
          .filter((m) => m.type === 'ENTRADA' || m.type === 'IMPORTACAO')
          .reduce((a, m) => a + Math.abs(num(m.quantity)), 0),
        transfOut: mv
          .filter((m) => m.type === 'TRANSFERENCIA_SAIDA')
          .reduce((a, m) => a + Math.abs(num(m.quantity)), 0),
        transfIn: mv
          .filter((m) => m.type === 'TRANSFERENCIA_ENTRADA')
          .reduce((a, m) => a + Math.abs(num(m.quantity)), 0),
        stockUnits: units,
        reserved,
        free: Math.max(0, units - reserved),
        pendingExits: pending.filter((p) => (p.companyName || '—') === name).length,
        divergences: divergences.filter((d) => (d.companyName || '—') === name).length
      };
    });

  const sum = (k) => summaryRows.reduce((a, r) => a + num(r[k]), 0);

  const resumo = wb.addWorksheet('Resumo', { views: [{ showGridLines: false }] });
  resumo.getColumn(1).width = 28;
  for (let c = 2; c <= 12; c++) resumo.getColumn(c).width = 14;

  const title = resumo.addRow([`Fechamento do dia ${data.dayLabel || data.day}`]);
  title.font = { bold: true, size: 16 };
  resumo.addRow([`${data.scopeLabel || ''} · gerado em ${data.generatedLabel || ''} por ${data.generatedBy || ''}`])
    .font = { color: { argb: 'FF475569' } };

  if (data.catchUp) {
    const w = resumo.addRow([
      'Dia recuperado depois: o computador estava desligado às 18h. As vendas e movimentos são daquele dia; ' +
        'o ESTOQUE é o do momento da recuperação, não o do fim daquele dia.'
    ]);
    w.font = { bold: true, color: { argb: 'FF92400E' } };
    w.fill = WARN_FILL;
  }
  resumo.addRow([]);

  const header = resumo.addRow([
    'Empresa', 'Vendas (un)', 'Vendas (R$)', 'Outras saídas', 'Entradas', 'Transf. enviadas',
    'Transf. recebidas', 'Estoque (un)', 'Reservado', 'Livre', 'Baixas pendentes', 'Divergências'
  ]);
  header.font = HEADER_FONT;
  header.fill = HEADER_FILL;
  header.height = 22;

  summaryRows.forEach((r) => {
    const row = resumo.addRow([
      r.company, r.salesUnits, r.salesValue, r.otherOut, r.entries, r.transfOut,
      r.transfIn, r.stockUnits, r.reserved, r.free, r.pendingExits, r.divergences
    ]);
    row.getCell(3).numFmt = MONEY;
    if (r.divergences > 0) row.getCell(12).fill = WARN_FILL;
  });

  if (summaryRows.length > 1) {
    const t = resumo.addRow([
      'TOTAL', sum('salesUnits'), sum('salesValue'), sum('otherOut'), sum('entries'), sum('transfOut'),
      sum('transfIn'), sum('stockUnits'), sum('reserved'), sum('free'), sum('pendingExits'), sum('divergences')
    ]);
    t.font = { bold: true };
    t.fill = TOTAL_FILL;
    t.getCell(3).numFmt = MONEY;
  }

  resumo.addRow([]);
  const note = data.catchUp
    ? 'Conferência de saldo não se aplica a dia recuperado (o estoque lido é o de hoje).'
    : divergences.length === 0
    ? 'Conferência: saldo do cadastro e histórico batem em todos os pneus que se mexeram hoje.'
    : `Conferência: ${divergences.length} pneu(s) com saldo diferente do último movimento — veja a aba Conferência.`;
  const n = resumo.addRow([note]);
  n.font = { bold: true, color: { argb: divergences.length ? 'FF92400E' : 'FF166534' } };

  // Contatos baixados: o cadastro de fornecedores/clientes é retrato do
  // momento (inclusive em dia recuperado, como o estoque) — e quando a
  // leitura falha, o Resumo diz isso na cara em vez de deixar aba vazia.
  const contactsLine = data.partiesError
    ? `Contatos NÃO baixados hoje: ${data.partiesError} ` +
      'publique as regras do banco (firestore.rules: suppliers e customers) e salve de novo — nada se perdeu no sistema, só não veio para esta planilha.'
    : `Contatos baixados: ${suppliers.length} fornecedor(es) e ${customers.length} cliente(s) cadastrados — abas Fornecedores e Clientes.`;
  const cl = resumo.addRow([contactsLine]);
  cl.font = { bold: true, color: { argb: data.partiesError ? 'FF92400E' : 'FF475569' } };
  if (data.partiesError) cl.fill = WARN_FILL;

  // Cabeçalho de uma seção do Resumo: título, uma linha de explicação e a
  // linha de colunas no mesmo estilo escuro da tabela principal.
  const section = (title, hint, columns) => {
    resumo.addRow([]);
    resumo.addRow([title]).font = { bold: true, size: 12 };
    if (hint) resumo.addRow([hint]).font = { italic: true, color: { argb: 'FF64748B' } };
    const h = resumo.addRow(columns);
    h.font = HEADER_FONT;
    h.fill = HEADER_FILL;
  };

  // ── Medidas vendidas hoje ──
  // A pergunta que o dono faz no fim do dia não é "quantos pneus", é "QUAIS":
  // é a medida que decide o que repor. Agrupado por loja + medida, as que mais
  // saíram primeiro.
  const soldBySize = new Map();
  for (const m of sales) {
    const key = `${m.companyName || '—'}|${m.size || '—'}`;
    const cur = soldBySize.get(key) || { company: m.companyName || '—', size: m.size || '—', units: 0, value: 0 };
    cur.units += Math.abs(num(m.quantity));
    cur.value += moneyOf(m);
    soldBySize.set(key, cur);
  }
  section('Medidas vendidas hoje', null, ['Empresa', 'Medida', 'Unidades', 'Valor (R$)']);
  const soldRows = Array.from(soldBySize.values()).sort(
    (a, b) => b.units - a.units || compareTireSize(a.size, b.size)
  );
  if (soldRows.length === 0) {
    resumo.addRow(['Nenhuma venda registrada neste dia.']).font = { italic: true, color: { argb: 'FF64748B' } };
  } else {
    soldRows.forEach((r) => {
      const row = resumo.addRow([r.company, r.size, r.units, r.value]);
      row.getCell(4).numFmt = MONEY;
    });
  }

  // ── Saídas que não são venda, por motivo ──
  // Existe por causa de um fechamento real: duas lojas terminaram o dia com o
  // estoque zerado, milhares de unidades em "Outras saídas" e nenhuma venda — e
  // o Resumo dizia QUANTO saiu, não POR QUÊ. Exclusão em lote, perda, avaria,
  // garantia e uso interno têm que aparecer pelo nome aqui em cima, sem precisar
  // abrir a aba de movimentações.
  const otherByReason = new Map();
  for (const m of movements) {
    if (m.type !== 'SAIDA' || isSale(m)) continue;
    const reason = reasonLabel(m);
    const key = `${m.companyName || '—'}|${reason}`;
    const cur = otherByReason.get(key) || { company: m.companyName || '—', reason, units: 0, lines: 0, actors: new Set() };
    cur.units += Math.abs(num(m.quantity));
    cur.lines += 1;
    const actor = actorOf(m);
    if (actor) cur.actors.add(actor);
    otherByReason.set(key, cur);
  }
  section(
    'Saídas que não são venda, por motivo',
    'Tudo que saiu do estoque hoje sem ser venda nem transferência.',
    ['Empresa', 'Unidades', 'Registros', 'Quem fez', 'Motivo']
  );
  const otherRows = Array.from(otherByReason.values()).sort((a, b) => b.units - a.units);
  if (otherRows.length === 0) {
    resumo.addRow(['Nenhuma — tudo que saiu hoje foi venda ou transferência.']).font = {
      italic: true,
      color: { argb: 'FF166534' }
    };
  } else {
    otherRows.forEach((r) => {
      const row = resumo.addRow([r.company, r.units, r.lines, Array.from(r.actors).join(', ') || '—', r.reason]);
      // Exclusão de cadastro tira pneu do sistema sem venda: é a linha que o
      // dono precisa ver primeiro, então ela sai destacada.
      if (/exclus/i.test(r.reason)) {
        row.fill = WARN_FILL;
        row.font = { bold: true, color: { argb: 'FF92400E' } };
      }
    });
  }

  // ── Vendas ──
  addTable(
    wb,
    'Vendas',
    [
      { header: 'HORA', key: 'when', width: 8, fmt: HOUR },
      { header: 'EMPRESA', key: 'company', width: 22 },
      { header: 'CLIENTE', key: 'party', width: 24 },
      { header: 'CPF/CNPJ', key: 'partyDoc', width: 16 },
      { header: 'PLACA', key: 'plate', width: 10 },
      { header: 'DOCUMENTO', key: 'doc', width: 12 },
      { header: 'CÓDIGO', key: 'sku', width: 18 },
      { header: 'MEDIDA', key: 'size', width: 12 },
      { header: 'MARCA / MODELO', key: 'desc', width: 26 },
      { header: 'QTD', key: 'qty', width: 6 },
      { header: 'VALOR UNIT', key: 'unit', width: 12, fmt: MONEY },
      { header: 'TOTAL', key: 'total', width: 13, fmt: MONEY },
      { header: 'PEDIDO POR', key: 'requestedBy', width: 16 },
      { header: 'APROVADO POR', key: 'approvedBy', width: 16 }
    ],
    sales.map((m) => ({
      when: excelLocal(m.when),
      company: m.companyName || '',
      party: m.partyName || '',
      partyDoc: m.partyDoc || '',
      plate: m.vehiclePlate || '',
      doc: m.docNumber || '',
      sku: m.sku || '',
      size: m.size || '',
      desc: `${m.brand || ''} ${m.model || ''}`.trim(),
      qty: Math.abs(num(m.quantity)),
      unit: num(m.unitPrice),
      total: moneyOf(m),
      requestedBy: m.requestedByName || '',
      approvedBy: m.approvedByName || m.userEmail || ''
    })),
    {
      emptyText: 'Nenhuma venda registrada neste dia.',
      totals: sales.length
        ? {
            when: null,
            company: 'TOTAL',
            qty: sales.reduce((a, m) => a + Math.abs(num(m.quantity)), 0),
            total: sales.reduce((a, m) => a + moneyOf(m), 0)
          }
        : null
    }
  );

  // ── Saídas por medida ──
  // Tudo que saiu hoje, agrupado por medida e loja, separando o que foi venda
  // do que saiu por outro motivo e do que foi mandado para outra filial. As
  // medidas vendidas vêm primeiro: é a lista de reposição.
  const outBySize = new Map();
  for (const m of movements) {
    const isOut = m.type === 'SAIDA' || m.type === 'TRANSFERENCIA_SAIDA';
    if (!isOut) continue;
    const key = `${m.size || '—'}|${m.companyName || '—'}`;
    const cur = outBySize.get(key) || { size: m.size || '—', company: m.companyName || '—', sold: 0, other: 0, sent: 0 };
    const q = Math.abs(num(m.quantity));
    if (m.type === 'TRANSFERENCIA_SAIDA') cur.sent += q;
    else if (isSale(m)) cur.sold += q;
    else cur.other += q;
    outBySize.set(key, cur);
  }
  const outRows = Array.from(outBySize.values())
    .map((r) => ({ ...r, total: r.sold + r.other + r.sent }))
    .sort((a, b) => b.sold - a.sold || b.total - a.total || compareTireSize(a.size, b.size));
  addTable(
    wb,
    'Saídas por medida',
    [
      { header: 'MEDIDA', key: 'size', width: 14 },
      { header: 'EMPRESA', key: 'company', width: 22 },
      { header: 'VENDIDAS', key: 'sold', width: 10 },
      { header: 'OUTRAS SAÍDAS', key: 'other', width: 14 },
      { header: 'ENVIADAS P/ OUTRA LOJA', key: 'sent', width: 22 },
      { header: 'TOTAL QUE SAIU', key: 'total', width: 15 }
    ],
    outRows,
    {
      emptyText: 'Nenhum pneu saiu do estoque neste dia.',
      totals: outRows.length
        ? {
            size: 'TOTAL',
            sold: outRows.reduce((a, r) => a + r.sold, 0),
            other: outRows.reduce((a, r) => a + r.other, 0),
            sent: outRows.reduce((a, r) => a + r.sent, 0),
            total: outRows.reduce((a, r) => a + r.total, 0)
          }
        : null
    }
  );

  // ── Estoque de cada empresa ──
  // Uma aba por loja, no lugar da aba única com todas misturadas. É o retrato
  // do estoque de cada filial no fechamento — o que dá para comparar dia a dia.
  // Ordenado por medida (como o sistema ordena), não por código: é assim que se
  // procura pneu na prateleira.
  //
  // Loja que aparece no dia mas terminou sem nenhum produto também ganha a aba,
  // dizendo isso — um estoque que zerou é informação, não ausência de dado.
  const usedSheetNames = new Set(['resumo', 'vendas', 'saídas por medida', 'movimentações', 'transferências', 'baixas pendentes', 'conferência', 'fornecedores', 'clientes']);
  const stockCompanies = Array.from(companyNames).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  for (const company of stockCompanies) {
    const items = stock
      .filter((s) => (s.companyName || '—') === company)
      .sort((a, b) => compareTireSize(a.size, b.size) || String(a.sku || '').localeCompare(String(b.sku || ''), 'pt-BR'));

    const ws = addTable(
      wb,
      sheetName(`Estoque ${company}`, usedSheetNames),
      [
        { header: 'MEDIDA', key: 'size', width: 14 },
        { header: 'MARCA', key: 'brand', width: 14 },
        { header: 'MODELO', key: 'model', width: 24 },
        { header: 'CÓDIGO', key: 'sku', width: 22 },
        { header: 'FÍSICO', key: 'qty', width: 8 },
        { header: 'RESERVADO', key: 'reserved', width: 11 },
        { header: 'LIVRE', key: 'free', width: 8 },
        { header: 'À VISTA', key: 'cash', width: 12, fmt: MONEY },
        { header: 'A PRAZO', key: 'inst', width: 12, fmt: MONEY }
      ],
      items.map((s) => ({
        size: s.size || '',
        brand: s.brand || '',
        model: s.model || '',
        sku: s.sku || '',
        qty: num(s.quantity),
        reserved: num(s.reserved),
        free: Math.max(0, num(s.quantity) - num(s.reserved)),
        cash: num(s.priceCash),
        inst: num(s.priceInstallment)
      })),
      {
        emptyText: `${company} terminou o dia sem nenhum produto no estoque.`,
        totals: items.length
          ? {
              size: 'TOTAL',
              model: `${items.length} produto(s)`,
              qty: items.reduce((a, s) => a + num(s.quantity), 0),
              reserved: items.reduce((a, s) => a + num(s.reserved), 0),
              free: items.reduce((a, s) => a + Math.max(0, num(s.quantity) - num(s.reserved)), 0)
            }
          : null
      }
    );

    // Pneu zerado em cinza: continua na lista (é o que precisa de reposição),
    // mas não compete com o que está na prateleira.
    ws.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || rowNumber > items.length + 1) return;
      if (num(row.getCell(5).value) === 0) row.font = { color: { argb: 'FF94A3B8' } };
    });
  }

  // ── Movimentações ──
  addTable(
    wb,
    'Movimentações',
    [
      { header: 'HORA', key: 'when', width: 8, fmt: HOUR },
      { header: 'EMPRESA', key: 'company', width: 22 },
      { header: 'TIPO', key: 'type', width: 22 },
      { header: 'MOTIVO', key: 'reason', width: 30 },
      { header: 'CÓDIGO', key: 'sku', width: 18 },
      { header: 'MEDIDA', key: 'size', width: 12 },
      { header: 'MARCA / MODELO', key: 'desc', width: 26 },
      { header: 'QTD', key: 'qty', width: 7 },
      { header: 'SALDO APÓS', key: 'after', width: 10 },
      { header: 'CLIENTE/FORNECEDOR', key: 'party', width: 22 },
      { header: 'DOCUMENTO', key: 'doc', width: 12 },
      { header: 'OCORRÊNCIA (AVARIA/GARANTIA)', key: 'occurrence', width: 34 },
      { header: 'TOTAL', key: 'total', width: 12, fmt: MONEY },
      { header: 'OPERADOR', key: 'user', width: 24 }
    ],
    movements.map((m) => ({
      when: excelLocal(m.when),
      company: m.companyName || '',
      type: m.type || '',
      reason: m.operationReason || m.reason || '',
      sku: m.sku || '',
      size: m.size || '',
      desc: `${m.brand || ''} ${m.model || ''}`.trim(),
      qty: num(m.quantity),
      after: typeof m.balanceAfter === 'number' ? m.balanceAfter : null,
      party: m.partyName || '',
      doc: m.docNumber || '',
      // O detalhe estruturado do lançamento, numa coluna só para ler de
      // relance: tipo da avaria + destino, ou protocolo + status/resultado.
      occurrence: [
        m.damageType ? `Avaria: ${m.damageType}` : '',
        m.damageDisposition || '',
        m.damageResponsible || '',
        m.warrantyProtocol ? `Garantia ${m.warrantyProtocol}` : '',
        m.warrantySupplier || '',
        m.warrantyOutcome || ((m.warrantyStatus || '').replace(/_/g, ' ').toLowerCase())
      ].filter(Boolean).join(' • '),
      total: num(m.totalAmount) || null,
      user: m.approvedByName || m.userEmail || ''
    })),
    { emptyText: 'Nenhuma movimentação neste dia.' }
  );

  // ── Transferências ──
  addTable(
    wb,
    'Transferências',
    [
      { header: 'PEDIDO', key: 'id', width: 22 },
      { header: 'SITUAÇÃO', key: 'status', width: 14 },
      { header: 'ORIGEM', key: 'source', width: 22 },
      { header: 'DESTINO', key: 'destination', width: 22 },
      { header: 'CLIENTE', key: 'customer', width: 20 },
      { header: 'ITENS', key: 'items', width: 50 },
      { header: 'QTD', key: 'qty', width: 7 },
      { header: 'SOLICITADO POR', key: 'requestedBy', width: 18 },
      { header: 'ABERTO EM', key: 'requestedAt', width: 16, fmt: DATETIME },
      { header: 'ÚLTIMA ATUALIZAÇÃO', key: 'updatedAt', width: 18, fmt: DATETIME }
    ],
    transfers.map((t) => ({
      id: t.id || '',
      status: t.status || '',
      source: t.sourceCompanyName || '',
      destination: t.destinationCompanyName || '',
      customer: t.customerName || '',
      items: (t.items || [])
        .map((i) => `${i.quantity}x ${i.sku} ${i.size} ${i.brand} ${i.model}`.replace(/\s+/g, ' ').trim())
        .join(' | '),
      qty: (t.items || []).reduce((a, i) => a + num(i.quantity), 0),
      requestedBy: t.requestedByName || '',
      requestedAt: excelLocal(t.requestedAt),
      updatedAt: excelLocal(t.updatedAt || t.requestedAt)
    })),
    { emptyText: 'Nenhuma transferência andou neste dia.' }
  );

  // ── Baixas pendentes ──
  addTable(
    wb,
    'Baixas pendentes',
    [
      { header: 'ABERTO EM', key: 'when', width: 16, fmt: DATETIME },
      { header: 'EMPRESA', key: 'company', width: 22 },
      { header: 'PEDIDO POR', key: 'by', width: 18 },
      { header: 'MOTIVO', key: 'reason', width: 20 },
      { header: 'CLIENTE', key: 'party', width: 20 },
      { header: 'ITENS', key: 'items', width: 50 },
      { header: 'QTD', key: 'qty', width: 7 },
      { header: 'VALOR', key: 'value', width: 12, fmt: MONEY }
    ],
    pending.map((p) => ({
      when: excelLocal(p.requestedAt),
      company: p.companyName || '',
      by: p.requestedByName || '',
      reason: p.reason || '',
      party: p.partyName || '',
      items: (p.items || [])
        .map((i) => `${i.quantity}x ${i.sku} ${i.size} ${i.brand} ${i.model}`.replace(/\s+/g, ' ').trim())
        .join(' | '),
      qty: num(p.totalUnits),
      value: num(p.totalAmount)
    })),
    { emptyText: 'Nenhuma baixa esperando aprovação — nenhum pneu preso por pedido.' }
  );

  // ── Conferência ──
  addTable(
    wb,
    'Conferência',
    [
      { header: 'EMPRESA', key: 'company', width: 22 },
      { header: 'CÓDIGO', key: 'sku', width: 18 },
      { header: 'MEDIDA', key: 'size', width: 12 },
      { header: 'DESCRIÇÃO', key: 'desc', width: 26 },
      { header: 'SALDO NO CADASTRO', key: 'current', width: 18 },
      { header: 'SALDO PELO HISTÓRICO', key: 'expected', width: 20 },
      { header: 'DIFERENÇA', key: 'diff', width: 11 },
      { header: 'ÚLTIMO MOVIMENTO', key: 'lastWhen', width: 16, fmt: HOUR },
      { header: 'TIPO', key: 'lastType', width: 22 }
    ],
    divergences.map((d) => ({
      company: d.companyName,
      sku: d.sku,
      size: d.size,
      desc: d.description,
      current: d.current,
      expected: d.expected,
      diff: d.diff,
      lastWhen: excelLocal(d.lastWhen),
      lastType: d.lastType
    })),
    {
      emptyText: data.catchUp
        ? 'Não se aplica a dia recuperado: o estoque lido é o de hoje, não o do fim daquele dia.'
        : 'Tudo certo: o saldo de cada pneu que se mexeu hoje bate com o último movimento registrado.'
    }
  );

  // ── Fornecedores e clientes cadastrados (contatos) ──
  // O retrato completo do cadastro de contato no fechamento: quem fornece
  // (para cobrar entrega e cotar) e quem compra (para retornar quando o pneu
  // chegar). Inativo aparece com a situação — está na planilha para ser
  // encontrado, não sai dela por estar desligado no sistema.
  const partyColumns = [
    { header: 'NOME', key: 'name', width: 30 },
    { header: 'CPF/CNPJ', key: 'document', width: 18 },
    { header: 'CONTATO', key: 'contactName', width: 20 },
    { header: 'TELEFONE / WHATSAPP', key: 'phone', width: 18 },
    { header: 'E-MAIL', key: 'email', width: 26 },
    { header: 'ENDEREÇO', key: 'address', width: 32 },
    { header: 'CIDADE', key: 'city', width: 16 },
    { header: 'UF', key: 'state', width: 5 },
    { header: 'LOJA', key: 'company', width: 22 },
    { header: 'SITUAÇÃO', key: 'active', width: 10 },
    { header: 'OBSERVAÇÕES', key: 'notes', width: 32 },
    { header: 'ATUALIZADO EM', key: 'updatedAt', width: 16, fmt: DATETIME }
  ];
  const partyRow = (p) => ({
    name: p.name || '',
    document: p.document || '',
    contactName: p.contactName || '',
    phone: p.phone || '',
    email: p.email || '',
    address: p.address || '',
    city: p.city || '',
    state: p.state || '',
    company: p.companyName || '',
    active: p.active === false ? 'Inativo' : 'Ativo',
    notes: p.notes || '',
    updatedAt: excelLocal(p.updatedAt)
  });
  addTable(wb, 'Fornecedores', partyColumns, suppliers.map(partyRow), {
    emptyText: data.partiesError
      ? `Não foi possível baixar os fornecedores hoje. ${data.partiesError}`
      : 'Nenhum fornecedor cadastrado nesta loja ainda — cadastre em Cadastros e Ajustes no sistema.'
  });
  addTable(wb, 'Clientes', partyColumns, customers.map(partyRow), {
    emptyText: data.partiesError
      ? `Não foi possível baixar os clientes hoje. ${data.partiesError}`
      : 'Nenhum cliente cadastrado nesta loja ainda — cadastre em Cadastros e Ajustes no sistema.'
  });

  return { wb, stats: { sales: sales.length, salesUnits: sum('salesUnits'), salesValue: sum('salesValue'), divergences: divergences.length, pending: pending.length, stock: stock.length, movements: movements.length, suppliers: suppliers.length, customers: customers.length, partiesError: data.partiesError || '' } };
}

// Grava a planilha e o JSON do dia. Devolve onde gravou e o resumo para a
// notificação do Windows.
async function writeClosing({ baseFolder, data }) {
  if (!baseFolder) throw new Error('Pasta de destino não definida.');
  const day = safeDay(data && data.day);
  if (!day) throw new Error('Data do fechamento inválida.');

  const scope = safeName(data.scopeLabel || 'loja');
  const monthFolder = path.join(baseFolder, day.slice(0, 7));
  const backupFolder = path.join(monthFolder, 'backup');
  fs.mkdirSync(backupFolder, { recursive: true });

  const { wb, stats } = await buildWorkbook(data);
  const xlsxName = safeName(`Fechamento ${scope} ${day}.xlsx`);
  const xlsxPath = path.join(monthFolder, xlsxName);
  // ── Planilha do dia aberta no Excel ──────────────────────────────
  // O Excel trava o arquivo que está aberto, e o Windows não deixa ninguém
  // gravar por cima. Antes isso virava "EBUSY: resource busy or locked" na tela
  // — e às 18h, se alguém tivesse deixado a planilha do dia aberta, o
  // fechamento automático falhava e ficava tentando a cada 15 minutos sem
  // conseguir. Agora, com o arquivo travado, grava uma cópia com o horário no
  // nome. O fechamento nunca se perde por causa de um Excel esquecido aberto.
  let finalPath = xlsxPath;
  let lockedFallback = false;
  try {
    await wb.xlsx.writeFile(xlsxPath);
  } catch (err) {
    if (!err || (err.code !== 'EBUSY' && err.code !== 'EPERM' && err.code !== 'EACCES')) throw err;
    const now = new Date();
    const stamp = `${String(now.getHours()).padStart(2, '0')}h${String(now.getMinutes()).padStart(2, '0')}`;
    finalPath = path.join(monthFolder, safeName(`Fechamento ${scope} ${day} - salvo ${stamp}.xlsx`));
    try {
      await wb.xlsx.writeFile(finalPath);
      lockedFallback = true;
    } catch {
      throw new Error(
        'A planilha do dia está aberta no Excel e o Windows não deixa gravar por cima. ' +
        'Feche o Excel e salve de novo.'
      );
    }
  }

  // O JSON e a copia que RESTAURA: `items` no topo e exatamente o formato que a
  // tela "Restaurar Backup" do sistema le.
  const jsonName = safeName(`fechamento-${scope.replace(/\s+/g, '-').toLowerCase()}-${day}.json`);
  fs.writeFileSync(
    path.join(backupFolder, jsonName),
    JSON.stringify(
      {
        date: data.generatedAt || new Date().toISOString(),
        dayClosed: day,
        companyName: data.scopeLabel || '',
        catchUp: !!data.catchUp,
        totalItems: (data.rawStock || []).length,
        items: data.rawStock || [],
        movements: data.movements || [],
        transfers: data.transfers || [],
        pendingExits: data.pendingExits || [],
        // Contatos baixados hoje, no formato do cadastro (utils/parties.ts
        // na web). A restauração do sistema grava os que vierem e nunca
        // apaga os que já estão no banco: arquivo sem estas chaves (backup
        // antigo) simplesmente não mexe nos contatos.
        suppliers: data.suppliers || [],
        customers: data.customers || [],
        // O que NÃO veio hoje, pelo nome da coleção — para ninguém achar
        // que a lista vazia é "não há nenhum cadastro".
        faltou: data.faltou || (data.partiesError ? ['suppliers', 'customers'] : [])
      },
      null,
      2
    ),
    'utf8'
  );

  return { folder: monthFolder, file: finalPath, stats: { ...stats, lockedFallback, fileName: path.basename(finalPath) } };
}

// ── Backup completo automático ──────────────────────────────────
//
// O fechamento do dia guarda o dia; isto guarda o SISTEMA: no mesmo formato
// do "backup completo" da web (backupVersion 2.2 — `stock`, `companies`,
// `custom_credentials`, `movements` e as seções extras), para a tela
// Restaurar do administrador lê-lo sem conversão. Quem monta o objeto é a
// tela (é lá que está a sessão do Firebase); aqui ele só é conferido e
// gravado — com o mesmo cuidado de nome seguro do fechamento do dia.
//
// Gravação em duas etapas (arquivo temporário + rename): um corte de
// energia no meio da escrita não deixa um JSON truncado com cara de
// backup válido na pasta. O rename dentro da mesma pasta é atômico no
// Windows para este uso, e o temporário é apagado no erro.
const FULL_BACKUP_SECTIONS = [
  'stock', 'stock_costs', 'companies', 'custom_credentials', 'movements',
  'users', 'transfers', 'stock_exits', 'suggestions', 'signature_requests',
  'suppliers', 'customers', 'warranty_cases'
];

async function writeFullBackup({ baseFolder, data }) {
  if (!baseFolder) throw new Error('Pasta de destino não definida.');
  if (!data || !Array.isArray(data.stock) || !Array.isArray(data.companies) || !Array.isArray(data.custom_credentials)) {
    throw new Error(
      'O backup completo veio incompleto do banco (faltou estoque, empresas ou acessos) e não foi gravado. ' +
      'Nenhum arquivo foi criado — tente de novo; se continuar, saia da conta e entre de novo.'
    );
  }

  const day = safeDay(data.day) || safeDay(String(data.exportedAt || '').slice(0, 10)) ||
    new Date().toISOString().slice(0, 10);
  const scope = safeName(data.scopeLabel || 'loja');
  const folder = path.join(baseFolder, 'backup-completo', day.slice(0, 7));
  fs.mkdirSync(folder, { recursive: true });

  const fileName = safeName(`backup-completo-${scope.replace(/\s+/g, '-').toLowerCase()}-${day}.json`);
  const filePath = path.join(folder, fileName);
  const tempPath = path.join(folder, `.${fileName}.tmp-${process.pid}`);
  try {
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    try { fs.unlinkSync(tempPath); } catch { /* o temporário pode não existir */ }
    throw err;
  }

  const counts = {};
  for (const name of FULL_BACKUP_SECTIONS) {
    if (Array.isArray(data[name])) counts[name] = data[name].length;
  }
  const faltou = (data.conteudo && Array.isArray(data.conteudo.faltou)) ? data.conteudo.faltou : [];
  return { folder, file: filePath, fileName, counts, faltou };
}

module.exports = { safeName, safeDay, computeDivergences, buildWorkbook, writeClosing, writeFullBackup, isSale };
