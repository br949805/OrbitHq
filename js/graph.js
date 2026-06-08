// ── graph.js ───────────────────────────────────────────────────
// Force-directed connected-notes graph visualization.
// ──────────────────────────────────────────────────────────────

const GRAPH_COLORS = {
  scratchpad: '#888888',
  meeting:    '#4a9eff',
  snippet:    '#2dd4c4',
  idea:       '#f0a040',
  plan:       '#a855f7',
  note:       '#aaaaaa',
  contact:    '#22c55e',
  project:    '#ec4899',
};
const NODE_R   = 20;
const MAX_NODES = 80;
// Sim stops when total kinetic energy drops below this threshold
const ENERGY_THRESHOLD = 0.08;

let gNodes = [];
let gEdges = [];
let gHovered = null;
let gDragging = null;
let gAnimId = null;
let gLoopActive = false;
let gSimTick = 0;
let gSimRunning = true;
let gCanvas = null;
let gCtx = null;

// ── Zoom / Pan state ─────────────────────────────────────────
let gScale = 1;
let gOffX = 0;
let gOffY = 0;
let gPanning = false;
let gPanStart = null;  // { x, y, offX, offY }

// ── Type filter state ────────────────────────────────────────
let gHiddenTypes = new Set();

// ── Peek panel state ─────────────────────────────────────────
let gPeekedNode = null;

// ── ResizeObserver handle ────────────────────────────────────
let gResizeObs = null;

// ── Build ────────────────────────────────────────────────────

function buildGraph() {
  const activeId = S.activeNoteId;
  let notes = S.notes;

  // If too many notes, show neighborhood of active note (up to 2 hops) + fill remainder
  if (notes.length > MAX_NODES) {
    const linked = new Set();
    if (activeId) {
      linked.add(activeId);
      // 1-hop
      notes.forEach(n => {
        const content = n.content || '';
        if (content.includes(`data-note-id="${activeId}"`)) linked.add(n.id);
        if (n.id === activeId) {
          [...content.matchAll(/data-note-id="([^"]+)"/g)].forEach(m => linked.add(m[1]));
        }
      });
      // 2-hop
      const hop1 = [...linked];
      hop1.forEach(hid => {
        const hn = notes.find(n => n.id === hid); if (!hn) return;
        [...(hn.content || '').matchAll(/data-note-id="([^"]+)"/g)].forEach(m => linked.add(m[1]));
        notes.forEach(n => { if ((n.content || '').includes(`data-note-id="${hid}"`)) linked.add(n.id); });
      });
    }
    notes = notes.filter(n => linked.has(n.id)).slice(0, MAX_NODES);
    if (!notes.length) notes = S.notes.slice(0, MAX_NODES);
  }

  const idSet = new Set(notes.map(n => n.id));

  // Count edges per note for degree-scaled radius
  const degreeMap = new Map();
  notes.forEach(n => {
    if (!degreeMap.has(n.id)) degreeMap.set(n.id, 0);
    [...(n.content || '').matchAll(/data-note-id="([^"]+)"/g)].forEach(m => {
      if (!idSet.has(m[1])) return;
      degreeMap.set(n.id, (degreeMap.get(n.id) || 0) + 1);
      degreeMap.set(m[1], (degreeMap.get(m[1]) || 0) + 1);
    });
  });

  gNodes = notes.map(n => ({
    id: n.id,
    type: n.type,
    title: n.title || 'Untitled',
    x: 0, y: 0, vx: 0, vy: 0,
    active: n.id === activeId,
    degree: degreeMap.get(n.id) || 0,
  }));

  // Edges: wiki links (directed: track source for arrowheads)
  const seen = new Set();
  gEdges = [];
  notes.forEach(n => {
    [...(n.content || '').matchAll(/data-note-id="([^"]+)"/g)].forEach(m => {
      const tid = m[1];
      if (!idSet.has(tid)) return;
      const key = [n.id, tid].sort().join('|');
      // Record direction even if edge already exists (for arrows we track one direction)
      if (!seen.has(key)) {
        seen.add(key);
        gEdges.push({ s: n.id, t: tid, directed: true });
      }
    });
  });

  // Contact nodes
  const contacts = S.contacts || [];
  const mentionedContactIds = new Set();
  notes.forEach(n => {
    [...(n.content || '').matchAll(/data-contact-id="([^"]+)"/g)].forEach(m => mentionedContactIds.add(m[1]));
    if (n.type === 'meeting' && n.metadata?.attendeeIds) {
      n.metadata.attendeeIds.forEach(cid => mentionedContactIds.add(cid));
    }
  });
  mentionedContactIds.forEach(cid => {
    const c = contacts.find(x => x.id === cid); if (!c) return;
    const deg = gEdges.filter(e => e.s === cid || e.t === cid).length;
    gNodes.push({ id: cid, type: 'contact', title: c.name || 'Unnamed', x: 0, y: 0, vx: 0, vy: 0, active: false, degree: deg });
  });

  // Edges: @mentions + attendees → contacts
  notes.forEach(n => {
    [...(n.content || '').matchAll(/data-contact-id="([^"]+)"/g)].forEach(m => {
      const cid = m[1]; if (!mentionedContactIds.has(cid)) return;
      const key = [n.id, cid].sort().join('|');
      if (!seen.has(key)) { seen.add(key); gEdges.push({ s: n.id, t: cid, directed: false }); }
    });
    if (n.type === 'meeting' && n.metadata?.attendeeIds) {
      n.metadata.attendeeIds.forEach(cid => {
        if (!mentionedContactIds.has(cid)) return;
        const key = [n.id, cid].sort().join('|');
        if (!seen.has(key)) { seen.add(key); gEdges.push({ s: n.id, t: cid, directed: false }); }
      });
    }
  });

  // Project nodes
  const projects = S.projects || [];
  const mentionedProjectIds = new Set();
  notes.forEach(n => {
    if (n.metadata?.projectId) mentionedProjectIds.add(n.metadata.projectId);
    [...(n.content || '').matchAll(/data-project-id="([^"]+)"/g)].forEach(m => mentionedProjectIds.add(m[1]));
  });
  mentionedProjectIds.forEach(pid => {
    const p = projects.find(x => x.id === pid); if (!p) return;
    gNodes.push({ id: pid, type: 'project', title: p.name || 'Unnamed', color: p.color, x: 0, y: 0, vx: 0, vy: 0, active: false, degree: 0 });
  });

  // Edges: notes → projects
  notes.forEach(n => {
    if (n.metadata?.projectId && mentionedProjectIds.has(n.metadata.projectId)) {
      const key = [n.id, n.metadata.projectId].sort().join('|');
      if (!seen.has(key)) { seen.add(key); gEdges.push({ s: n.id, t: n.metadata.projectId, directed: false }); }
    }
    [...(n.content || '').matchAll(/data-project-id="([^"]+)"/g)].forEach(m => {
      const pid = m[1]; if (!mentionedProjectIds.has(pid)) return;
      const key = [n.id, pid].sort().join('|');
      if (!seen.has(key)) { seen.add(key); gEdges.push({ s: n.id, t: pid, directed: false }); }
    });
  });

  // Back-fill degree for contact/project nodes now that edges are complete
  gNodes.forEach(n => {
    if (n.type === 'contact' || n.type === 'project') {
      n.degree = gEdges.filter(e => e.s === n.id || e.t === n.id).length;
    }
  });

  gNodeMap = new Map(gNodes.map(n => [n.id, n]));
}

let gNodeMap = new Map();

function placeNodes() {
  if (!gCanvas) return;
  const cx = gCanvas.width / 2, cy = gCanvas.height / 2;
  const r = Math.min(cx, cy) * 0.65;
  gNodes.forEach((n, i) => {
    const angle = (i / gNodes.length) * Math.PI * 2;
    n.x = cx + r * Math.cos(angle);
    n.y = cy + r * Math.sin(angle);
    n.vx = 0; n.vy = 0;
  });
  const active = gNodes.find(n => n.active);
  if (active) { active.x = cx; active.y = cy; }
  gSimRunning = true;
}

// Radius scaled by degree (capped so it doesn't get enormous)
function nodeRadius(n) {
  const base = n.active ? NODE_R + 4 : NODE_R;
  const bonus = Math.min(n.degree || 0, 8) * 1.2;
  return base + bonus;
}

// ── Simulation ───────────────────────────────────────────────

function tickSim() {
  const repulsion = 4800;
  const springK   = 0.035;
  const springLen = 200;
  const gravity   = 0.006;
  const damping   = 0.80;
  const cx = gCanvas.width / 2, cy = gCanvas.height / 2;

  // Only simulate visible nodes so filters affect physics
  const simNodes = gNodes.filter(n => !gHiddenTypes.has(n.type));

  for (let i = 0; i < simNodes.length; i++) {
    for (let j = i + 1; j < simNodes.length; j++) {
      const a = simNodes[i], b = simNodes[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.1;
      const f = repulsion / (dist * dist);
      const fx = f * dx / dist, fy = f * dy / dist;
      a.vx -= fx; a.vy -= fy;
      b.vx += fx; b.vy += fy;
    }
  }

  gEdges.forEach(e => {
    const s = gNodeMap.get(e.s), t = gNodeMap.get(e.t);
    if (!s || !t) return;
    if (gHiddenTypes.has(s.type) || gHiddenTypes.has(t.type)) return;
    const dx = t.x - s.x, dy = t.y - s.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 0.1;
    const f = springK * (dist - springLen);
    const fx = f * dx / dist, fy = f * dy / dist;
    s.vx += fx; s.vy += fy;
    t.vx -= fx; t.vy -= fy;
  });

  let totalEnergy = 0;
  simNodes.forEach(n => {
    if (n === gDragging) return;
    n.vx += (cx - n.x) * gravity;
    n.vy += (cy - n.y) * gravity;
    n.vx *= damping; n.vy *= damping;
    n.x += n.vx; n.y += n.vy;
    n.x = Math.max(NODE_R + 2, Math.min(gCanvas.width  - NODE_R - 2, n.x));
    n.y = Math.max(NODE_R + 2, Math.min(gCanvas.height - NODE_R - 2, n.y));
    totalEnergy += n.vx * n.vx + n.vy * n.vy;
  });

  gSimTick++;
  // Stop sim when energy is negligible (but always run at least 60 ticks to settle)
  if (gSimTick > 60 && totalEnergy < ENERGY_THRESHOLD * simNodes.length) {
    gSimRunning = false;
  }
}

// ── Draw ─────────────────────────────────────────────────────

function drawGraph() {
  gLoopActive = false;
  if (!document.getElementById('graph-modal').classList.contains('open')) { gAnimId = null; return; }

  const ctx = gCtx, w = gCanvas.width, h = gCanvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#1a1a1a';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(gOffX, gOffY);
  ctx.scale(gScale, gScale);

  const visibleNodes = gNodes.filter(n => !gHiddenTypes.has(n.type));
  const visibleIds   = new Set(visibleNodes.map(n => n.id));

  // Compute connected set for orphan detection
  const connectedIds = new Set();
  gEdges.forEach(e => {
    if (visibleIds.has(e.s) && visibleIds.has(e.t)) {
      connectedIds.add(e.s);
      connectedIds.add(e.t);
    }
  });

  // ── Edges ──
  gEdges.forEach(e => {
    if (!visibleIds.has(e.s) || !visibleIds.has(e.t)) return;
    const s = gNodeMap.get(e.s), t = gNodeMap.get(e.t);
    if (!s || !t) return;
    const isActive = s.active || t.active;
    const isPeeked = gPeekedNode && (e.s === gPeekedNode.id || e.t === gPeekedNode.id);

    ctx.beginPath();
    ctx.moveTo(s.x, s.y);
    ctx.lineTo(t.x, t.y);
    ctx.strokeStyle = isPeeked
      ? 'rgba(255,255,255,0.55)'
      : isActive
        ? 'rgba(255,255,255,0.3)'
        : 'rgba(255,255,255,0.1)';
    ctx.lineWidth = isPeeked ? 2 : (isActive ? 1.5 : 1);
    ctx.stroke();

    // Arrowhead for directed (wiki) edges at zoom > 0.6
    if (e.directed && gScale > 0.6) {
      const tr = nodeRadius(t);
      const dx = t.x - s.x, dy = t.y - s.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const ux = dx / dist, uy = dy / dist;
      // Arrow tip: edge of target node
      const ax = t.x - ux * (tr + 2), ay = t.y - uy * (tr + 2);
      const arrowSize = 6;
      const px = -uy, py = ux; // perpendicular
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax - ux * arrowSize + px * arrowSize * 0.4, ay - uy * arrowSize + py * arrowSize * 0.4);
      ctx.lineTo(ax - ux * arrowSize - px * arrowSize * 0.4, ay - uy * arrowSize - py * arrowSize * 0.4);
      ctx.closePath();
      ctx.fillStyle = isActive ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.18)';
      ctx.fill();
    }
  });

  // ── Nodes ──
  visibleNodes.forEach(n => {
    const color = n.type === 'project' ? (n.color || GRAPH_COLORS.project) : (GRAPH_COLORS[n.type] || '#888');
    const r      = nodeRadius(n);
    const isHov  = n === gHovered;
    const isPeeked = n === gPeekedNode;
    const isOrphan = !connectedIds.has(n.id);

    // Glow for active / hovered / peeked
    if (n.active || isHov || isPeeked) {
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 7, 0, Math.PI * 2);
      ctx.fillStyle = color + (isPeeked ? '33' : '22');
      ctx.fill();
    }

    if (n.type === 'project') {
      const d = r * 1.1;
      ctx.beginPath();
      ctx.moveTo(n.x, n.y - d); ctx.lineTo(n.x + d, n.y);
      ctx.lineTo(n.x, n.y + d); ctx.lineTo(n.x - d, n.y);
      ctx.closePath();
      // Orphan: dimmer fill
      ctx.fillStyle = isOrphan ? color + '33' : (n.active ? color : color + '66');
      ctx.fill();
      // Orphan: dashed stroke
      if (isOrphan) { ctx.setLineDash([3, 3]); }
      ctx.strokeStyle = (n.active || isHov || isPeeked) ? color : (isOrphan ? color + '55' : color + '99');
      ctx.lineWidth = (n.active || isHov || isPeeked) ? 2 : 1;
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      ctx.fillStyle = isOrphan ? color + '33' : (n.active ? color : color + '66');
      ctx.fill();
      if (isOrphan) { ctx.setLineDash([3, 3]); }
      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      ctx.strokeStyle = (n.active || isHov || isPeeked) ? color : (isOrphan ? color + '55' : color + '99');
      ctx.lineWidth = (n.active || isHov || isPeeked) ? 2 : 1;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Icon
    ctx.font = `${n.active ? 13 : 11}px monospace`;
    ctx.fillStyle = isOrphan ? 'rgba(255,255,255,0.35)' : '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      n.type === 'contact' ? '@' : n.type === 'project' ? '◈' : (NT[n.type]?.icon || '○'),
      n.x, n.y
    );

    // Labels: always for active/hovered/peeked; scale truncation with zoom
    const showLabel = n.active || isHov || isPeeked || visibleNodes.length <= 25;
    if (showLabel) {
      const maxChars = gScale > 1.5 ? 36 : gScale > 0.8 ? 22 : 14;
      const label = n.title.length > maxChars ? n.title.slice(0, maxChars - 1) + '…' : n.title;
      const fontSize = Math.max(9, Math.min(13, 11 / gScale));
      ctx.font = `${n.active ? fontSize + 1 : fontSize}px sans-serif`;
      ctx.fillStyle = isOrphan
        ? 'rgba(255,255,255,0.3)'
        : (n.active ? '#fff' : 'rgba(255,255,255,0.65)');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.shadowColor = 'rgba(0,0,0,0.9)';
      ctx.shadowBlur = 4;
      ctx.fillText(label, n.x, n.y + r + 4);
      ctx.shadowBlur = 0;
    }
  });

  ctx.restore();

  // ── HUD ──

  // Orphan count
  const orphanCount = visibleNodes.filter(n => !connectedIds.has(n.id)).length;
  if (orphanCount > 0 && visibleNodes.length > 1) {
    ctx.font = '11px monospace';
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${orphanCount} unlinked`, 10, h - 8);
  }

  // Legend (only when >1 type present)
  const presentTypes = [...new Set(visibleNodes.map(n => n.type))];
  if (presentTypes.length > 1) {
    let lx = w - 10, ly = h - 8;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.font = '10px monospace';
    Object.entries(GRAPH_COLORS).reverse().forEach(([type, color]) => {
      if (!gNodes.some(n => n.type === type)) return;
      const icon  = type === 'contact' ? '@' : type === 'project' ? '◈' : (NT[type]?.icon || '○');
      const label = type === 'contact' ? 'Contact' : type === 'project' ? 'Project' : (NT[type]?.label || type);
      ctx.fillStyle = gHiddenTypes.has(type) ? 'rgba(255,255,255,0.2)' : color;
      ctx.fillText(icon + ' ' + label, lx, ly);
      ly -= 14;
    });

    // Zoom level indicator above legend
    if (Math.abs(gScale - 1) > 0.05) {
      ctx.font = '11px monospace';
      ctx.fillStyle = 'rgba(255,255,255,0.3)';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${Math.round(gScale * 100)}%`, w - 10, ly - 4);
    }
  }

  if (gSimRunning) tickSim();
  gLoopActive = true;
  gAnimId = requestAnimationFrame(drawGraph);
}

// ── Peek panel ───────────────────────────────────────────────

function showPeekPanel(node) {
  gPeekedNode = node;
  const panel = document.getElementById('graph-peek');
  if (!panel) return;

  const color = node.type === 'project'
    ? (node.color || GRAPH_COLORS.project)
    : (GRAPH_COLORS[node.type] || '#888');

  const connectedEdges = gEdges.filter(e => e.s === node.id || e.t === node.id);
  const connectedNodes = connectedEdges.map(e => {
    const otherId = e.s === node.id ? e.t : e.s;
    return gNodeMap.get(otherId);
  }).filter(Boolean);

  let connHTML = '';
  if (connectedNodes.length) {
    connHTML = connectedNodes.slice(0, 8).map(cn => {
      const cc = GRAPH_COLORS[cn.type] || '#888';
      const icon = cn.type === 'contact' ? '@' : cn.type === 'project' ? '◈' : (NT[cn.type]?.icon || '○');
      return `<div class="gp-conn" data-id="${cn.id}" data-type="${cn.type}">
        <span style="color:${cc}">${icon}</span>
        <span class="gp-conn-title">${esc(cn.title)}</span>
      </div>`;
    }).join('');
    if (connectedNodes.length > 8) {
      connHTML += `<div class="gp-conn-more">+${connectedNodes.length - 8} more</div>`;
    }
  } else {
    connHTML = `<div class="gp-empty">No connections</div>`;
  }

  const typeLabel = node.type === 'contact' ? 'Contact'
    : node.type === 'project' ? 'Project'
    : (NT[node.type]?.label || node.type);

  panel.innerHTML = `
    <div class="gp-hdr">
      <span class="gp-icon" style="color:${color}">${node.type === 'contact' ? '@' : node.type === 'project' ? '◈' : (NT[node.type]?.icon || '○')}</span>
      <span class="gp-title">${esc(node.title)}</span>
      <button class="gp-close" onclick="hidePeekPanel()">✕</button>
    </div>
    <div class="gp-type" style="color:${color}">${typeLabel} · ${connectedNodes.length} connection${connectedNodes.length !== 1 ? 's' : ''}</div>
    <div class="gp-focus-row">
      <button class="gp-btn" onclick="focusGraphOnNode('${node.id}')">Focus subgraph</button>
      ${node.type !== 'contact' && node.type !== 'project'
        ? `<button class="gp-btn gp-btn-open" onclick="closeModal('graph-modal');openNote('${node.id}')">Open note</button>`
        : node.type === 'contact'
          ? `<button class="gp-btn gp-btn-open" onclick="closeModal('graph-modal');showContacts()">View contacts</button>`
          : `<button class="gp-btn gp-btn-open" onclick="closeModal('graph-modal');showProjects()">View projects</button>`
      }
    </div>
    <div class="gp-conn-list">${connHTML}</div>`;

  // Wire connected node clicks
  panel.querySelectorAll('.gp-conn[data-id]').forEach(el => {
    el.addEventListener('click', () => {
      const n = gNodeMap.get(el.dataset.id);
      if (n) showPeekPanel(n);
    });
  });

  panel.classList.add('open');
}

function hidePeekPanel() {
  gPeekedNode = null;
  const panel = document.getElementById('graph-peek');
  if (panel) panel.classList.remove('open');
}

// ── Focus subgraph ───────────────────────────────────────────

function focusGraphOnNode(nodeId) {
  const node = gNodeMap.get(nodeId);
  if (!node) return;

  // Collect this node + all 1-hop neighbours
  const neighbourhood = new Set([nodeId]);
  gEdges.forEach(e => {
    if (e.s === nodeId) neighbourhood.add(e.t);
    if (e.t === nodeId) neighbourhood.add(e.s);
  });

  // Compute bounding box of neighbourhood nodes and zoom to fit
  const nbNodes = gNodes.filter(n => neighbourhood.has(n.id));
  if (gCanvas && nbNodes.length > 1) {
    const pad = 120;
    const rawMinX = Math.min(...nbNodes.map(n => n.x));
    const rawMaxX = Math.max(...nbNodes.map(n => n.x));
    const rawMinY = Math.min(...nbNodes.map(n => n.y));
    const rawMaxY = Math.max(...nbNodes.map(n => n.y));
    // Enforce a minimum world-space extent so a 2-node cluster doesn't zoom to infinity
    const minSpan = 300;
    const cx = (rawMinX + rawMaxX) / 2, cy = (rawMinY + rawMaxY) / 2;
    const spanX = Math.max(rawMaxX - rawMinX, minSpan) + pad * 2;
    const spanY = Math.max(rawMaxY - rawMinY, minSpan) + pad * 2;
    const fitScale = Math.min(
      gCanvas.width  / spanX,
      gCanvas.height / spanY,
      1.6   // never zoom in past 1.6× so context isn't lost
    );
    gScale = fitScale;
    gOffX = gCanvas.width  / 2 - cx * fitScale;
    gOffY = gCanvas.height / 2 - cy * fitScale;
  } else if (gCanvas) {
    // Single isolated node — just center it at a modest zoom
    gScale = Math.min(1.4, gScale);
    gOffX = gCanvas.width  / 2 - node.x * gScale;
    gOffY = gCanvas.height / 2 - node.y * gScale;
  }

  hidePeekPanel();
}

// ── Interaction ──────────────────────────────────────────────

function screenToWorld(sx, sy) {
  return { x: (sx - gOffX) / gScale, y: (sy - gOffY) / gScale };
}

function graphNodeAt(screenX, screenY) {
  const { x, y } = screenToWorld(screenX, screenY);
  const visibleIds = new Set(gNodes.filter(n => !gHiddenTypes.has(n.type)).map(n => n.id));
  return gNodes.find(n =>
    visibleIds.has(n.id) &&
    Math.hypot(n.x - x, n.y - y) <= nodeRadius(n) + 4
  ) || null;
}

function attachGraphEvents() {
  const canvas = gCanvas;
  let mousedownNode = null, mousedownPos = null;

  // ── Mouse: Wheel zoom ──
  canvas.onwheel = e => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const delta = e.deltaY > 0 ? 0.9 : 1.1;
    const newScale = Math.max(0.2, Math.min(4, gScale * delta));
    gOffX = mx - (mx - gOffX) * (newScale / gScale);
    gOffY = my - (my - gOffY) * (newScale / gScale);
    gScale = newScale;
    _wakeSimIfDragging();
  };

  canvas.onmousemove = e => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;

    if (gPanning) {
      gOffX = gPanStart.offX + (sx - gPanStart.x);
      gOffY = gPanStart.offY + (sy - gPanStart.y);
      canvas.style.cursor = 'grabbing';
      return;
    }

    if (gDragging) {
      const { x, y } = screenToWorld(sx, sy);
      gDragging.x = x; gDragging.y = y;
      gDragging.vx = 0; gDragging.vy = 0;
    } else {
      gHovered = graphNodeAt(sx, sy);
      const hint = document.getElementById('graph-hint');
      if (gHovered) {
        canvas.style.cursor = 'pointer';
        hint.textContent = gHovered.title
          + (gHovered.type === 'contact' ? ' (contact)' : gHovered.type === 'project' ? ' (project)' : '')
          + (gHovered.active ? ' (current)' : ' — click to open · dbl-click to focus');
      } else {
        canvas.style.cursor = 'default';
        hint.textContent = 'Click node to peek · Dbl-click to focus · Drag to rearrange · Scroll to zoom';
      }
    }
  };

  canvas.onmousedown = e => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    const node = graphNodeAt(sx, sy);
    mousedownNode = node;
    mousedownPos = { x: sx, y: sy };
    if (node) {
      gDragging = node;
    } else {
      gPanning = true;
      gPanStart = { x: sx, y: sy, offX: gOffX, offY: gOffY };
      canvas.style.cursor = 'grabbing';
    }
  };

  canvas.onmouseup = e => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    const wasDrag = mousedownNode && mousedownPos && Math.hypot(sx - mousedownPos.x, sy - mousedownPos.y) >= 6;

    if (!wasDrag && mousedownNode) {
      // Single click → peek panel (replaces immediate navigate)
      showPeekPanel(mousedownNode);
    }

    if (gDragging) _wakeSimIfDragging();
    gDragging = null;
    gPanning = false;
    gPanStart = null;
    mousedownNode = null;
    mousedownPos = null;
    canvas.style.cursor = gHovered ? 'pointer' : 'default';
  };

  canvas.ondblclick = e => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    const node = graphNodeAt(sx, sy);
    if (node) focusGraphOnNode(node.id);
  };

  canvas.onmouseleave = () => {
    if (gDragging) _wakeSimIfDragging();
    gDragging = null;
    gPanning = false;
    gHovered = null;
    canvas.style.cursor = 'default';
  };

  // ── Touch support ──
  // Remove any handlers from a previous open before re-adding
  if (canvas._touchStart) canvas.removeEventListener('touchstart', canvas._touchStart);
  if (canvas._touchMove)  canvas.removeEventListener('touchmove',  canvas._touchMove);
  if (canvas._touchEnd)   canvas.removeEventListener('touchend',   canvas._touchEnd);

  let touches = {};
  let pinchStartDist = null;
  let pinchStartScale = null;
  let tapTimeout = null;
  let lastTap = 0;

  canvas._touchStart = e => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();

    if (e.touches.length === 1) {
      const t = e.touches[0];
      const sx = t.clientX - rect.left, sy = t.clientY - rect.top;
      const node = graphNodeAt(sx, sy);
      touches = { startX: sx, startY: sy, curX: sx, curY: sy, node };
      if (node) {
        gDragging = node;
      } else {
        gPanning = true;
        gPanStart = { x: sx, y: sy, offX: gOffX, offY: gOffY };
      }
    } else if (e.touches.length === 2) {
      gDragging = null; gPanning = false;
      const t1 = e.touches[0], t2 = e.touches[1];
      pinchStartDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      pinchStartScale = gScale;
    }
  };
  canvas.addEventListener('touchstart', canvas._touchStart, { passive: false });

  canvas._touchMove = e => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();

    if (e.touches.length === 1) {
      const t = e.touches[0];
      const sx = t.clientX - rect.left, sy = t.clientY - rect.top;
      if (gDragging) {
        const { x, y } = screenToWorld(sx, sy);
        gDragging.x = x; gDragging.y = y;
        gDragging.vx = 0; gDragging.vy = 0;
        _wakeSimIfDragging();
      } else if (gPanning) {
        gOffX = gPanStart.offX + (sx - gPanStart.x);
        gOffY = gPanStart.offY + (sy - gPanStart.y);
      }
      touches.curX = sx; touches.curY = sy;
    } else if (e.touches.length === 2 && pinchStartDist) {
      const t1 = e.touches[0], t2 = e.touches[1];
      const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      const newScale = Math.max(0.2, Math.min(4, pinchStartScale * (dist / pinchStartDist)));
      const mx = (t1.clientX + t2.clientX) / 2 - rect.left;
      const my = (t1.clientY + t2.clientY) / 2 - rect.top;
      gOffX = mx - (mx - gOffX) * (newScale / gScale);
      gOffY = my - (my - gOffY) * (newScale / gScale);
      gScale = newScale;
    }
  };
  canvas.addEventListener('touchmove', canvas._touchMove, { passive: false });

  canvas._touchEnd = e => {
    e.preventDefault();
    const moved = touches.startX !== undefined
      && Math.hypot(touches.curX - touches.startX, touches.curY - touches.startY) < 8;

    if (moved && touches.node) {
      // Detect double-tap (two taps within 300ms)
      const now = Date.now();
      if (now - lastTap < 300) {
        focusGraphOnNode(touches.node.id);
        lastTap = 0;
      } else {
        lastTap = now;
        showPeekPanel(touches.node);
      }
    }

    if (gDragging) _wakeSimIfDragging();
    gDragging = null;
    gPanning = false;
    gPanStart = null;
    pinchStartDist = null;
    touches = {};
  };
  canvas.addEventListener('touchend', canvas._touchEnd, { passive: false });
}

// Wake sim after drag/drop or zoom so graph re-settles
function _wakeSimIfDragging() {
  gSimRunning = true;
  gSimTick = 0;
  if (!gLoopActive) drawGraph();
}

// ── Filter chips ─────────────────────────────────────────────

function buildFilterChips() {
  const bar = document.getElementById('graph-filter-bar');
  if (!bar) return;
  bar.innerHTML = '';

  const presentTypes = [...new Set(gNodes.map(n => n.type))];
  if (presentTypes.length <= 1) { bar.style.display = 'none'; return; }
  bar.style.display = 'flex';

  presentTypes.forEach(type => {
    const color = GRAPH_COLORS[type] || '#888';
    const label = type === 'contact' ? 'Contact' : type === 'project' ? 'Project' : (NT[type]?.label || type);
    const icon  = type === 'contact' ? '@' : type === 'project' ? '◈' : (NT[type]?.icon || '○');
    const chip = document.createElement('button');
    chip.className = 'graph-chip';
    chip.dataset.type = type;
    chip.innerHTML = `<span style="color:${color}">${icon}</span> ${label}`;
    chip.style.setProperty('--chip-color', color);
    chip.onclick = () => toggleGraphType(type);
    bar.appendChild(chip);
  });

  syncChipState();
}

function toggleGraphType(type) {
  if (gHiddenTypes.has(type)) gHiddenTypes.delete(type);
  else gHiddenTypes.add(type);
  syncChipState();
  // Re-settle simulation with new visible set
  gSimRunning = true;
  gSimTick = 0;
  if (!gLoopActive) drawGraph();
}

function syncChipState() {
  document.querySelectorAll('.graph-chip').forEach(chip => {
    chip.classList.toggle('graph-chip--off', gHiddenTypes.has(chip.dataset.type));
  });
}

// ── Resize handling ──────────────────────────────────────────

function _attachResizeObserver() {
  if (gResizeObs) { gResizeObs.disconnect(); gResizeObs = null; }
  const mb = gCanvas?.closest('.graph-mb');
  if (!mb) return;
  gResizeObs = new ResizeObserver(() => {
    if (!gCanvas) return;
    const body = gCanvas.closest('.graph-body');
    const ref  = body || mb;
    const rect = ref.getBoundingClientRect();
    gCanvas.width  = Math.floor(rect.width  || 800);
    gCanvas.height = Math.floor(rect.height || 600);
    placeNodes();
    if (!gLoopActive) drawGraph();
  });
  gResizeObs.observe(mb);
}

// ── Public API ───────────────────────────────────────────────

function openGraphModal() {
  gHiddenTypes.clear();
  gScale = 1; gOffX = 0; gOffY = 0;
  gPeekedNode = null;
  buildGraph();
  gSimTick = 0;
  gSimRunning = true;
  document.getElementById('graph-modal').classList.add('open');
  hidePeekPanel();
  setTimeout(() => {
    gCanvas = document.getElementById('graph-canvas');
    gCtx = gCanvas.getContext('2d');
    const body = gCanvas.closest('.graph-body');
    const rect = (body || gCanvas.closest('.graph-mb') || gCanvas.parentElement).getBoundingClientRect();
    gCanvas.width  = Math.floor(rect.width  || 800);
    gCanvas.height = Math.floor(rect.height || 600);
    placeNodes();
    buildFilterChips();
    attachGraphEvents();
    _attachResizeObserver();
    if (gAnimId) cancelAnimationFrame(gAnimId);
    gAnimId = null;
    gLoopActive = false;
    drawGraph();
  }, 80);
}

function resetGraphLayout() {
  gScale = 1; gOffX = 0; gOffY = 0;
  gSimTick = 0;
  gSimRunning = true;
  placeNodes();
  if (!gLoopActive) drawGraph();
}
