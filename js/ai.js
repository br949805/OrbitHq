// ── ai.js ─────────────────────────────────────────────────────
// Pluggable AI backend: Ollama (local), Claude, OpenAI, or any
// OpenAI-compatible endpoint.
//
// Config shape (localStorage key: orbithq-ai-config):
// {
//   active: 'ollama',          // currently selected provider
//   providers: {
//     ollama: { model, baseUrl, modelHistory },
//     claude: { model, apiKey, modelHistory },
//     openai: { model, apiKey, modelHistory },
//     custom: { model, baseUrl, apiKey, modelHistory },
//   }
// }
// Keys are obfuscated with btoa — not encryption, prevents casual shoulder-surfing.
// ──────────────────────────────────────────────────────────────

const AI_LS_KEY = 'orbithq-ai-config';

function _obfuscate(str) {
  return btoa(unescape(encodeURIComponent(str)));
}
function _deobfuscate(str) {
  try { return decodeURIComponent(escape(atob(str))); } catch { return ''; }
}

// ── Load / Save ──────────────────────────────────────────────

function aiLoadConfig() {
  try {
    const raw = localStorage.getItem(AI_LS_KEY);
    const cfg = raw ? JSON.parse(raw) : {};
    // Migrate old flat format → new per-provider format
    if (!cfg.providers && (cfg.provider || cfg.model || cfg.apiKey)) {
      const oldProvider = cfg.provider || 'ollama';
      const migrated = { active: oldProvider, providers: {} };
      migrated.providers[oldProvider] = {};
      if (cfg.model)   migrated.providers[oldProvider].model   = cfg.model;
      if (cfg.baseUrl) migrated.providers[oldProvider].baseUrl = cfg.baseUrl;
      if (cfg.apiKey)  migrated.providers[oldProvider].apiKey  = cfg.apiKey;
      return migrated;
    }
    if (!cfg.providers) cfg.providers = {};
    if (!cfg.active)    cfg.active    = 'ollama';
    return cfg;
  } catch { return { active: 'ollama', providers: {} }; }
}

function aiSaveConfig(cfg) {
  // cfg comes from aiLoadConfig() where keys are already obfuscated in storage.
  // Callers that set a NEW raw key mark it with _AI_RAW_KEY sentinel so we know
  // to obfuscate it here. Keys already stored (obfuscated) are written as-is.
  const toStore = { active: cfg.active, providers: {} };
  for (const [name, pcfg] of Object.entries(cfg.providers || {})) {
    toStore.providers[name] = { ...pcfg };
    if (toStore.providers[name]._rawKey) {
      toStore.providers[name].apiKey = _obfuscate(toStore.providers[name]._rawKey);
      delete toStore.providers[name]._rawKey;
    }
  }
  localStorage.setItem(AI_LS_KEY, JSON.stringify(toStore));
}

// ── Per-provider accessors ───────────────────────────────────

function aiGetProvider() {
  return aiLoadConfig().active || 'ollama';
}

function _aiGetProviderCfg(provider) {
  const cfg = aiLoadConfig();
  return cfg.providers?.[provider || cfg.active] || {};
}

function aiGetKey() {
  const raw = _aiGetProviderCfg().apiKey || '';
  return raw ? _deobfuscate(raw) : '';
}

function aiGetModel() {
  const provider = aiGetProvider();
  const pcfg     = _aiGetProviderCfg(provider);
  return pcfg.model || _defaultModel(provider);
}

function aiGetBaseUrl() {
  const provider = aiGetProvider();
  const pcfg     = _aiGetProviderCfg(provider);
  return pcfg.baseUrl || _defaultBaseUrl(provider);
}

function aiGetModelHistory(provider) {
  return _aiGetProviderCfg(provider).modelHistory || [];
}

// Add a model to a provider's history (max 10, most-recent first, deduped)
function aiRecordModel(provider, model) {
  if (!model) return;
  const cfg  = aiLoadConfig();
  if (!cfg.providers[provider]) cfg.providers[provider] = {};
  const hist = cfg.providers[provider].modelHistory || [];
  const deduped = [model, ...hist.filter(m => m !== model)].slice(0, 10);
  cfg.providers[provider].modelHistory = deduped;
  aiSaveConfig(cfg);
}

function _defaultModel(provider) {
  if (provider === 'claude')  return 'claude-haiku-4-5-20251001';
  if (provider === 'openai')  return 'gpt-4o-mini';
  return 'llama3.2';
}

function _defaultBaseUrl(provider) {
  if (provider === 'claude')  return 'https://api.anthropic.com';
  if (provider === 'openai')  return 'https://api.openai.com';
  if (provider === 'custom')  return 'http://localhost:11434/v1';
  return 'http://localhost:11434';
}

// ── Core completion ──────────────────────────────────────────

async function aiComplete({ prompt, context = '', systemExtra = '', onChunk, signal }) {
  const provider = aiGetProvider();
  if (provider === 'claude') {
    return _claudeComplete({ prompt, context, systemExtra, onChunk, signal });
  }
  return _openaiComplete({ prompt, context, systemExtra, onChunk, signal });
}

async function _openaiComplete({ prompt, context, systemExtra, onChunk, signal }) {
  const baseUrl  = aiGetBaseUrl();
  const model    = aiGetModel();
  const key      = aiGetKey();
  const provider = aiGetProvider();

  const sysParts = ['You are a helpful assistant embedded in OrbitHq, a personal notes and task manager.'];
  if (systemExtra) sysParts.push(systemExtra);
  if (context)     sysParts.push('Here is the note context:\n\n' + context);

  const messages = [
    { role: 'system', content: sysParts.join('\n\n') },
    { role: 'user',   content: prompt },
  ];

  const url = provider === 'ollama'
    ? baseUrl.replace(/\/$/, '') + '/api/chat'
    : baseUrl.replace(/\/$/, '') + '/v1/chat/completions';

  const headers = { 'Content-Type': 'application/json' };
  if (key) headers['Authorization'] = 'Bearer ' + key;

  const body = { model, messages, stream: true };
  if (provider === 'ollama') body.options = { num_predict: 4096 };

  const resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!resp.ok) throw new Error(`AI error ${resp.status}: ${await resp.text()}`);

  return _streamResponse(resp, provider === 'ollama' ? 'ollama-chat' : 'openai', onChunk);
}

async function _claudeComplete({ prompt, context, systemExtra, onChunk, signal }) {
  const key   = aiGetKey();
  const model = aiGetModel();
  if (!key) throw new Error('No Claude API key configured');

  const sysParts = ['You are a helpful assistant embedded in OrbitHq, a personal notes and task manager.'];
  if (systemExtra) sysParts.push(systemExtra);
  if (context)     sysParts.push('Here is the note context:\n\n' + context);

  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      system: sysParts.join('\n\n'),
      messages: [{ role: 'user', content: prompt }],
      stream: true,
    }),
    signal,
  });
  if (!resp.ok) throw new Error(`Claude error ${resp.status}: ${await resp.text()}`);

  return _streamResponse(resp, 'claude', onChunk);
}

async function _streamResponse(resp, format, onChunk) {
  const reader  = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();

    for (const line of lines) {
      const chunk = _parseLine(line, format);
      if (chunk) onChunk && onChunk(chunk);
    }
  }
  if (buf) {
    const chunk = _parseLine(buf, format);
    if (chunk) onChunk && onChunk(chunk);
  }
}

function _parseLine(line, format) {
  line = line.trim();
  if (!line) return null;

  if (format === 'ollama-chat') {
    try { const j = JSON.parse(line); return j.message?.content || null; }
    catch { return null; }
  }

  if (!line.startsWith('data:')) return null;
  const data = line.slice(5).trim();
  if (data === '[DONE]') return null;

  try {
    const j = JSON.parse(data);
    if (format === 'claude') return j.type === 'content_block_delta' ? j.delta?.text || null : null;
    return j.choices?.[0]?.delta?.content || null;
  } catch { return null; }
}

// ── Connection test ──────────────────────────────────────────

async function aiTestConnection() {
  try {
    await aiComplete({ prompt: 'Reply with exactly: OK', context: '', onChunk: () => {} });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
