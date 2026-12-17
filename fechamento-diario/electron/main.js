const { app, BrowserWindow, ipcMain, dialog, shell, Notification, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { writeClosing, writeFullBackup } = require('./dailyBackup');
const localAi = require('./localAi');

// ─────────────────────────────────────────────────────────────────
// FECHAMENTO CENTRAL ESTOQUE — processo principal
//
// Programa de uma tarefa só: todo dia às 18h, SEM NINGUÉM CLICAR, ele lê as
// vendas, o estoque e o movimento do dia e grava uma planilha numa pasta do
// computador. Fica escondido na bandeja do Windows o dia inteiro.
//
// O que mudou na versão 2:
//   • salva sozinho às 18h (antes só abria a janela e esperava um clique);
//   • recupera o dia perdido se o computador estava desligado às 18h;
//   • entra com conta Google (antes recusava — e é o caso do dono);
//   • administrador recebe TODAS as lojas numa planilha só;
//   • não guarda senha nenhuma no disco (antes guardava em texto puro).
//
// O que mudou na versão 2.2 (backup automático de verdade):
//   • todo fechamento baixa também os FORNECEDORES e CLIENTES cadastrados
//     (abas próprias na planilha + arrays no JSON do dia);
//   • a cada 7 dias, logo após um fechamento salvo, o programa baixa ainda
//     o BACKUP COMPLETO do sistema (formato 2.2 da web, restaurável pela
//     tela Restaurar) para a pasta backup-completo — ninguém precisa
//     lembrar de clicar. O botão "Baixar o backup completo agora" força.
//
// O que mudou na versão 2.4 (relatórios do dia e do mês na mesma pasta):
//   • uma pasta POR DIA (AAAA-MM-DD) em vez de uma por mês: a data fica no
//     nome da pasta, e a planilha, o JSON restaurável e um LEIA-ME.txt
//     ficam juntos dentro dela;
//   • a planilha ganhou o ESTOQUE EM GERAL (todas as lojas numa aba), as
//     VENDAS DO MÊS, o RESUMO DE VENDAS do mês (por dia e por loja) e os
//     CLIENTES QUE COMPRARAM — o mês é lido uma vez por fechamento.
//
// O que mudou na versão 2.5 (IA local do assistente):
//   • na primeira abertura, o programa instala sozinho a IA local do
//     assistente do Estoque Unificado: baixa o Ollama, instala em silêncio,
//     baixa o modelo e libera a origem do sistema (ver electron/localAi.js);
//   • a tela mostra o progresso, cancela e liga/desliga a instalação
//     automática. Sem IA, o assistente continua respondendo vendas,
//     estoque e planilhas.
// ─────────────────────────────────────────────────────────────────

const CLOSE_HOUR = 18;
const RETRY_MINUTES = 15;
const MAX_CATCHUP_DAYS = 7;
// Backup completo automático a cada 7 dias, na esteira do fechamento das
// 18h: ler o histórico inteiro todo dia estouraria a cota gratuita do
// Firebase; uma vez por semana (movimentos dos últimos 35 dias, como o
// automático da web) é a cópia que não deixa o sistema sem saída.
const FULL_BACKUP_DAYS = 7;

// Porta FIXA de propósito. O login fica salvo no armazenamento do navegador
// interno, que é separado por origem — e a porta faz parte da origem. Com porta
// sorteada a cada abertura, o programa esqueceria o login todo dia e o
// fechamento das 18h encontraria a sessão vazia. A primeira porta livre desta
// lista é gravada na configuração e reusada dali em diante.
const PORTS = [47815, 47816, 47817, 47818, 47819];

// O Google recusa login em janelas que se identificam como Electron. O login
// Google acontece no navegador de verdade (ver auth:google-start), mas o
// identificador limpo evita que qualquer página do Google aberta aqui dentro
// seja bloqueada.
app.userAgentFallback = app.userAgentFallback
  .replace(/\s*Electron\/\S+/i, '')
  .replace(/\s*fechamento-central-estoque\/\S+/i, '');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  start();
}

function start() {
  let mainWindow = null;
  let tray = null;
  let serverPort = null;
  let quitting = false;
  let rendererReady = false;
  let lastSavedFolder = null;
  let runInFlight = null;
  let fullInFlight = false;
  let nextRetryAt = 0;
  let pendingGoogle = null;
  const pendingRuns = new Map();
  // IA local (Ollama + modelo): uma instalação por vez, com progresso
  // guardado para a tela que abrir depois ainda ver onde está.
  let aiInFlight = null;
  let aiLastProgress = { step: 'idle', text: '' };

  const startedHidden = process.argv.includes('--hidden');
  const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
  const ICON_PATH = path.join(__dirname, '..', 'build', 'icon.png');

  // ── Configuração ──────────────────────────────────────────────
  const configPath = () => path.join(app.getPath('userData'), 'config.json');

  function readConfig() {
    try {
      return JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    } catch {
      return {};
    }
  }

  function writeConfig(patch) {
    const cfg = { ...readConfig(), ...patch };
    try {
      fs.mkdirSync(path.dirname(configPath()), { recursive: true });
      fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), 'utf8');
    } catch (err) {
      console.error('[Fechamento] Não consegui salvar a configuração:', err.message);
    }
    return cfg;
  }

  // Ligado por padrão: o programa que ninguém lembra de abrir não salva nada
  // às 18h. Só grava no registro quando é o programa INSTALADO — rodando em
  // desenvolvimento, registraria o electron.exe da pasta node_modules.
  function autostartWanted() {
    return readConfig().autostart !== false;
  }

  function applyAutostart() {
    if (!app.isPackaged) return;
    app.setLoginItemSettings({ openAtLogin: autostartWanted(), args: ['--hidden'] });
  }

  function currentFolder() {
    const cfg = readConfig();
    return typeof cfg.backupFolder === 'string' && cfg.backupFolder.trim()
      ? cfg.backupFolder
      : path.join(app.getPath('documents'), 'Central Estoque', 'Fechamentos');
  }

  // Data LOCAL. A versão anterior usava toISOString(), que devolve UTC: às 21h
  // de Brasília já é o dia seguinte em UTC, e o lembrete das 18h disparava de
  // novo às 21h achando que era outro dia.
  function dayKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseDay(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  // ── Servidor local ────────────────────────────────────────────
  // Serve a tela e recebe o retorno do login Google. Escuta só em localhost e
  // só entrega os arquivos da lista — não é um servidor de pasta.
  const STATIC = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/index.html': ['index.html', 'text/html; charset=utf-8'],
    '/bundle.js': ['bundle.js', 'text/javascript; charset=utf-8'],
    '/google.html': ['google.html', 'text/html; charset=utf-8'],
    '/google-bundle.js': ['google-bundle.js', 'text/javascript; charset=utf-8']
  };

  function handleRequest(req, res) {
    const url = new URL(req.url || '/', `http://localhost:${serverPort}`);

    // Retorno do login Google feito no navegador.
    if (req.method === 'POST' && url.pathname === '/auth/google') {
      // Só aceita da própria página do programa, e só com o código de uso
      // único gerado nesta tentativa de login.
      if (req.headers.origin !== `http://localhost:${serverPort}`) {
        res.writeHead(403).end();
        return;
      }
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 65536) req.destroy();
      });
      req.on('end', () => {
        try {
          const { state, idToken } = JSON.parse(body || '{}');
          if (!pendingGoogle || !state || state !== pendingGoogle.state || !idToken) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Tentativa de login expirada. Volte ao programa e clique em Entrar com Google de novo.' }));
            return;
          }
          const waiting = pendingGoogle;
          pendingGoogle = null;
          clearTimeout(waiting.timer);
          waiting.resolve(idToken);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } catch {
          res.writeHead(400).end();
        }
      });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }

    const entry = STATIC[url.pathname];
    if (!entry) {
      res.writeHead(404).end();
      return;
    }
    fs.readFile(path.join(RENDERER_DIR, entry[0]), (err, data) => {
      if (err) {
        res.writeHead(500).end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': entry[1],
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  }

  function listenOn(port) {
    return new Promise((resolve, reject) => {
      const server = http.createServer(handleRequest);
      server.once('error', reject);
      server.listen(port, 'localhost', () => resolve(server));
    });
  }

  async function startServer() {
    const saved = readConfig().port;
    const order = saved ? [saved, ...PORTS.filter((p) => p !== saved)] : PORTS;
    for (const port of order) {
      try {
        serverPort = port;
        await listenOn(port);
        if (saved !== port) writeConfig({ port });
        return port;
      } catch {
        // porta ocupada — tenta a próxima
      }
    }
    throw new Error('Nenhuma porta local livre para abrir o programa.');
  }

  // ── Janela e bandeja ──────────────────────────────────────────
  function createWindow() {
    mainWindow = new BrowserWindow({
      width: 580,
      height: 760,
      show: false,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      title: 'Fechamento do Dia',
      icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });

    mainWindow.loadURL(`http://localhost:${serverPort}/`);

    mainWindow.once('ready-to-show', () => {
      if (!startedHidden) mainWindow.show();
    });

    // Nada abre dentro do programa; link externo vai para o navegador.
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    mainWindow.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith(`http://localhost:${serverPort}/`)) e.preventDefault();
    });

    // Fechar a janela NÃO encerra o programa: ele precisa estar vivo às 18h.
    // Encerrar de verdade é pela bandeja ou pelo botão "Sair do programa".
    mainWindow.on('close', (e) => {
      if (quitting) return;
      e.preventDefault();
      mainWindow.hide();
      const cfg = readConfig();
      if (!cfg.hideNoticeShown) {
        writeConfig({ hideNoticeShown: true });
        notify(
          'O fechamento continua ligado',
          `O programa fica na bandeja, perto do relógio, e salva a planilha sozinho às ${CLOSE_HOUR}h.`
        );
      }
    });

    mainWindow.on('closed', () => {
      mainWindow = null;
      rendererReady = false;
    });
  }

  function showWindow() {
    if (!mainWindow) createWindow();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }

  function createTray() {
    if (!fs.existsSync(ICON_PATH)) return;
    const image = nativeImage.createFromPath(ICON_PATH).resize({ width: 16, height: 16 });
    tray = new Tray(image);
    tray.setToolTip(`Fechamento Central Estoque — salva sozinho às ${CLOSE_HOUR}h`);
    tray.on('click', showWindow);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Abrir', click: showWindow },
        { label: 'Salvar o fechamento agora', click: () => runClosing(dayKey(new Date()), { manual: true }) },
        { label: 'Salvar o backup completo agora', click: () => runFullBackup({ manual: true, force: true }) },
        { label: 'Abrir pasta dos fechamentos', click: openFolder },
        { type: 'separator' },
        { label: 'Sair do programa', click: () => { quitting = true; app.quit(); } }
      ])
    );
  }

  function notify(title, body, onClick) {
    if (!Notification.isSupported()) return;
    const n = new Notification({
      title,
      body,
      icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined
    });
    if (onClick) n.on('click', onClick);
    n.show();
  }

  async function openFolder() {
    const target = lastSavedFolder || currentFolder();
    if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
    await shell.openPath(target);
  }

  // ── O fechamento ──────────────────────────────────────────────
  // A tela lê o banco (é lá que está a sessão do Firebase); este processo
  // monta a planilha e grava no disco. Um caminho só para o automático das 18h,
  // para a recuperação de dia perdido e para o botão "Salvar agora".
  function askRenderer(payload, timeoutMs) {
    return new Promise((resolve) => {
      if (!mainWindow || !rendererReady) {
        resolve({ ok: false, reason: 'not-ready', error: 'O programa ainda está abrindo.' });
        return;
      }
      const id = crypto.randomBytes(8).toString('hex');
      const timer = setTimeout(() => {
        pendingRuns.delete(id);
        resolve({ ok: false, error: 'O banco demorou demais para responder. Verifique a internet.' });
      }, timeoutMs);
      pendingRuns.set(id, { resolve, timer });
      mainWindow.webContents.send('closing:collect', { id, ...payload });
    });
  }

  function formatDayLabel(key) {
    const [y, m, d] = key.split('-');
    return `${d}/${m}/${y}`;
  }

  function brl(v) {
    return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  async function runClosing(day, opts = {}) {
    if (runInFlight) return { ok: false, error: 'Já existe um fechamento sendo salvo.' };
    runInFlight = day;
    try {
      if (!mainWindow) createWindow();
      const collected = await askRenderer({ day, catchUp: !!opts.catchUp }, 5 * 60 * 1000);

      if (!collected.ok) {
        if (collected.reason === 'login') {
          if (!opts.catchUp) {
            notify(
              'Entre no programa para salvar o fechamento',
              'O fechamento de hoje não foi salvo porque o programa está sem login. Toque aqui para entrar.',
              showWindow
            );
            showWindow();
          }
        } else if (!opts.manual) {
          notify(
            `Fechamento de ${formatDayLabel(day)} não foi salvo`,
            `${collected.error || 'Erro ao ler o banco.'} Vou tentar de novo em ${RETRY_MINUTES} minutos.`
          );
        }
        nextRetryAt = Date.now() + RETRY_MINUTES * 60000;
        return collected;
      }

      // Dia recuperado sem movimento nenhum (domingo, feriado): marca como
      // fechado e não cria uma planilha vazia.
      if (collected.skipped) {
        markClosed(day);
        return { ok: true, skipped: true, day };
      }

      const result = await writeClosing({ baseFolder: currentFolder(), data: collected.data });
      lastSavedFolder = result.folder;
      markClosed(day);
      nextRetryAt = 0;

      // Backup completo semanal na esteira do fechamento que acabou de
      // salvar: é o momento em que o programa já leu o banco e está acordado.
      // Em silêncio aqui — quem fala é a notificação do fechamento, com o
      // resultado embutido; falhar aqui nunca derruba o fechamento já salvo.
      let fullNote = '';
      if (fullBackupDue()) {
        const full = await runFullBackup({ quiet: true, force: true });
        fullNote = full.ok
          ? ` Backup completo da semana salvo: ${full.counts.suppliers || 0} fornecedor(es), ${full.counts.customers || 0} cliente(s), ${full.counts.stock || 0} produto(s).`
          : ` ATENÇÃO: o backup completo da semana não foi salvo (${full.error || 'erro desconhecido'}).`;
      }

      const s = result.stats;
      notify(
        `Fechamento de ${formatDayLabel(day)} salvo`,
        (s.lockedFallback
          ? 'A planilha do dia estava aberta no Excel, então salvei uma cópia com o horário no nome. '
          : '') +
          `${s.sales} venda(s) · ${brl(s.salesValue)}` +
          (s.monthSales ? ` · mês: ${s.monthSales} venda(s) · ${brl(s.monthSalesValue)}` : '') +
          (s.monthError ? ' · ATENÇÃO: vendas do mês não baixadas' : '') +
          (s.pending ? ` · ${s.pending} baixa(s) esperando aprovação` : '') +
          (s.divergences ? ` · ATENÇÃO: ${s.divergences} divergência(s) de saldo` : '') +
          (s.partiesError ? ' · ATENÇÃO: fornecedores/clientes não baixados — falta publicar as regras do banco' : '') +
          fullNote +
          '. Toque para abrir a pasta.',
        () => shell.openPath(result.folder)
      );
      sendState();
      return { ok: true, day, folder: result.folder, file: result.file, stats: s };
    } catch (err) {
      console.error('[Fechamento] Falha ao salvar:', err);
      // Quase sempre é pasta de rede fora do ar, pen drive removido ou
      // permissão negada — o texto do sistema é o que ajuda.
      const error = (err && err.message) || 'Erro desconhecido ao gravar a planilha.';
      if (!opts.manual) {
        notify(`Fechamento de ${formatDayLabel(day)} não foi salvo`, error);
      }
      nextRetryAt = Date.now() + RETRY_MINUTES * 60000;
      return { ok: false, error };
    } finally {
      runInFlight = null;
    }
  }

  function markClosed(day) {
    const cfg = readConfig();
    if (!cfg.lastClosedDay || day > cfg.lastClosedDay) writeConfig({ lastClosedDay: day });
  }

  // ── Backup completo automático (a cada 7 dias) ──────────────────
  // Vence pelo relógio, não pelo calendário: 7×24h desde a última cópia
  // BEM-SUCEDIDA (a marca só anda quando o arquivo foi gravado — falha não
  // finge que salvou). Quem dispara é um fechamento salvo: ou o das 18h, ou
  // a recuperação de dia perdido, ou o botão Salvar agora. Falha do backup
  // NUNCA derruba o fechamento, que já foi gravado e é a cópia do dia.
  function fullBackupDue() {
    const raw = readConfig().lastFullBackupAt;
    const last = raw ? new Date(raw).getTime() : NaN;
    if (!last || Number.isNaN(last)) return true;
    return Date.now() - last >= FULL_BACKUP_DAYS * 86400000 - 60 * 60000; // 1h de folga
  }

  async function runFullBackup(opts = {}) {
    if (fullInFlight) return { ok: false, error: 'Já existe um backup completo sendo baixado.' };
    if (!opts.force && !opts.manual && !fullBackupDue()) return { ok: true, skipped: true };
    fullInFlight = true;
    try {
      if (!mainWindow) createWindow();
      const collected = await askRenderer({ purpose: 'full-backup' }, 10 * 60 * 1000);
      if (!collected.ok) {
        const error = collected.error || 'Não consegui ler o banco para o backup completo.';
        if (!opts.quiet) {
          notify(
            'Backup completo não foi salvo',
            collected.reason === 'login'
              ? 'O programa está sem login. Toque aqui para entrar.'
              : `${error} Vou tentar de novo no próximo fechamento.`,
            collected.reason === 'login' ? showWindow : undefined
          );
        }
        return { ok: false, error };
      }

      const result = await writeFullBackup({ baseFolder: currentFolder(), data: collected.data });
      writeConfig({ lastFullBackupAt: new Date().toISOString() });
      const c = result.counts;
      const faltouNote = result.faltou && result.faltou.length
        ? ` Atenção: não veio ${result.faltou.join(', ')} (está escrito no arquivo).`
        : '';
      if (!opts.quiet) {
        notify(
          'Backup completo salvo',
          `${c.stock || 0} produto(s) · ${c.suppliers || 0} fornecedor(es) · ${c.customers || 0} cliente(s) ` +
          `em backup-completo/${result.fileName}.${faltouNote} Toque para abrir a pasta.`,
          () => shell.openPath(result.folder)
        );
      }
      sendState();
      return { ok: true, folder: result.folder, file: result.file, fileName: result.fileName, counts: c, faltou: result.faltou || [] };
    } catch (err) {
      console.error('[Fechamento] Falha no backup completo:', err);
      const error = (err && err.message) || 'Erro desconhecido ao gravar o backup completo.';
      if (!opts.quiet) notify('Backup completo não foi salvo', `${error} Vou tentar de novo no próximo fechamento.`);
      return { ok: false, error };
    } finally {
      fullInFlight = false;
    }
  }

  function sendState() {
    if (!mainWindow) return;
    const cfg = readConfig();
    mainWindow.webContents.send('state:changed', {
      lastClosedDay: cfg.lastClosedDay || null,
      lastFullBackupAt: cfg.lastFullBackupAt || null
    });
  }

  // ── IA local do assistente (Ollama + modelo) ────────────────────
  // O assistente do Estoque Unificado usa um modelo de linguagem que roda
  // no próprio computador. Instalar isso é trabalho de máquina, não da
  // pessoa: o programa baixa o Ollama, instala em silêncio, baixa o modelo
  // e libera a origem do sistema. Roda uma vez; depois é só conferir.
  const aiModel = () => readConfig().aiModel || localAi.DEFAULT_MODEL;
  const aiSetupWanted = () => readConfig().aiSetup !== false;

  // Vence uma vez; se falhou (sem internet, por exemplo), tenta de novo no
  // máximo 1 vez por dia — não a cada abertura do programa.
  function aiSetupDue() {
    const cfg = readConfig();
    if (cfg.aiSetupDone) return false;
    if (!cfg.aiSetupTriedAt) return true;
    const tried = new Date(cfg.aiSetupTriedAt).getTime();
    return !tried || Number.isNaN(tried) || Date.now() - tried > 24 * 60 * 60 * 1000;
  }

  function sendAiProgress(progress) {
    aiLastProgress = progress;
    if (mainWindow) mainWindow.webContents.send('ai:progress', progress);
  }

  async function runAiSetup(opts = {}) {
    if (aiInFlight) return aiInFlight;
    aiInFlight = (async () => {
      try {
        const result = await localAi.setupLocalAi({
          model: aiModel(),
          onProgress: sendAiProgress
        });
        writeConfig({
          aiSetupDone: true,
          aiSetupAt: new Date().toISOString(),
          aiModel: result.model,
          aiSetupLastError: ''
        });
        if (!opts.quiet) {
          notify('IA local pronta', 'O assistente do Estoque Unificado já pode conversar neste computador.');
        }
        return result;
      } catch (err) {
        const error = (err && err.message) || String(err);
        writeConfig({ aiSetupLastError: error, aiSetupTriedAt: new Date().toISOString() });
        sendAiProgress({ step: 'error', text: `A IA local não foi instalada: ${error}` });
        if (!opts.quiet) notify('IA local não foi instalada', `${error} Abra o programa e tente de novo.`);
        return { ok: false, error };
      } finally {
        aiInFlight = null;
      }
    })();
    return aiInFlight;
  }

  // Dias que passaram sem fechamento (computador desligado às 18h). Só olha
  // para trás a partir do último fechamento feito — na primeira instalação não
  // há passado para recuperar.
  function missedDays() {
    const cfg = readConfig();
    if (!cfg.lastClosedDay) return [];
    const today = dayKey(new Date());
    const out = [];
    const d = parseDay(cfg.lastClosedDay);
    d.setDate(d.getDate() + 1);
    while (dayKey(d) < today) {
      out.push(dayKey(d));
      d.setDate(d.getDate() + 1);
    }
    return out.slice(-MAX_CATCHUP_DAYS);
  }

  async function catchUp() {
    for (const day of missedDays()) {
      const r = await runClosing(day, { catchUp: true });
      if (!r.ok) break; // sem sessão ou sem rede: tenta de novo na próxima abertura
    }
  }

  // Confere de minuto em minuto em vez de marcar um horário único: um
  // setTimeout para as 18h não sobrevive ao computador dormir no meio do dia.
  function tick() {
    if (!rendererReady || runInFlight) return;
    const now = new Date();
    if (now.getHours() < CLOSE_HOUR) return;
    if (readConfig().lastClosedDay === dayKey(now)) return;
    if (Date.now() < nextRetryAt) return;
    runClosing(dayKey(now), {});
  }

  // ── Login Google pelo navegador ───────────────────────────────
  // O Google não deixa entrar numa janela de programa, só num navegador de
  // verdade. Então o programa abre o navegador numa página servida por ele
  // mesmo, a pessoa entra lá, e a página devolve para cá só o comprovante do
  // Google (idToken), amarrado a um código de uso único.
  ipcMain.handle('auth:google-start', async () => {
    if (pendingGoogle) {
      clearTimeout(pendingGoogle.timer);
      pendingGoogle.resolve(null);
      pendingGoogle = null;
    }
    const state = crypto.randomBytes(24).toString('hex');
    const tokenPromise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingGoogle = null;
        resolve(null);
      }, 5 * 60 * 1000);
      pendingGoogle = { state, resolve, timer };
    });
    await shell.openExternal(`http://localhost:${serverPort}/google.html?state=${state}`);
    const idToken = await tokenPromise;
    showWindow();
    return idToken
      ? { ok: true, idToken }
      : { ok: false, error: 'O login no navegador não foi concluído (tempo esgotado ou cancelado).' };
  });

  // ── IPC ───────────────────────────────────────────────────────
  ipcMain.handle('app:get-state', () => {
    const cfg = readConfig();
    return {
      folder: currentFolder(),
      lastClosedDay: cfg.lastClosedDay || null,
      lastFullBackupAt: cfg.lastFullBackupAt || null,
      closeHour: CLOSE_HOUR,
      version: app.getVersion(),
      autostart: autostartWanted()
    };
  });

  ipcMain.handle('folder:choose', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Onde salvar os fechamentos do dia?',
      defaultPath: currentFolder(),
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths || !result.filePaths[0]) return null;
    writeConfig({ backupFolder: result.filePaths[0] });
    return result.filePaths[0];
  });

  ipcMain.handle('folder:open', openFolder);

  ipcMain.handle('autostart:set', (_e, enabled) => {
    writeConfig({ autostart: !!enabled });
    applyAutostart();
    return autostartWanted();
  });

  ipcMain.handle('closing:run-now', () => runClosing(dayKey(new Date()), { manual: true }));
  ipcMain.handle('backup:run-now', () => runFullBackup({ manual: true, force: true }));

  // IA local: a tela pergunta o estado, manda instalar de novo e cancela.
  ipcMain.handle('ai:get-status', async () => {
    const cfg = readConfig();
    const status = await localAi.ollamaStatus();
    return {
      running: status.running,
      models: status.models,
      model: aiModel(),
      setupDone: !!cfg.aiSetupDone,
      setupWanted: aiSetupWanted(),
      lastError: cfg.aiSetupLastError || '',
      busy: !!aiInFlight,
      progress: aiLastProgress
    };
  });
  ipcMain.handle('ai:setup', () => runAiSetup({}));
  ipcMain.handle('ai:cancel', () => {
    localAi.cancelSetup();
    return true;
  });
  ipcMain.handle('ai:set-auto', (_e, enabled) => {
    writeConfig({ aiSetup: !!enabled });
    return aiSetupWanted();
  });

  ipcMain.on('closing:collected', (_e, msg) => {
    const waiting = msg && pendingRuns.get(msg.id);
    if (!waiting) return;
    pendingRuns.delete(msg.id);
    clearTimeout(waiting.timer);
    waiting.resolve(msg.result || { ok: false, error: 'Resposta vazia.' });
  });

  // A tela avisa quando terminou de conferir a sessão. Só a partir daí dá para
  // recuperar dia perdido e rodar o das 18h.
  ipcMain.on('renderer:ready', (_e, info) => {
    rendererReady = true;
    if (info && info.hasSession) {
      catchUp().then(tick);
    }
  });

  ipcMain.handle('app:quit', () => {
    quitting = true;
    app.quit();
  });

  // ── Ciclo de vida ─────────────────────────────────────────────
  app.on('second-instance', showWindow);

  app.on('before-quit', () => {
    quitting = true;
  });

  // Com a janela fechada o programa continua na bandeja.
  app.on('window-all-closed', () => {});

  app.whenReady().then(async () => {
    try {
      await startServer();
    } catch (err) {
      dialog.showErrorBox('Fechamento do Dia', `Não consegui abrir o programa: ${err.message}`);
      app.exit(1);
      return;
    }

    // ── Abrir com o Windows: reaplicado a CADA abertura ──────────────
    // A vontade da pessoa mora na configuração (`autostart`, ligado por
    // padrão) e é regravada no registro toda vez que o programa abre, apontando
    // para o executável que está rodando AGORA.
    //
    // ANTES era gravado uma vez só, na primeira abertura. O registro guarda o
    // caminho do .exe — e se a primeira abertura fosse de uma cópia que depois
    // muda de lugar (a pasta de build, uma instalação antiga), o Windows seguia
    // tentando abrir um arquivo que não existia mais. O fechamento das 18h
    // parava em silêncio, e instalar a versão nova por cima não consertava,
    // porque a "primeira abertura" já tinha passado.
    applyAutostart();

    createWindow();
    createTray();
    setInterval(tick, 60000);

    // IA local: uma vez, sozinha, com o programa já aberto (a janela mostra o
    // progresso). A espera de 10s deixa a primeira leitura do banco passar
    // antes de um download de ~1 GB começar.
    if (aiSetupWanted() && aiSetupDue()) {
      setTimeout(() => { runAiSetup({ quiet: false }); }, 10000);
    }
  });
}
