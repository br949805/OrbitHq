// ── ai-panel.js ───────────────────────────────────────────────
// Floating AI assistant — bottom-right FAB + chat window.
// Context modes: current note → all notes → no context.
// Task actions: AI can create, complete, and delete tasks via
// embedded [AI_ACTION:...] commands in its response.
// ──────────────────────────────────────────────────────────────

let _aiOpen        = false;
let _aiAbort       = null;
let _aiBuffer      = '';
let _aiCtxMode     = 'all';  // 'current' | 'all' | 'none'
let _aiPendingNote = null;       // { type, title, body } — waiting for user confirmation

// ── FAB visibility ───────────────────────────────────────────

function aiUpdateFabVisibility() {
  const fab = document.getElementById('ai-fab');
  if (!fab) return;
  const cfg = aiLoadConfig();
  if (cfg.active) {
    fab.classList.remove('hidden');
  } else {
    fab.classList.add('hidden');
    if (_aiOpen) aiPanelClose();
  }
}

// ── Open / Close / Toggle ────────────────────────────────────

function aiPanelToggle() {
  _aiOpen ? aiPanelClose() : aiPanelOpen();
}

function aiPanelOpen() {
  _aiOpen = true;
  document.getElementById('ai-chat').classList.add('open');
  document.getElementById('ai-fab').classList.add('active');
  _aiUpdateBadge();
  _aiUpdateContextBar();
  setTimeout(() => document.getElementById('ai-input').focus(), 50);
}

function aiPanelClose() {
  _aiOpen = false;
  document.getElementById('ai-chat').classList.remove('open');
  document.getElementById('ai-fab').classList.remove('active');
  if (_aiAbort) { _aiAbort.abort(); _aiAbort = null; }
}

function aiPanelClear() {
  document.getElementById('ai-messages').innerHTML = '';
  document.getElementById('ai-input').value = '';
  _aiPendingNote = null;
}

// ── Context cycling ──────────────────────────────────────────

const _AI_CTX_MODES = ['current', 'all', 'none'];
const _AI_CTX_LABELS = {
  current: 'Context: current note',
  all:     'Context: all notes',
  none:    'Context: none',
};

function aiCycleContext() {
  const idx = _AI_CTX_MODES.indexOf(_aiCtxMode);
  _aiCtxMode = _AI_CTX_MODES[(idx + 1) % _AI_CTX_MODES.length];
  _aiUpdateContextBar();
}

function _aiUpdateContextBar() {
  const lbl = document.getElementById('ai-context-label');
  if (lbl) lbl.textContent = _AI_CTX_LABELS[_aiCtxMode] || '';
}

function _aiUpdateBadge() {
  const badge = document.getElementById('ai-provider-badge');
  if (badge) badge.textContent = aiGetProvider();
}

// ── Build note context string ────────────────────────────────

function _aiBuildContext() {
  if (_aiCtxMode === 'none') return '';

  if (_aiCtxMode === 'current') {
    const titleEl = document.getElementById('ed-title');
    const bodyEl  = document.getElementById('ed-content');
    if (!bodyEl || !bodyEl.closest('#ed-wrap.vis, #ed-wrap')) return '';
    const title = titleEl?.value?.trim() || '';
    const body  = bodyEl.innerText?.trim() || '';
    if (!title && !body) return '';
    return (title ? '# ' + title + '\n\n' : '') + body;
  }

  // 'all' — concatenate every note title + plain-text content
  if (typeof S === 'undefined' || !S.notes) return '';
  const parts = S.notes.slice(0, 60).map(n => {
    const title   = n.title?.trim() || 'Untitled';
    const bodyDiv = document.createElement('div');
    bodyDiv.innerHTML = n.content || '';
    const body = bodyDiv.innerText?.trim() || '';
    return '## ' + title + (body ? '\n' + body : '');
  });
  return parts.join('\n\n---\n\n');
}

// ── Build task context + system instructions ─────────────────

function _aiBuildTaskSystem() {
  if (typeof S === 'undefined' || !S.tasks) return '';

  const today = todayISO();  // e.g. 2026-06-06

  const active = S.tasks.filter(t => !t.completedAt);
  const taskLines = active.slice(0, 100).map(t => {
    const due = t.due ? ` due:${t.due}` : '';
    return `TASK_ID=${t.id} "${t.title}"${due}`;
  });

  const taskList = taskLines.length
    ? 'Open tasks:\n' + taskLines.join('\n')
    : 'No open tasks.';

  return `## Task & Note Management

Today's date is ${today}.

### Tasks
You can create, complete, or delete tasks by outputting special action lines.
Output each action on its own line, exactly as shown:

CREATE: <task title> | <due date as YYYY-MM-DD or blank>
COMPLETE: <task id>
DELETE: <task id>

Examples (today is ${today}):
CREATE: Buy groceries | ${_aiOffsetDate(today, 4)}
CREATE: Call dentist |
COMPLETE: abc123xyz
DELETE: abc123xyz

Important:
- Always use YYYY-MM-DD format for dates. Compute the actual date from today (${today}).
- Use COMPLETE or DELETE only with exact task IDs from the list below.
- You may include multiple action lines in one response.
- Do not explain or repeat the action lines — just output them naturally alongside your reply.

${taskList}

### Notes
You can create a new note using this exact block format:

CREATE_NOTE: <type> | <title>
CONTENT:
<note body — plain text, use ## for headings, - for bullets>
END_NOTE

Available types: note, meeting, idea, plan, snippet, scratchpad

Example:
CREATE_NOTE: meeting | Q3 Planning Session
CONTENT:
## Agenda
- Review Q2 results
- Set Q3 priorities
- Assign owners

## Discussion

## Decisions Made

## Action Items
END_NOTE

Rules:
- Only propose a note when the user explicitly asks for one, or asks you to brainstorm/draft structured content.
- When the user asks to revise or update a draft, output a new CREATE_NOTE block with the full updated content.
- One CREATE_NOTE block per response.
- Write meaningful content in the body — don't leave it empty.
- The block must start with CREATE_NOTE: on its own line and end with END_NOTE on its own line.
- The user will confirm before the note is actually saved — you are proposing, not creating.`;
}

function _aiOffsetDate(isoDate, days) {
  const d = new Date(isoDate + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

// ── Action parser + executor ─────────────────────────────────

// Single-line task actions
const _AI_ACTION_LINE_RE = /^[\s`*_]*(?:##\s*)?(CREATE|COMPLETE|DELETE)\s*:\s*(.+?)\s*[`*_]*$/im;

// Multi-line note block — tolerates:
//   - dash or pipe separator between type and title
//   - optional text after CONTENT:
//   - leading whitespace/backticks before END_NOTE
//   - entire block wrapped in a markdown code fence
const _AI_NOTE_BLOCK_RE = /CREATE_NOTE\s*:\s*(\w+)\s*[|–\-]\s*(.+?)\s*\n(?:CONTENT[:\s]*\n)?([\s\S]*?)(?:^|\n)[\s`]*END_NOTE/im;

function _aiParseActions(text) {
  const actions = [];
  for (const line of text.split('\n')) {
    const m = line.match(_AI_ACTION_LINE_RE);
    if (!m) continue;
    const verb = m[1].toUpperCase();
    const rest = m[2].trim();
    if (verb === 'CREATE') {
      const parts = rest.split('|');
      actions.push({ verb, title: parts[0].trim(), due: (parts[1] || '').trim() || null });
    } else {
      actions.push({ verb, id: rest.replace(/^["']|["']$/g, '').trim() });
    }
  }
  return actions;
}

function _aiParseNoteBlock(text) {
  // Strip markdown code fences llama sometimes wraps around the block
  const cleaned = text.replace(/^```[a-z]*\n?/gim, '').replace(/^```$/gim, '');
  const m = cleaned.match(_AI_NOTE_BLOCK_RE);
  if (!m) {
    // Log raw output so we can diagnose format drift
    if (/CREATE_NOTE/i.test(text)) console.debug('[AI] CREATE_NOTE found but regex failed. Raw:\n', text);
    return null;
  }
  return { type: m[1].toLowerCase().trim(), title: m[2].trim(), body: m[3].trim() };
}

function _aiStripActions(text) {
  return text
    .replace(/^```[a-z]*\n?/gim, '').replace(/^```$/gim, '')
    .replace(_AI_NOTE_BLOCK_RE, '')
    .split('\n')
    .filter(line => !line.match(_AI_ACTION_LINE_RE))
    .join('\n')
    .trim();
}

// Convert AI plain-text body to the HTML format OrbitHq notes use
function _aiBodyToHtml(body) {
  const validTypes = new Set(['note','meeting','idea','plan','snippet','scratchpad']);
  const lines = body.split('\n');
  let html = '';
  for (const line of lines) {
    const l = line.trimEnd();
    if (/^###\s+/.test(l))      html += '<h3>' + _escHtml(l.replace(/^###\s+/, '')) + '</h3>';
    else if (/^##\s+/.test(l))  html += '<h2>' + _escHtml(l.replace(/^##\s+/, '')) + '</h2>';
    else if (/^#\s+/.test(l))   html += '<h2>' + _escHtml(l.replace(/^#\s+/,  '')) + '</h2>';
    else if (/^[-*]\s+/.test(l))html += '<li>'  + _escHtml(l.replace(/^[-*]\s+/, '')) + '</li>';
    else if (l === '')           html += '<p></p>';
    else                         html += '<p>'   + _escHtml(l) + '</p>';
  }
  // Wrap consecutive <li> in <ul>
  html = html.replace(/(<li>.*?<\/li>)+/gs, m => '<ul>' + m + '</ul>');
  return html;
}

function _aiExecuteActions(text) {
  // Note block — show preview, don't save yet
  const noteDef = _aiParseNoteBlock(text);
  if (noteDef) {
    const validTypes = new Set(['note','meeting','idea','plan','snippet','scratchpad']);
    noteDef.type = validTypes.has(noteDef.type) ? noteDef.type : 'note';
    _aiPendingNote = noteDef;
    _aiShowNotePreview(noteDef);
  }

  // Task actions execute immediately (no confirmation needed for tasks)
  const actions = _aiParseActions(text);
  actions.forEach(action => {
    if (action.verb === 'CREATE') {
      const title = action.title;
      const due   = _aiNormalizeDate(action.due);
      if (!title) return;
      S.tasks.unshift({ id: uid(), title, due, recur: null, noteId: null, subtasks: [], createdAt: nowMs(), completedAt: null });
      save();
      if (typeof renderTasks === 'function') renderTasks();
      _aiShowActionCard('✅ Task created', title + (due ? ' · ' + due : ''));

    } else if (action.verb === 'COMPLETE') {
      const t = S.tasks.find(x => x.id === action.id);
      if (!t) return;
      t.completedAt = nowMs();
      save();
      if (typeof renderTasks === 'function') renderTasks();
      _aiShowActionCard('✔ Task completed', t.title);

    } else if (action.verb === 'DELETE') {
      const t = S.tasks.find(x => x.id === action.id);
      if (!t) return;
      S.tasks = S.tasks.filter(x => x.id !== action.id);
      save();
      if (typeof renderTasks === 'function') renderTasks();
      _aiShowActionCard('🗑 Task deleted', t.title);
    }
  });
}

// ── Note preview (pending confirmation) ─────────────────────

const _AI_NOTE_ICONS = { note:'○', meeting:'◉', idea:'◎', plan:'▦', snippet:'⌨', scratchpad:'✦' };

function _aiShowNotePreview(noteDef) {
  const msgs = document.getElementById('ai-messages');

  // Replace existing preview card if one is already showing
  const existing = document.getElementById('ai-note-preview');
  if (existing) existing.remove();

  const card = document.createElement('div');
  card.id = 'ai-note-preview';
  card.className = 'ai-note-preview';

  const icon    = _AI_NOTE_ICONS[noteDef.type] || '○';
  const bodyHtml = _aiBodyToHtml(noteDef.body);

  card.innerHTML =
    '<div class="ai-note-preview-hdr">'
    +   '<span class="ai-note-preview-icon">' + icon + '</span>'
    +   '<span class="ai-note-preview-title">' + _escHtml(noteDef.title) + '</span>'
    +   '<span class="ai-note-preview-type">' + noteDef.type + '</span>'
    + '</div>'
    + '<div class="ai-note-preview-body">' + bodyHtml + '</div>'
    + '<div class="ai-note-preview-footer">'
    +   '<span class="ai-note-preview-hint">Iterate in chat or confirm below</span>'
    +   '<div class="ai-note-preview-btns">'
    +     '<button class="ai-note-btn-discard" onclick="aiDiscardNote()">Discard</button>'
    +     '<button class="ai-note-btn-create" onclick="aiCommitNote()">Create Note</button>'
    +   '</div>'
    + '</div>';

  msgs.appendChild(card);
  msgs.scrollTop = msgs.scrollHeight;
}

function aiCommitNote() {
  if (!_aiPendingNote) return;
  const { type, title, body } = _aiPendingNote;
  const content = _aiBodyToHtml(body);

  const note = { id: uid(), type, title, content,
                 metadata: defaultMeta(type), folderId: null,
                 pinned: false, createdAt: nowMs(), updatedAt: nowMs() };
  S.notes.unshift(note);
  save();
  if (typeof renderNotesList === 'function') renderNotesList();
  if (typeof updateNoteBadges === 'function') updateNoteBadges();

  // Replace preview card with a compact confirmation
  const preview = document.getElementById('ai-note-preview');
  if (preview) {
    const card = document.createElement('div');
    card.className = 'ai-action-card';
    card.innerHTML = '<span class="ai-action-label">📄 Note created</span>'
      + '<span class="ai-action-detail">' + _escHtml(title) + '</span>'
      + '<button class="ai-action-open" onclick="openNote(\'' + note.id + '\');aiPanelClose()">Open →</button>';
    preview.replaceWith(card);
  }

  _aiPendingNote = null;
}

function aiDiscardNote() {
  const preview = document.getElementById('ai-note-preview');
  if (preview) {
    const card = document.createElement('div');
    card.className = 'ai-action-card';
    card.style.borderLeftColor = 'var(--text3, #6e7681)';
    card.innerHTML = '<span class="ai-action-label" style="color:var(--text3)">✕ Note discarded</span>';
    preview.replaceWith(card);
  }
  _aiPendingNote = null;
}

// Normalize a date string from the AI into YYYY-MM-DD, or null if unparseable.
// Handles: ISO dates, "tomorrow", "today", "next Monday", "in 3 days", "June 10", etc.
function _aiNormalizeDate(raw) {
  if (!raw) return null;
  raw = raw.trim();
  if (!raw || raw === '""' || raw === "''") return null;

  const today = new Date(todayISO() + 'T00:00:00');

  // Already ISO YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const d = new Date(raw + 'T00:00:00');
    return isNaN(d) ? null : raw;
  }

  const lower = raw.toLowerCase();

  if (lower === 'today')    return _fmtIso(today);
  if (lower === 'tomorrow') { today.setDate(today.getDate() + 1); return _fmtIso(today); }

  // "in N days" / "in N day"
  const inDays = lower.match(/^in\s+(\d+)\s+days?$/);
  if (inDays) { today.setDate(today.getDate() + parseInt(inDays[1])); return _fmtIso(today); }

  // "next Monday" / "next week" etc.
  const dayNames = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
  const nextDay = lower.match(/^next\s+(\w+)$/);
  if (nextDay) {
    if (nextDay[1] === 'week')  { today.setDate(today.getDate() + 7);  return _fmtIso(today); }
    if (nextDay[1] === 'month') { today.setMonth(today.getMonth() + 1); return _fmtIso(today); }
    const target = dayNames.indexOf(nextDay[1]);
    if (target >= 0) {
      const diff = (target - today.getDay() + 7) % 7 || 7;
      today.setDate(today.getDate() + diff);
      return _fmtIso(today);
    }
  }

  // "this Friday" etc.
  const thisDay = lower.match(/^this\s+(\w+)$/);
  if (thisDay) {
    const target = dayNames.indexOf(thisDay[1]);
    if (target >= 0) {
      const diff = (target - today.getDay() + 7) % 7;
      today.setDate(today.getDate() + (diff === 0 ? 7 : diff));
      return _fmtIso(today);
    }
  }

  // Try native Date parse as last resort (catches "June 10", "Jun 10 2026", etc.)
  const parsed = new Date(raw);
  if (!isNaN(parsed)) return _fmtIso(parsed);

  return null;  // give up — store no date rather than NaN
}

function _fmtIso(d) {
  return d.toISOString().slice(0, 10);
}

function _aiShowActionCard(label, detail) {
  const msgs = document.getElementById('ai-messages');
  const card = document.createElement('div');
  card.className = 'ai-action-card';
  card.innerHTML = '<span class="ai-action-label">' + _escHtml(label) + '</span>'
    + '<span class="ai-action-detail">' + _escHtml(detail) + '</span>';
  msgs.appendChild(card);
  msgs.scrollTop = msgs.scrollHeight;
}

// ── Send / Stream ────────────────────────────────────────────

function aiPanelKeydown(e) {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); aiPanelSend(); }
  if (e.key === 'Escape') aiPanelClose();
}

async function aiPanelSend() {
  const inp    = document.getElementById('ai-input');
  const prompt = inp.value.trim();
  if (!prompt) return;

  const cfg = aiLoadConfig();
  if (!cfg.active) {
    _aiAppendMsg('assistant', '⚠ No AI provider configured. Click ⚙ to set one up.');
    return;
  }

  inp.value = '';
  inp.style.height = '';
  _aiAppendMsg('user', prompt);

  const context     = _aiBuildContext().slice(0, 8000);
  let systemExtra = _aiBuildTaskSystem();
  if (_aiPendingNote) {
    systemExtra += '\n\n## Current Note Draft (awaiting user confirmation)\n'
      + 'The user is iterating on this draft. When they ask to change it, output a new CREATE_NOTE block with the full updated content.\n\n'
      + 'CREATE_NOTE: ' + _aiPendingNote.type + ' | ' + _aiPendingNote.title + '\n'
      + 'CONTENT:\n' + _aiPendingNote.body + '\nEND_NOTE';
  }

  _aiBuffer = '';
  const msgEl = _aiAppendMsg('assistant', '');
  const dots  = _aiAddThinking(msgEl);

  if (_aiAbort) _aiAbort.abort();
  _aiAbort = new AbortController();

  const sendBtn = document.getElementById('ai-send');
  sendBtn.textContent = '■';
  sendBtn.onclick = () => { if (_aiAbort) { _aiAbort.abort(); _aiAbort = null; } };

  let first = true;
  try {
    await aiComplete({
      prompt,
      context,
      systemExtra,
      signal: _aiAbort.signal,
      onChunk(chunk) {
        if (first) { dots.remove(); msgEl.innerHTML = ''; first = false; }
        _aiBuffer += chunk;
        // Render display text without action tags while streaming
        msgEl.innerHTML = _aiRenderMd(_aiStripActions(_aiBuffer));
        document.getElementById('ai-messages').scrollTop = 99999;
      },
    });
    // After stream completes, execute any embedded actions
    _aiExecuteActions(_aiBuffer);
  } catch (e) {
    if (e.name !== 'AbortError') {
      if (first) dots.remove();
      msgEl.innerHTML = '<span style="color:var(--red)">⚠ ' + _escHtml(e.message) + '</span>';
    }
  } finally {
    _aiAbort = null;
    sendBtn.textContent = '↑';
    sendBtn.onclick = aiPanelSend;
  }
}

// ── Rendering helpers ────────────────────────────────────────

function _aiAppendMsg(role, text) {
  const msgs = document.getElementById('ai-messages');
  const div  = document.createElement('div');
  div.className = 'ai-msg ai-msg-' + role;
  if (text) div.innerHTML = _escHtml(text).replace(/\n/g, '<br>');
  msgs.appendChild(div);
  msgs.scrollTop = msgs.scrollHeight;
  return div;
}

function _aiAddThinking(el) {
  const d = document.createElement('span');
  d.className = 'ai-thinking';
  d.textContent = '●●●';
  el.appendChild(d);
  document.getElementById('ai-messages').scrollTop = 99999;
  return d;
}

function _aiRenderMd(text) {
  return _escHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\n/g, '<br>');
}

function _escHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Close chat when clicking outside
document.addEventListener('click', e => {
  if (!_aiOpen) return;
  const chat = document.getElementById('ai-chat');
  const fab  = document.getElementById('ai-fab');
  if (!chat?.contains(e.target) && !fab?.contains(e.target)) {
    aiPanelClose();
  }
});

// Hide FAB on load if no provider is configured
document.addEventListener('DOMContentLoaded', aiUpdateFabVisibility);
