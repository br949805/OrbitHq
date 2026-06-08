// ── projects.js ────────────────────────────────────────────────
// Project CRUD, directory view, note project-field picker.
// Schema: { id, name, status, color, description, createdAt, updatedAt }
// ──────────────────────────────────────────────────────────────

const PROJECT_STATUSES = ['Active', 'On Hold', 'Complete', 'Archived'];

const PROJECT_COLORS = [
  '#4a9eff', '#22c55e', '#f0a040', '#a855f7',
  '#ef4444', '#2dd4c4', '#ec4899', '#f59e0b',
];

// ── Project CRUD ──────────────────────────────────────────────

function createProject(name) {
  if (!S.projects) S.projects = [];
  const p = {
    id: uid(), name: name || '', status: 'Active',
    color: PROJECT_COLORS[S.projects.length % PROJECT_COLORS.length],
    description: '', createdAt: nowMs(), updatedAt: nowMs()
  };
  S.projects.push(p);
  save();
  _updateProjectBadge();
  return p;
}

function saveProject(id, fields) {
  const p = (S.projects || []).find(x => x.id === id); if (!p) return;
  Object.assign(p, fields, { updatedAt: nowMs() });
  save();
  _updateProjectBadge();
}

function deleteProject(id) {
  const p = (S.projects || []).find(x => x.id === id); if (!p) return;
  showConfirm(`Delete project "${p.name || 'Unnamed'}"?`, 'Delete Project', () => {
    S.projects = (S.projects || []).filter(x => x.id !== id);
    // Remove projectId reference from all notes
    S.notes.forEach(n => {
      if (n.metadata && n.metadata.projectId === id) n.metadata.projectId = null;
    });
    save();
    renderProjectsView();
    _updateProjectBadge();
    toast('Project deleted');
  });
}

function getProject(id) { return (S.projects || []).find(p => p.id === id); }

function _updateProjectBadge() {
  const el = document.getElementById('proj-badge');
  if (el) el.textContent = (S.projects || []).filter(p => p.status === 'Active').length;
}

// ── Projects View ─────────────────────────────────────────────

let _projectSearch = '';
let _editingProjectId = null;

function showProjects() {
  document.getElementById('projects-view').classList.add('vis');
  _projectSearch = '';
  const searchEl = document.getElementById('pv-search');
  if (searchEl) searchEl.value = '';
  renderProjectsView();
}

function hideProjects() {
  document.getElementById('projects-view').classList.remove('vis');
}

function renderProjectsView(query) {
  if (query !== undefined) _projectSearch = query;
  const list = document.getElementById('pv-list');
  if (!list) return;
  list.innerHTML = '';
  _updateProjectBadge();

  const q = _projectSearch.toLowerCase();
  const projects = (S.projects || [])
    .filter(p => !q ||
      (p.name || '').toLowerCase().includes(q) ||
      (p.description || '').toLowerCase().includes(q))
    .sort((a, b) => {
      const order = { Active: 0, 'On Hold': 1, Complete: 2, Archived: 3 };
      const so = (order[a.status] ?? 9) - (order[b.status] ?? 9);
      if (so !== 0) return so;
      return (a.name || '').localeCompare(b.name || '');
    });

  if (!projects.length) {
    list.innerHTML = '<div class="pv-empty">' + (q ? 'No projects match your search.' : 'No projects yet — create one to get started.') + '</div>';
    return;
  }
  projects.forEach(p => list.appendChild(buildProjectCard(p)));
}

function buildProjectCard(project) {
  const noteCount = (S.notes || []).filter(n => n.metadata && n.metadata.projectId === project.id).length;
  const div = document.createElement('div');
  div.className = 'pv-card';
  div.dataset.id = project.id;

  const statusCls = {
    Active: 'ps-active', 'On Hold': 'ps-hold', Complete: 'ps-complete', Archived: 'ps-archived'
  }[project.status] || 'ps-active';

  div.innerHTML = `
    <div class="pv-color-bar" style="background:${project.color || '#4a9eff'}"></div>
    <div class="pv-card-main">
      <div class="pv-name">${esc(project.name || 'Unnamed')}</div>
      <div class="pv-meta">
        <span class="pv-status ${statusCls}">${esc(project.status)}</span>
        ${noteCount ? `<span class="pv-note-ct">${noteCount} note${noteCount !== 1 ? 's' : ''}</span>` : ''}
      </div>
      ${project.description ? `<div class="pv-desc">${esc(project.description)}</div>` : ''}
    </div>
    <div class="pv-actions">
      <button class="pv-btn" onclick="openEditProject('${project.id}')">Edit</button>
      <button class="pv-btn danger" onclick="deleteProject('${project.id}')">✕</button>
    </div>`;
  return div;
}

// ── Add / Edit Project Modal ───────────────────────────────────

function openAddProjectModal() {
  _editingProjectId = null;
  document.getElementById('proj-modal-title').textContent = 'New Project';
  document.getElementById('proj-name-inp').value        = '';
  document.getElementById('proj-desc-inp').value        = '';
  document.getElementById('proj-status-inp').value      = 'Active';
  document.getElementById('proj-name-inp').style.borderColor = '';
  _renderColorPicker(null);
  document.getElementById('project-modal').classList.add('open');
  setTimeout(() => document.getElementById('proj-name-inp').focus(), 50);
}

function openEditProject(id) {
  const p = getProject(id); if (!p) return;
  _editingProjectId = id;
  document.getElementById('proj-modal-title').textContent = 'Edit Project';
  document.getElementById('proj-name-inp').value        = p.name        || '';
  document.getElementById('proj-desc-inp').value        = p.description || '';
  document.getElementById('proj-status-inp').value      = p.status      || 'Active';
  document.getElementById('proj-name-inp').style.borderColor = '';
  _renderColorPicker(p.color);
  document.getElementById('project-modal').classList.add('open');
  setTimeout(() => document.getElementById('proj-name-inp').focus(), 50);
}

let _selectedProjectColor = PROJECT_COLORS[0];

function _renderColorPicker(current) {
  _selectedProjectColor = current || PROJECT_COLORS[0];
  const wrap = document.getElementById('proj-color-swatches');
  if (!wrap) return;
  wrap.innerHTML = '';
  PROJECT_COLORS.forEach(c => {
    const sw = document.createElement('button');
    sw.className = 'proj-swatch' + (c === _selectedProjectColor ? ' selected' : '');
    sw.style.background = c;
    sw.title = c;
    sw.onclick = () => {
      _selectedProjectColor = c;
      wrap.querySelectorAll('.proj-swatch').forEach(s => s.classList.toggle('selected', s.style.background === c || s.title === c));
    };
    wrap.appendChild(sw);
  });
}

function submitProjectModal() {
  const name = document.getElementById('proj-name-inp').value.trim();
  if (!name) { document.getElementById('proj-name-inp').style.borderColor = 'var(--red)'; return; }
  const fields = {
    name,
    description: document.getElementById('proj-desc-inp').value.trim(),
    status:      document.getElementById('proj-status-inp').value,
    color:       _selectedProjectColor,
  };
  if (_editingProjectId) {
    saveProject(_editingProjectId, fields);
    // Refresh any open project chips in the editor
    const activeNote = getNote(S.activeNoteId);
    if (activeNote && activeNote.metadata && activeNote.metadata.projectId === _editingProjectId) {
      renderMetadata(activeNote);
    }
    toast('Project updated');
  } else {
    if (!S.projects) S.projects = [];
    S.projects.push({ id: uid(), ...fields, createdAt: nowMs(), updatedAt: nowMs() });
    save();
    _updateProjectBadge();
    toast('Project added');
  }
  closeModal('project-modal');
  if (document.getElementById('projects-view').classList.contains('vis')) renderProjectsView();
}

// ── Project Picker (for note metadata field) ──────────────────

function openProjectPicker(noteId, anchorEl) {
  const picker = document.getElementById('project-picker');
  picker.innerHTML = '';

  const searchInp = document.createElement('input');
  searchInp.className = 'ap-search';
  searchInp.placeholder = 'Search projects…';
  searchInp.oninput = () => _fillProjectPicker(picker, noteId, searchInp.value);
  picker.appendChild(searchInp);

  _fillProjectPicker(picker, noteId, '');

  const rect = anchorEl.getBoundingClientRect();
  picker.style.top  = (rect.bottom + 4) + 'px';
  picker.style.left = rect.left + 'px';
  picker.classList.add('open');
  searchInp.focus();

  setTimeout(() => {
    function h(ev) {
      if (!picker.contains(ev.target) && ev.target !== anchorEl) {
        picker.classList.remove('open');
        document.removeEventListener('click', h);
      }
    }
    document.addEventListener('click', h);
  }, 100);
}

function _fillProjectPicker(picker, noteId, query) {
  [...picker.children].slice(1).forEach(el => el.remove());

  const q = query.toLowerCase();
  const note = S.notes.find(n => n.id === noteId);
  const currentId = note && note.metadata && note.metadata.projectId;
  const projects = (S.projects || []).filter(p =>
    p.status !== 'Archived' &&
    (!q || (p.name || '').toLowerCase().includes(q))
  ).sort((a, b) => (a.name || '').localeCompare(b.name || ''));

  // "None" option to clear
  if (!q) {
    const noneRow = document.createElement('div');
    noneRow.className = 'tag-pick-row' + (!currentId ? ' active' : '');
    noneRow.innerHTML = `<span style="color:var(--text3)">— None —</span>${!currentId ? '<span style="margin-left:auto;color:var(--accent)">✓</span>' : ''}`;
    noneRow.onmousedown = e => e.preventDefault();
    noneRow.onclick = () => { setNoteProject(noteId, null); picker.classList.remove('open'); };
    picker.appendChild(noneRow);
  }

  if (projects.length) {
    projects.forEach(p => {
      const row = document.createElement('div');
      const active = currentId === p.id;
      row.className = 'tag-pick-row' + (active ? ' active' : '');
      row.innerHTML = `<span class="pp-dot" style="background:${p.color || '#4a9eff'}"></span><span class="pp-name">${esc(p.name)}</span>${active ? '<span style="margin-left:auto;color:var(--accent)">✓</span>' : ''}`;
      row.onmousedown = e => e.preventDefault();
      row.onclick = () => { setNoteProject(noteId, p.id); picker.classList.remove('open'); };
      picker.appendChild(row);
    });
  } else if (!q) {
    const msg = document.createElement('div');
    msg.style.cssText = 'padding:8px 12px;font-size:12px;color:var(--text3)';
    msg.textContent = 'No active projects.';
    picker.appendChild(msg);
  }

  // Create new project option
  const createRow = document.createElement('div');
  createRow.className = 'tag-pick-row';
  createRow.style.cssText = 'border-top:1px solid var(--border);color:var(--accent)';
  createRow.innerHTML = q ? `<span>+ Create <strong>${esc(query)}</strong></span>` : `<span>+ New Project</span>`;
  createRow.onmousedown = e => e.preventDefault();
  createRow.onclick = () => {
    const p = createProject(query || '');
    setNoteProject(noteId, p.id);
    picker.classList.remove('open');
    if (!query) openEditProject(p.id);
  };
  picker.appendChild(createRow);
}

function setNoteProject(noteId, projectId) {
  const note = S.notes.find(n => n.id === noteId); if (!note) return;
  if (!note.metadata) note.metadata = {};
  note.metadata.projectId = projectId || null;
  note.updatedAt = nowMs();
  save();
  // Refresh the project field chip — if the drawer is open the chip exists; otherwise re-render the full drawer
  const chipWrap = document.getElementById('proj-chip-' + noteId);
  if (chipWrap) {
    _renderProjectChip(chipWrap, note);
  } else if (noteId === S.activeNoteId) {
    renderMetadata(note);
  }
}

function buildProjectField(note) {
  const wrap = document.createElement('div');
  wrap.className = 'mf mf-full';
  const label = document.createElement('div');
  label.className = 'ml';
  label.textContent = 'Project';
  const chipWrap = document.createElement('div');
  chipWrap.className = 'proj-field-chips';
  chipWrap.id = 'proj-chip-' + note.id;
  _renderProjectChip(chipWrap, note);
  wrap.appendChild(label);
  wrap.appendChild(chipWrap);
  return wrap;
}

function _renderProjectChip(chipWrap, note) {
  chipWrap.innerHTML = '';
  const pid = note.metadata && note.metadata.projectId;
  const p = pid ? getProject(pid) : null;

  if (p) {
    const chip = document.createElement('span');
    chip.className = 'proj-chip';
    chip.style.setProperty('--proj-color', p.color || '#4a9eff');
    chip.innerHTML = `<span class="proj-chip-dot"></span>${esc(p.name)}<button class="proj-chip-rm" onclick="setNoteProject('${note.id}',null)">×</button>`;
    chipWrap.appendChild(chip);
  }

  const addBtn = document.createElement('button');
  addBtn.className = 'tag-add-btn';
  addBtn.textContent = p ? '⇄ Change' : '+ Project';
  addBtn.onclick = e => { e.preventDefault(); openProjectPicker(note.id, addBtn); };
  chipWrap.appendChild(addBtn);
}
