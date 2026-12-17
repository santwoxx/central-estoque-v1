const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawn, execFile } = require('child_process');

// ─────────────────────────────────────────────────────────────────
// IA LOCAL DO ASSISTENTE — instalação automática junto com o Fechamento
//
// O assistente do Estoque Unificado (aba Assistente IA) responde vendas,
// estoque e planilhas sozinho, mas a CONVERSA LIVRE usa um modelo de
// linguagem que roda no próprio computador. Este módulo deixa essa IA
// pronta sem ninguém precisar instalar nada à mão:
//
//   1. confere se o Ollama já está no ar (localhost:11434);
//   2. se não estiver, baixa o instalador oficial (ollama.com) e instala
//      em silêncio (instalação por usuário, sem senha de administrador);
//   3. baixa o modelo padrão com `ollama pull`;
//   4. libera a origem do sistema no Ollama (OLLAMA_ORIGINS), senão o
//      navegador recusa a conversa por CORS.
//
// Tudo roda na máquina da pessoa: nenhum dado da loja sai daqui. O
// download é grande (o modelo tem ~1,3 GB), por isso ele mostra o
// progresso na tela e pode ser cancelado.
//
// Este arquivo é Node puro (sem Electron): dá para testar com `node`.
// ─────────────────────────────────────────────────────────────────

const OLLAMA_URL = 'http://localhost:11434';
const OLLAMA_DOWNLOAD_URL = 'https://ollama.com/download/OllamaSetup.exe';
// Modelo pequeno o bastante para rodar em computador de loja e bom o
// bastante em português. Pode ser trocado na configuração.
const DEFAULT_MODEL = 'llama3.2:1b';

// ── Onde o Ollama pode estar ─────────────────────────────────────
function ollamaCandidates(env = process.env) {
  const out = [];
  if (env.OLLAMA_EXE) out.push(env.OLLAMA_EXE);
  if (env.LOCALAPPDATA) out.push(path.join(env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe'));
  if (env.ProgramFiles) out.push(path.join(env.ProgramFiles, 'Ollama', 'ollama.exe'));
  if (env['ProgramFiles(x86)']) out.push(path.join(env['ProgramFiles(x86)'], 'Ollama', 'ollama.exe'));
  return out;
}

function findOllamaExe(env = process.env, exists = fs.existsSync) {
  for (const candidate of ollamaCandidates(env)) {
    try {
      if (candidate && exists(candidate)) return candidate;
    } catch {
      // caminho inválido: tenta o próximo
    }
  }
  return null;
}

// ── O Ollama está no ar? ─────────────────────────────────────────
function httpJson(url, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new Error(`Resposta ${res.statusCode}`));
          return;
        }
        try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('O Ollama não respondeu a tempo.')));
    req.on('error', reject);
  });
}

async function ollamaStatus(url = OLLAMA_URL) {
  try {
    const tags = await httpJson(`${url}/api/tags`);
    return {
      running: true,
      models: Array.isArray(tags.models) ? tags.models.map((m) => String(m && m.name || '')).filter(Boolean) : []
    };
  } catch {
    return { running: false, models: [] };
  }
}

// O modelo pedido já está baixado? "llama3.2:1b" casa com "llama3.2:1b" e
// "llama3.2:1b-..." (tag com sufixo); "llama3.2" casa com a tag "latest".
function hasModel(models, wanted) {
  const w = String(wanted || '').toLowerCase();
  if (!w) return false;
  return (models || []).some((name) => {
    const n = String(name || '').toLowerCase();
    if (n === w) return true;
    if (!w.includes(':') && n === `${w}:latest`) return true;
    return n.startsWith(`${w}-`);
  });
}

// ── Download com progresso e redirecionamento ────────────────────
// Devolve { file, bytes }. Escreve num .part e só renomeia no fim: um
// download interrompido nunca vira um instalador pela metade.
function downloadFile(url, dest, { onProgress, timeoutMs = 0 } = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) {
      reject(new Error('Muitos redirecionamentos ao baixar o instalador.'));
      return;
    }
    const client = url.startsWith('https:') ? https : http;
    const req = client.get(url, { timeout: timeoutMs }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        downloadFile(next, dest, { onProgress, timeoutMs }, redirects + 1).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        res.resume();
        reject(new Error(`O servidor respondeu ${status} ao baixar a IA.`));
        return;
      }

      const total = Number(res.headers['content-length']) || 0;
      const part = `${dest}.part`;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const file = fs.createWriteStream(part);
      let bytes = 0;
      let lastSent = 0;

      res.on('data', (chunk) => {
        bytes += chunk.length;
        const now = Date.now();
        // Avisa a tela no máximo 4 vezes por segundo: progresso não é log.
        if (onProgress && (now - lastSent > 250 || bytes === total)) {
          lastSent = now;
          onProgress({ bytes, total, percent: total ? Math.min(100, Math.round((bytes / total) * 100)) : 0 });
        }
      });
      res.on('error', (err) => {
        file.destroy();
        reject(err);
      });
      res.pipe(file);
      file.on('error', reject);
      file.on('finish', () => {
        file.close(() => {
          try {
            fs.renameSync(part, dest);
            resolve({ file: dest, bytes });
          } catch (err) {
            reject(err);
          }
        });
      });
    });
    // Guardado para o botão Cancelar conseguir interromper o download no meio.
    currentRequest = req;
    req.on('timeout', () => req.destroy(new Error('O download da IA demorou demais para responder.')));
    req.on('error', (err) => {
      if (currentRequest === req) currentRequest = null;
      reject(err);
    });
    req.on('close', () => {
      if (currentRequest === req) currentRequest = null;
    });
  });
}

// ── Rodar um programa e acompanhar a saída ───────────────────────
// O `ollama pull` escreve o progresso com \r na mesma linha: por isso a
// saída é quebrada em \r e \n, e não só em \n.
function runProcess(command, args, { onLine, env, timeoutMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      env: { ...process.env, ...(env || {}) },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const job = { child };
    currentJob = job;

    let output = '';
    let buffer = '';
    const flush = (chunk) => {
      output += chunk;
      buffer += chunk;
      const parts = buffer.split(/[\r\n]+/);
      buffer = parts.pop() || '';
      for (const line of parts) {
        const trimmed = line.trim();
        if (trimmed && onLine) onLine(trimmed);
      }
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', flush);
    child.stderr.on('data', flush);

    let timer = null;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try { child.kill(); } catch { /* já terminou */ }
        reject(new Error('A operação demorou demais.'));
      }, timeoutMs);
    }

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (buffer.trim() && onLine) onLine(buffer.trim());
      if (currentJob === job) currentJob = null;
      if (code === 0) resolve({ code, output });
      else reject(new Error(`O programa terminou com código ${code}. ${output.slice(-400)}`));
    });
  });
}

// ── Cancelamento ────────────────────────────────────────────────
let currentJob = null;
let currentRequest = null;
let cancelled = false;

function cancelSetup() {
  cancelled = true;
  if (currentJob && currentJob.child) {
    try { currentJob.child.kill(); } catch { /* já terminou */ }
  }
  if (currentRequest) {
    try { currentRequest.destroy(new Error('Cancelado.')); } catch { /* já terminou */ }
    currentRequest = null;
  }
}

// ── Instalar o Ollama ───────────────────────────────────────────
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function installOllama(installerPath, onProgress) {
  onProgress?.({ step: 'install', text: 'Instalando a IA local… (o Windows pode pedir confirmação)' });
  // O instalador do Ollama é silencioso com os parâmetros do próprio formato.
  // Mandar os dois conjuntos (/VERYSILENT do Inno e /S do NSIS) é inofensivo:
  // cada formato ignora os parâmetros do outro.
  await runProcess(installerPath, ['/S', '/VERYSILENT', '/NORESTART', '/SUPPRESSMSGBOXES'], { timeoutMs: 10 * 60 * 1000 });
  // Os arquivos chegam alguns segundos depois do instalador terminar.
  for (let i = 0; i < 30; i++) {
    const exe = findOllamaExe();
    if (exe) return exe;
    await wait(2000);
  }
  throw new Error(
    'O instalador terminou, mas o Ollama não apareceu. Baixe de novo em ollama.com e instale à mão.'
  );
}

// Garante o servidor do Ollama no ar (sem janela).
async function ensureServe(exe, onProgress) {
  if ((await ollamaStatus()).running) return;
  onProgress?.({ step: 'serve', text: 'Ligando a IA local…' });
  const child = spawn(exe, ['serve'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, OLLAMA_ORIGINS: process.env.OLLAMA_ORIGINS || '*' }
  });
  child.unref();
  for (let i = 0; i < 30; i++) {
    await wait(1000);
    if ((await ollamaStatus()).running) return;
  }
  throw new Error('A IA local não ligou. Reinicie o computador e tente de novo.');
}

// ── Origem liberada (CORS) ──────────────────────────────────────
// O sistema aberto no navegador vem de outro endereço (Vercel). O Ollama
// só aceita pedidos das origens que ele conhece; sem isto, o assistente
// até acha a IA, mas o navegador recusa a conversa.
async function allowSystemOrigin() {
  if (process.env.OLLAMA_ORIGINS) return false;
  return new Promise((resolve) => {
    execFile('reg', ['query', 'HKCU\\Environment', '/v', 'OLLAMA_ORIGINS'], { windowsHide: true }, (err) => {
      if (!err) {
        resolve(false); // já configurado
        return;
      }
      execFile('setx', ['OLLAMA_ORIGINS', '*'], { windowsHide: true }, (setErr) => resolve(!setErr));
    });
  });
}

// ── A tarefa inteira ────────────────────────────────────────────
// onProgress recebe { step, text, percent?, bytes?, total? }.
// Devolve { ok, model, exe, already } ou lança erro com mensagem clara.
async function setupLocalAi({ model = DEFAULT_MODEL, onProgress, downloadUrl = OLLAMA_DOWNLOAD_URL, url = OLLAMA_URL } = {}) {
  cancelled = false;
  const status = await ollamaStatus(url);
  if (status.running && hasModel(status.models, model)) {
    onProgress?.({ step: 'done', text: `IA local pronta (${model}).` });
    return { ok: true, model, already: true };
  }

  let exe = findOllamaExe();
  if (!exe) {
    const dest = path.join(os.tmpdir(), 'OllamaSetup.exe');
    onProgress?.({ step: 'download', percent: 0, text: 'Baixando a IA local (instalador)…' });
    await downloadFile(downloadUrl, dest, {
      timeoutMs: 5 * 60 * 1000,
      onProgress: (p) =>
        onProgress?.({
          step: 'download',
          percent: p.percent,
          bytes: p.bytes,
          total: p.total,
          text: `Baixando a IA local… ${p.percent ? p.percent + '%' : Math.round(p.bytes / 1048576) + ' MB'}`
        })
    });
    if (cancelled) throw new Error('Cancelado.');
    exe = await installOllama(dest, onProgress);
    if (cancelled) throw new Error('Cancelado.');
  }

  await ensureServe(exe, onProgress);
  if (cancelled) throw new Error('Cancelado.');

  onProgress?.({ step: 'model', percent: 0, text: `Baixando o modelo ${model} (pode levar alguns minutos)…` });
  await runProcess(exe, ['pull', model], {
    env: { OLLAMA_ORIGINS: process.env.OLLAMA_ORIGINS || '*' },
    onLine: (line) => {
      // "pulling 8934d... 45% ▕...▏ 600 MB" → mostra a linha como veio
      onProgress?.({ step: 'model', text: line.length > 160 ? line.slice(0, 160) + '…' : line });
    },
    timeoutMs: 60 * 60 * 1000
  });

  const origins = await allowSystemOrigin();
  const final = await ollamaStatus(url);
  if (!hasModel(final.models, model)) {
    throw new Error('O modelo terminou de baixar, mas o Ollama não o listou. Tente de novo.');
  }

  onProgress?.({ step: 'done', text: `IA local pronta (${model}).` });
  return { ok: true, model, exe, already: false, origins };
}

module.exports = {
  DEFAULT_MODEL,
  OLLAMA_URL,
  OLLAMA_DOWNLOAD_URL,
  ollamaCandidates,
  findOllamaExe,
  ollamaStatus,
  hasModel,
  downloadFile,
  setupLocalAi,
  cancelSetup
};
