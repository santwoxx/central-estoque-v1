// ─────────────────────────────────────────────────────────────────
// Modelo de linguagem LOCAL (opcional) do Assistente
//
// Conversa com o Ollama, que roda na própria máquina da pessoa
// (http://localhost:11434 por padrão). Não é obrigatório: o assistente
// embutido (utils/assistant.ts) responde sozinho. Quando o Ollama está no
// ar, ele cobre as perguntas livres, sempre recebendo os números já
// calculados como contexto.
//
// Nada sai do computador: o endereço é o localhost da própria máquina.
//
// Se o navegador recusar a conexão (CORS), o Ollama precisa ser aberto
// para a origem do sistema:
//   OLLAMA_ORIGINS=* ollama serve
// (no Windows, variável de ambiente OLLAMA_ORIGINS antes de abrir o Ollama).
// ─────────────────────────────────────────────────────────────────

export interface LocalModelConfig {
  url: string;
  model: string;
}

export interface LocalModelMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export const DEFAULT_LOCAL_MODEL_URL = "http://localhost:11434";

const cleanUrl = (url: string) => (url || DEFAULT_LOCAL_MODEL_URL).trim().replace(/\/+$/, "");

function friendlyFetchError(err: unknown): Error {
  if (err instanceof DOMException && err.name === "AbortError") {
    return new Error("o modelo local demorou demais para responder");
  }
  if (err instanceof TypeError) {
    return new Error(
      "não consegui falar com o Ollama — confira se ele está aberto e se a origem foi liberada (OLLAMA_ORIGINS)"
    );
  }
  return err instanceof Error ? err : new Error(String(err));
}

// Nomes dos modelos já baixados na máquina ("llama3.2:3b" etc.).
export async function listLocalModels(config: LocalModelConfig, timeoutMs = 8000): Promise<string[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${cleanUrl(config.url)}/api/tags`, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`O Ollama respondeu ${res.status}`);
    const json = await res.json();
    return Array.isArray(json?.models) ? json.models.map((m: any) => String(m?.name || "")).filter(Boolean) : [];
  } catch (err) {
    throw friendlyFetchError(err);
  } finally {
    clearTimeout(timer);
  }
}

// Uma resposta do modelo, sem streaming (o chat mostra o texto quando chega).
export async function chatWithLocalModel(
  config: LocalModelConfig,
  messages: LocalModelMessage[],
  timeoutMs = 120_000
): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${cleanUrl(config.url)}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: config.model, messages, stream: false }),
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error(`O Ollama respondeu ${res.status}`);
    const json = await res.json();
    const content = json?.message?.content;
    if (!content) throw new Error("o modelo local respondeu vazio");
    return String(content).trim();
  } catch (err) {
    throw friendlyFetchError(err);
  } finally {
    clearTimeout(timer);
  }
}
