/*
 * Interactive Activity Diagram editor (SVG, no dependencies).
 * All document changes go through ActivityModel; this file is UI only.
 * Adapted for Stage 2 unified SPA via window.mountActivityEditor(rootEl, options).
 */
'use strict';
window.mountActivityEditor = function mountActivityEditor(rootEl, options) {
  const opts = options || {};
  const isActive = typeof opts.isActive === 'function' ? opts.isActive : () => true;
  const AL = window.ActivityLayout, M = window.ActivityModel, SAMPLES = window.ActivitySamples, ST = window.ActivityStorage;
  const UML = window.ActivityUML;
  // UML node kinds (PrettyAD symbols) with their names in the editor
  const TYPES = [
    ['action', 'Action'], ['call', 'Call Behavior Action'], ['accept', 'Accept Event Action'],
    ['acceptTime', 'Accept Time Event'], ['send', 'Send Signal Action'], ['raise', 'Raise Exception'],
    ['object', 'Object Node'], ['centralBuffer', 'Central Buffer'], ['dataStore', 'Data Store'],
    ['initial', 'Initial'], ['activityFinal', 'Activity Final'], ['flowFinal', 'Flow Final'],
    ['connector', 'Connector'], ['decision', 'Decision'], ['merge', 'Merge'], ['fork', 'Fork'], ['join', 'Join'],
  ];
  const TYPE_NAME = Object.fromEntries(TYPES);
  const OBJECT_KINDS = ['object', 'centralBuffer', 'dataStore'];
  const EDGE_KIND_NAMES = [['control', 'Control Flow'], ['object', 'Object Flow'], ['interrupt', 'Interrupting Edge'], ['exception', 'Exception Handler']];
  const HEADER = AL.DEFAULTS.laneHeaderHeight;
  const $ = sel => rootEl.querySelector(sel);
  const $$ = sel => rootEl.querySelectorAll(sel);
  const svg = $('#canvas');
  let destroyed = false;

  const state = {
    doc: null, name: 'untitled',
    sel: null,               // {kind: 'node'|'edge'|'lane'|'region'|'note', id}
    mode: 'select',          // 'select' | 'addNode' | 'connect'
    connectFrom: null,
    view: { x: 30, y: 20, k: 1 },
    undo: [], redo: [], dirty: false,
    drag: null, hover: null, lastDown: null,
  };

  // ------------------------------------------------------------ utils --
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const r1 = v => Math.round(v * 10) / 10;
  const snapshot = () => JSON.stringify(state.doc);
  let toastTimer = 0;
  function toast(msg, ms) {
    const t = $('#toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms || 3200);
  }
  function selected(kind, id) { return state.sel && state.sel.kind === kind && state.sel.id === id; }
  function select(kind, id) {
    const next = kind ? { kind, id } : null;
    const changed = JSON.stringify(next) !== JSON.stringify(state.sel);
    state.sel = next;
    if (changed) renderProps();
  }

  // -------------------------------------------------------- undo / commit --
  function commit(before, opts) {
    if (before === snapshot()) return;
    state.undo.push(before);
    if (state.undo.length > 150) state.undo.shift();
    state.redo = [];
    state.dirty = true;
    if (!(opts && opts.keepState)) state.doc.meta.layoutState = 'modified';
    afterChange();
  }
  function mutate(fn, opts) {
    const before = snapshot();
    const res = fn();
    commit(before, opts);
    return res;
  }
  function undo() {
    if (!state.undo.length) return;
    state.redo.push(snapshot());
    state.doc = JSON.parse(state.undo.pop());
    state.dirty = true;
    validateSelection(); afterChange(); renderProps();
  }
  function redo() {
    if (!state.redo.length) return;
    state.undo.push(snapshot());
    state.doc = JSON.parse(state.redo.pop());
    state.dirty = true;
    validateSelection(); afterChange(); renderProps();
  }
  function validateSelection() {
    const s = state.sel;
    if (!s) return;
    const list = { node: state.doc.nodes, edge: state.doc.edges, lane: state.doc.lanes, region: state.doc.regions || [], note: state.doc.notes || [] }[s.kind] || [];
    if (!list.some(o => o.id === s.id)) state.sel = null;
  }
  function afterChange() {
    M.syncLanes(state.doc);
    requestRender();
    scheduleMetrics();
    updateStatus();
    refreshPropsValues();
  }

  // ------------------------------------------------------------ render --
  let renderQueued = false;
  function requestRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }

  // Everything the user sees as the diagram is drawn by the PrettyAD renderer
  // (UML symbols, black on white). The editor adds an invisible hit layer on
  // top (so the symbols can be dragged and edited) and coloured overlays for
  // selection, handles and drop targets.
  function laneMarkup(doc) {
    const lanes = doc.lanes;
    const H = lanes.length ? lanes[0].height : 400;
    const d = state.drag;
    const implicit = M.isImplicit(doc);
    let dropLane = null;
    if (!implicit && d && d.type === 'node' && d.moved) {
      const n = M.nodeById(doc, d.id);
      if (n) dropLane = n.lane;
    }
    let s = '';
    lanes.forEach(l => {
      s += `<rect class="lane-body ${dropLane === l.id ? 'drop' : ''}" data-kind="lane-body" data-id="${esc(l.id)}" x="${l.x}" y="0" width="${l.width}" height="${H}"/>`;
    });
    return s;
  }
  function laneUiMarkup(doc) {
    if (M.isImplicit(doc)) return '';
    const lanes = doc.lanes;
    const H = lanes.length ? lanes[0].height : 400;
    const d = state.drag;
    let s = '';
    lanes.forEach((l, i) => {
      const sel = selected('lane', l.id);
      s += `<rect class="lane-header ${sel ? 'selected' : ''}" data-kind="lane-header" data-id="${esc(l.id)}" x="${l.x}" y="0" width="${l.width}" height="${HEADER}"><title>${esc(l.name)}: drag to reorder or double-click to rename</title></rect>`;
      if (i > 0) s += `<g class="lane-btn" data-kind="lane-left" data-id="${esc(l.id)}"><title>Move swimlane left</title><rect x="${l.x + 2}" y="4" width="18" height="22"/><text x="${l.x + 11}" y="19" text-anchor="middle">◀</text></g>`;
      if (i < lanes.length - 1) s += `<g class="lane-btn" data-kind="lane-right" data-id="${esc(l.id)}"><title>Move swimlane right</title><rect x="${l.x + l.width - 20}" y="4" width="18" height="22"/><text x="${l.x + l.width - 11}" y="19" text-anchor="middle">▶</text></g>`;
    });
    // resize handles last, so the next lane does not cover them
    lanes.forEach(l => {
      s += `<rect class="lane-resize" data-kind="lane-resize" data-id="${esc(l.id)}" x="${l.x + l.width - 4}" y="0" width="8" height="${H}"><title>Drag to resize the swimlane</title></rect>`;
    });
    if (d && d.type === 'lane' && d.moved) {
      const l = M.laneById(doc, d.id);
      s += `<rect class="lane-ghost" x="${d.p.x - d.grabDx}" y="0" width="${l.width}" height="${H}"/>`;
      const ix = laneInsertX(d);
      s += `<line class="lane-insert" x1="${ix}" y1="0" x2="${ix}" y2="${H}"/>`;
    }
    return s;
  }

  const pathOf = pts => 'M' + pts.map(p => `${r1(p.x)} ${r1(p.y)}`).join(' L');

  function hitMarkup(doc) {
    let s = '';
    for (const r of doc.regions || []) {
      const b = UML.regionBox(doc, r);
      if (!b) continue;
      s += `<rect class="region-hit" data-kind="region" data-id="${esc(r.id)}" x="${r1(b.x)}" y="${r1(b.y)}" width="${r1(b.width)}" height="${r1(b.height)}" rx="14"><title>${r.kind === 'structured' ? 'Structured Node' : 'Interruptible Region'} (select the border)</title></rect>`;
    }
    for (const e of doc.edges) {
      const pts = M.edgePoints(doc, e);
      if (pts.length < 2) continue;
      s += `<path class="edge-hit" data-kind="edge" data-id="${esc(e.id)}" d="${pathOf(pts)}"/>`;
    }
    for (const n of doc.nodes) {
      const bar = AL.shapeOf(n.type) === 'bar';
      const padX = bar && n.orientation === 'vertical' ? 7 : 3, padY = bar && n.orientation !== 'vertical' ? 7 : 3;
      s += `<rect class="node-hit" data-kind="node" data-id="${esc(n.id)}" x="${r1(n.x - padX)}" y="${r1(n.y - padY)}" width="${r1(n.width + 2 * padX)}" height="${r1(n.height + 2 * padY)}"><title>${esc((n.label || TYPE_NAME[n.type] || n.type))}</title></rect>`;
    }
    for (const q of doc.notes || []) {
      s += `<rect class="note-hit" data-kind="note" data-id="${esc(q.id)}" x="${r1(q.x)}" y="${r1(q.y)}" width="${r1(q.width)}" height="${r1(q.height)}"><title>Note</title></rect>`;
    }
    return s;
  }

  function overlayMarkup(doc) {
    let s = '';
    const d = state.drag;
    const sel = state.sel;
    const box = (b, cls, pad) => `<rect class="${cls}" x="${r1(b.x - pad)}" y="${r1(b.y - pad)}" width="${r1(b.width + 2 * pad)}" height="${r1(b.height + 2 * pad)}" rx="4"/>`;
    // node selection / hover / connect target
    for (const n of doc.nodes) {
      if (selected('node', n.id) || state.connectFrom === n.id) s += box(n, 'sel-box', 5);
      else if (d && d.type === 'connect' && d.over === n.id) s += box(n, 'target-box', 5);
      else if (!d && state.hover === n.id) s += box(n, 'hover-box', 4);
    }
    if (sel && sel.kind === 'region') {
      const r = M.regionById(doc, sel.id);
      const b = r && UML.regionBox(doc, r);
      if (b) s += `<rect class="sel-region" x="${r1(b.x)}" y="${r1(b.y)}" width="${r1(b.width)}" height="${r1(b.height)}" rx="14"/>`;
      if (r) for (const m of r.members) { const n = M.nodeById(doc, m); if (n) s += box(n, 'member-box', 4); }
    }
    if (sel && sel.kind === 'note') {
      const q = M.noteById(doc, sel.id);
      if (q) s += box(q, 'sel-box', 4);
    }
    if (sel && sel.kind === 'edge') {
      const e = doc.edges.find(x => x.id === sel.id);
      if (e) {
        const pts = M.edgePoints(doc, e);
        if (pts.length >= 2) s += `<path class="sel-edge" d="${pathOf(pts)}"/>`;
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i], b = pts[i + 1];
          const len = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
          if (len < 8) continue;
          const h = Math.abs(a.y - b.y) < 0.5;
          const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
          s += `<rect class="seg-handle ${h ? 'h' : 'v'}" data-kind="seg" data-id="${esc(e.id)}" data-index="${i}" x="${mx - 5}" y="${my - 5}" width="10" height="10"><title>${h ? 'Drag vertically' : 'Drag horizontally'} to move this segment</title></rect>`;
        }
      }
    }
    if (d && d.type === 'connect' && d.p) {
      const n = M.nodeById(doc, d.from);
      if (n) s += `<line class="rubber" x1="${n.x + n.width / 2}" y1="${n.y + n.height}" x2="${d.p.x}" y2="${d.p.y}"/>`;
    }
    if (!d && state.mode !== 'addNode') {
      for (const n of doc.nodes) {
        if (state.hover !== n.id && !selected('node', n.id)) continue;
        s += `<circle class="connector" data-kind="connector" data-id="${esc(n.id)}" cx="${n.x + n.width / 2}" cy="${n.y + n.height + 12}" r="6"><title>Drag to another node to create an edge</title></circle>`;
      }
    }
    return s;
  }

  function render() {
    const doc = state.doc;
    if (!doc) return;
    const v = state.view;
    let drawing = '';
    try { drawing = UML.drawingMarkup(M.toDrawing(doc)); } catch (err) { console.error(err); drawing = ''; toast('Rendering error: ' + err.message, 5000); }
    svg.innerHTML =
      `<g id="vp" transform="translate(${r1(v.x)} ${r1(v.y)}) scale(${v.k})">` +
      `<g class="lanes">${laneMarkup(doc)}</g>` +
      `<g class="drawing" pointer-events="none">${drawing}</g>` +
      `<g class="hits">${hitMarkup(doc)}</g>` +
      `<g class="lane-ui">${laneUiMarkup(doc)}</g>` +
      `<g class="overlay">${overlayMarkup(doc)}</g></g>`;
    svg.setAttribute('class', 'mode-' + state.mode + (state.drag && state.drag.type === 'pan' ? ' panning' : ''));
    $('#zoom-label').textContent = Math.round(v.k * 100) + '%';
    $$('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === state.mode));
    $('[data-action=undo]').disabled = !state.undo.length;
    $('[data-action=redo]').disabled = !state.redo.length;
    const src = doc.meta && doc.meta.source && doc.meta.source.processAlgebra;
    $('[data-action=structured-layout]').hidden = !src;
  }
  function applyView() {
    const vp = svg.querySelector('#vp');
    const v = state.view;
    if (vp) vp.setAttribute('transform', `translate(${r1(v.x)} ${r1(v.y)}) scale(${v.k})`);
    $('#zoom-label').textContent = Math.round(v.k * 100) + '%';
  }
  function zoomBy(factor) {
    const rect = svg.getBoundingClientRect();
    const mx = rect && rect.width > 0 ? rect.width / 2 : 400;
    const my = rect && rect.height > 0 ? rect.height / 2 : 300;
    const v = state.view;
    const k = Math.min(3, Math.max(0.15, v.k * factor));
    v.x = mx - (mx - v.x) * k / v.k;
    v.y = my - (my - v.y) * k / v.k;
    v.k = k;
    applyView();
  }
  function drawingBounds(doc) {
    const AD = UML.PrettyAD;
    const b = AD.geometry.bounds(AD.renderer.complete(M.toDrawing(doc)));
    const W = doc.lanes.reduce((s, l) => s + l.width, 0) || 400;
    const H = doc.lanes.length ? doc.lanes[0].height : 400;
    return { l: Math.min(0, b.l), t: Math.min(0, b.t), r: Math.max(W, b.r), b: Math.max(H, b.b) };
  }
  function fit() {
    const doc = state.doc;
    const rect = svg.getBoundingClientRect();
    if (!doc || !rect || rect.width < 40 || rect.height < 40) return;
    const b = drawingBounds(doc);
    const W = b.r - b.l, H = b.b - b.t;
    const k = Math.max(0.2, Math.min(1.4, (rect.width - 40) / W, (rect.height - 40) / H));
    state.view = { k, x: Math.max(20, (rect.width - W * k) / 2) - b.l * k, y: 20 - b.t * k };
    render();
  }

  // ----------------------------------------------------------- export --
  function exportJSON() { download(ST.safeName(state.name) + '.json', JSON.stringify(M.serialize(state.doc), null, 2), 'application/json'); }
  function exportSVGText() { return UML.exportSVG(M.toDrawing(state.doc), state.name); }
  function exportSVG() { download(ST.safeName(state.name) + '.svg', exportSVGText(), 'image/svg+xml'); }
  function exportPNG() {
    const text = exportSVGText();
    const m = /width="(\d+)" height="(\d+)"/.exec(text);
    const W = +m[1], H = +m[2], scale = 2;
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = W * scale; c.height = H * scale;
      const g = c.getContext('2d');
      g.scale(scale, scale); g.drawImage(img, 0, 0);
      c.toBlob(blob => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = ST.safeName(state.name) + '.png';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      }, 'image/png');
    };
    img.onerror = () => toast('PNG export failed');
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
  }
  function download(filename, text, type) {
    const blob = new Blob([text], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ------------------------------------------------------ interaction --
  function toDiagram(e) {
    const r = svg.getBoundingClientRect();
    return { x: (e.clientX - r.left - state.view.x) / state.view.k, y: (e.clientY - r.top - state.view.y) / state.view.k };
  }
  function infoAt(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const t = el && el.closest ? el.closest('[data-kind]') : null;
    if (!t || !svg.contains(t)) return { kind: null };
    return { kind: t.dataset.kind, id: t.dataset.id, index: Number(t.dataset.index) };
  }
  function laneInsertIndex(d) {
    const others = state.doc.lanes.filter(l => l.id !== d.id);
    return others.filter(l => l.x + l.width / 2 < d.p.x).length;
  }
  function laneInsertX(d) {
    const others = state.doc.lanes.filter(l => l.id !== d.id);
    const i = laneInsertIndex(d);
    if (i === 0) return others.length ? others[0].x : 0;
    const prev = others[i - 1];
    return prev.x + prev.width;
  }
  function setMode(mode) {
    state.mode = mode;
    state.connectFrom = null;
    const hint = $('#mode-hint');
    const text = mode === 'addNode' ? 'Click a swimlane to place a node (Esc to cancel).' : mode === 'connect' ? 'Click the source node, then the target node (Esc to cancel).' : '';
    hint.hidden = !text; hint.textContent = text;
    render();
  }

  function addNodeAt(p) {
    const lane = M.laneAtX(state.doc, p.x);
    if (!lane) return;
    const node = mutate(() => M.addNode(state.doc, { label: 'New Activity', type: 'action', lane: lane.id, cx: p.x, cy: Math.max(HEADER + 40, p.y) }));
    select('node', node.id);
    render();
    focusField('label');
  }
  function connect(from, to) {
    const e = mutate(() => M.addEdge(state.doc, from, to));
    select('edge', e.id);
    toast('Edge added.');
  }
  function focusField(name) {
    setTimeout(() => {
      if (destroyed) return;
      const f = $(`#props [data-field="${name}"]`);
      if (f) { f.focus(); if (f.select) f.select(); }
    }, 30);
  }

  svg.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.button !== 1) return;
    svg.focus({ preventScroll: true });
    const t = infoAt(e);
    const p = toDiagram(e);
    const doc = state.doc;
    // double click detection (the DOM is re-rendered between clicks)
    const nowT = performance.now();
    const ld = state.lastDown;
    const isDouble = ld && nowT - ld.t < 380 && ld.kind === t.kind && ld.id === t.id && Math.hypot(ld.cx - e.clientX, ld.cy - e.clientY) < 6;
    state.lastDown = isDouble ? null : { t: nowT, kind: t.kind, id: t.id, cx: e.clientX, cy: e.clientY };

    if (e.button === 1 || (state.mode === 'select' && e.altKey)) {
      state.drag = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: state.view.x, vy: state.view.y };
      svg.setPointerCapture(e.pointerId);
      render();
      return;
    }
    if (isDouble && state.mode === 'select') {
      if (t.kind === 'node') { select('node', t.id); focusField('label'); return; }
      if (t.kind === 'edge') { select('edge', t.id); focusField('label'); return; }
      if (t.kind === 'lane-header') { select('lane', t.id); focusField('name'); return; }
      if (t.kind === 'note') { select('note', t.id); focusField('text'); return; }
      if (t.kind === 'region') { select('region', t.id); focusField('label'); return; }
      if (t.kind === 'lane-body') { addNodeAt(p); return; }
    }
    if (state.mode === 'addNode') {
      if (t.kind === 'lane-body' || t.kind === 'lane-header') { addNodeAt(p); setMode('select'); }
      return;
    }
    if (state.mode === 'connect') {
      if (t.kind === 'node') {
        if (!state.connectFrom) { state.connectFrom = t.id; $('#mode-hint').textContent = 'Click the target node (Esc to cancel).'; render(); }
        else { const from = state.connectFrom; setMode('select'); connect(from, t.id); }
      }
      return;
    }
    switch (t.kind) {
      case 'node': {
        const n = M.nodeById(doc, t.id);
        select('node', t.id);
        state.drag = { type: 'node', id: t.id, dx: p.x - n.x, dy: p.y - n.y, start: p, moved: false, before: snapshot(), origLane: n.lane };
        break;
      }
      case 'note': {
        const q = M.noteById(doc, t.id);
        select('note', t.id);
        state.drag = { type: 'note', id: t.id, dx: p.x - q.x, dy: p.y - q.y, start: p, moved: false, before: snapshot() };
        break;
      }
      case 'region':
        select('region', t.id);
        break;
      case 'connector':
        state.drag = { type: 'connect', from: t.id, p };
        break;
      case 'edge':
        select('edge', t.id);
        break;
      case 'seg':
        state.drag = { type: 'seg', id: t.id, index: t.index, start: p, before: snapshot(), info: null };
        break;
      case 'lane-header': {
        const l = M.laneById(doc, t.id);
        select('lane', t.id);
        state.drag = { type: 'lane', id: t.id, start: p, p, grabDx: p.x - l.x, moved: false };
        break;
      }
      case 'lane-left': case 'lane-right':
        mutate(() => M.moveLane(doc, t.id, t.kind === 'lane-left' ? -1 : 1));
        select('lane', t.id);
        break;
      case 'lane-resize': {
        const l = M.laneById(doc, t.id);
        state.drag = { type: 'resize', id: t.id, startX: p.x, startW: l.width, before: snapshot(), moved: false };
        break;
      }
      default:
        select(null);
        state.drag = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: state.view.x, vy: state.view.y };
    }
    if (state.drag) svg.setPointerCapture(e.pointerId);
    render();
  });

  svg.addEventListener('pointermove', e => {
    const d = state.drag;
    const p = toDiagram(e);
    const doc = state.doc;
    if (!d) {
      const t = infoAt(e);
      const h = (t.kind === 'node' || t.kind === 'connector') ? t.id : null;
      if (h !== state.hover) { state.hover = h; requestRender(); }
      return;
    }
    switch (d.type) {
      case 'pan':
        state.view.x = d.vx + e.clientX - d.sx;
        state.view.y = d.vy + e.clientY - d.sy;
        applyView();
        break;
      case 'node': {
        if (!d.moved && Math.hypot(p.x - d.start.x, p.y - d.start.y) < 3) return;
        d.moved = true;
        const n = M.nodeById(doc, d.id);
        let nx = p.x - d.dx;
        const ny = p.y - d.dy;
        if (!e.shiftKey) {
          // alignment snapping: centre lines up with a connected node -> straight edge
          let cx = nx + n.width / 2, best = 8;
          for (const ed of doc.edges) {
            const otherId = ed.from === d.id ? ed.to : ed.to === d.id ? ed.from : null;
            if (!otherId || otherId === d.id) continue;
            const o = M.nodeById(doc, otherId);
            if (!o) continue;
            const ocx = o.x + o.width / 2;
            if (Math.abs(ocx - cx) < best) { best = Math.abs(ocx - cx); nx = ocx - n.width / 2; }
          }
          void cx;
        }
        M.moveNode(doc, d.id, nx, ny);
        M.syncLanes(doc);
        requestRender();
        break;
      }
      case 'note': {
        if (!d.moved && Math.hypot(p.x - d.start.x, p.y - d.start.y) < 3) return;
        d.moved = true;
        M.moveNote(doc, d.id, p.x - d.dx, p.y - d.dy);
        M.syncLanes(doc);
        requestRender();
        break;
      }
      case 'connect': {
        d.p = p;
        const t = infoAt(e);
        d.over = t.kind === 'node' ? t.id : null;
        requestRender();
        break;
      }
      case 'seg': {
        const edge = doc.edges.find(x => x.id === d.id);
        if (!edge) return;
        if (!d.info) {
          if (Math.hypot(p.x - d.start.x, p.y - d.start.y) < 2) return;
          d.info = M.beginSegmentDrag(doc, edge, d.index);
          if (!d.info) return;
        }
        const delta = d.info.axis === 'y' ? p.y - d.start.y : p.x - d.start.x;
        M.dragSegment(edge, d.info, Math.round(d.info.origin + delta));
        M.syncLanes(doc);
        requestRender();
        break;
      }
      case 'lane':
        d.p = p;
        if (Math.abs(p.x - d.start.x) > 4) d.moved = true;
        requestRender();
        break;
      case 'resize':
        d.moved = true;
        M.resizeLane(doc, d.id, d.startW + p.x - d.startX);
        requestRender();
        break;
    }
  });

  function endDrag(e) {
    const d = state.drag;
    if (!d) return;
    state.drag = null;
    const doc = state.doc;
    let laneChanged = false;
    switch (d.type) {
      case 'node': {
        const movedNode = M.nodeById(doc, d.id);
        laneChanged = Boolean(movedNode && d.origLane !== undefined && movedNode.lane !== d.origLane);
        if (d.moved) commit(d.before);
        break;
      }
      case 'note':
        if (d.moved) commit(d.before);
        break;
      case 'connect': {
        const t = infoAt(e);
        if (t.kind === 'node') connect(d.from, t.id);
        break;
      }
      case 'seg': {
        const edge = doc.edges.find(x => x.id === d.id);
        if (edge && d.info) { M.endSegmentDrag(edge, d.info); commit(d.before); }
        break;
      }
      case 'lane':
        if (d.moved) {
          const ids = doc.lanes.filter(l => l.id !== d.id).map(l => l.id);
          ids.splice(laneInsertIndex(d), 0, d.id);
          if (ids.join('\u0001') !== doc.lanes.map(l => l.id).join('\u0001')) mutate(() => M.reorderLanes(doc, ids));
        }
        break;
      case 'resize':
        if (d.moved) commit(d.before);
        break;
    }
    render();
    if (laneChanged) renderProps();
    else refreshPropsValues();
  }
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);
  svg.addEventListener('pointerleave', () => { if (!state.drag && state.hover) { state.hover = null; requestRender(); } });

  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const v = state.view;
    const k = Math.min(3, Math.max(0.15, v.k * Math.exp(-e.deltaY * 0.0015)));
    v.x = mx - (mx - v.x) * k / v.k;
    v.y = my - (my - v.y) * k / v.k;
    v.k = k;
    applyView();
  }, { passive: false });

  const onKeyDown = e => {
    if (!isActive() || destroyed) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); exportJSON(); return; }
    if (typing) return;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
    if (e.key === 'Escape') { setMode('select'); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelection(); return; }
    if (state.sel && state.sel.kind === 'node' && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const n = M.nodeById(state.doc, state.sel.id);
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      mutate(() => M.moveNode(state.doc, n.id, n.x + dx, n.y + dy));
    }
  };
  window.addEventListener('keydown', onKeyDown);

  function deleteSelection() {
    const s = state.sel;
    if (!s) return;
    const doc = state.doc;
    if (s.kind === 'node') mutate(() => M.deleteNode(doc, s.id));
    else if (s.kind === 'edge') mutate(() => M.deleteEdge(doc, s.id));
    else if (s.kind === 'note') mutate(() => M.deleteNote(doc, s.id));
    else if (s.kind === 'region') mutate(() => M.deleteRegion(doc, s.id));
    else if (s.kind === 'lane') {
      const count = doc.nodes.filter(n => n.lane === s.id).length;
      if (doc.lanes.length <= 1) { toast('Keep at least one swimlane.'); return; }
      if (count && !confirm(`Delete this swimlane, its ${count} nodes, and their edges?`)) return;
      mutate(() => M.deleteLane(doc, s.id));
    }
    select(null);
    render();
  }

  // ------------------------------------------------------ properties --
  let fieldBefore = null;
  const opt = (v, t, cur) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(t)}</option>`;
  const pinLine = p => `${p.dir === 'out' ? 'out' : 'in'} ${p.name || ''}${p.type ? ' : ' + p.type : ''}${p.side ? ' @' + p.side : ''}${p.role === 'exception' ? ' !exception' : ''}`.replace(/\s+/g, ' ').trim();
  /** "in name : Type @left" per line -> pins (existing ids are kept by name and direction). */
  function parsePins(text, old) {
    const pins = [];
    for (const raw of String(text || '').split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const m = /^(in|out)\b\s*([^:@!]*?)\s*(?::\s*([^@!]*?))?\s*(?:@(left|right|top|bottom))?\s*(!exception)?$/i.exec(line);
      if (!m) throw new Error(`Invalid pin "${line}". Expected: in name : type @left`);
      const pin = { dir: m[1].toLowerCase(), name: m[2] || '' };
      if (m[3]) pin.type = m[3];
      if (m[4]) pin.side = m[4].toLowerCase();
      if (m[5]) pin.role = 'exception';
      const prev = (old || []).find(p => p.dir === pin.dir && (p.name || '') === pin.name && !pins.some(q => q.id === p.id));
      if (prev) { pin.id = prev.id; if (prev.offset != null) pin.offset = prev.offset; if (!pin.role && prev.role) pin.role = prev.role; }
      pins.push(pin);
    }
    return pins;
  }
  function shapeName(doc, id) {
    const n = M.nodeById(doc, id);
    if (n) return n.label || TYPE_NAME[n.type] || n.type;
    const r = M.regionById(doc, id);
    return r ? (r.label || (r.kind === 'structured' ? 'Structured Node' : 'Interruptible Region')) + ` (${r.id})` : id;
  }

  function renderProps() {
    const box = $('#props');
    const s = state.sel, doc = state.doc;
    if (!doc) return;
    let h = '';
    if (!s) {
      h = `<h2>Selection</h2><p class="muted small">Select a node, edge, region border, note, or swimlane header to edit its properties.</p>`;
    } else if (s.kind === 'node') {
      const n = M.nodeById(doc, s.id);
      const ins = doc.edges.filter(e => e.to === n.id).length, outs = doc.edges.filter(e => e.from === n.id).length;
      const isObj = OBJECT_KINDS.includes(n.type), isBar = n.type === 'fork' || n.type === 'join';
      const actionLike = !['initial', 'activityFinal', 'flowFinal', 'decision', 'merge', 'fork', 'join', 'connector'].includes(n.type);
      const regionOf = (doc.regions || []).find(r => r.members.includes(n.id));
      h = `<h2>Node ${esc(n.id)}${n.interaction ? ` <span class="muted">· ${esc(n.interaction)}</span>` : ''}</h2>
        <div class="row"><label>Type</label><select data-field="type">${TYPES.map(([v, t]) => opt(v, t, n.type)).join('')}</select></div>
        <div class="row"><label>${isObj ? 'Name' : 'Text'}</label><textarea data-field="label" rows="2">${esc(n.label)}</textarea></div>
        ${isObj ? `<div class="row"><label>Type</label><input type="text" data-field="objectType" value="${esc(n.objectType || '')}" placeholder="e.g. Order"></div>
        <div class="row"><label>State</label><input type="text" data-field="state" value="${esc(n.state || '')}" placeholder="e.g. paid"></div>` : ''}
        ${n.type === 'join' ? `<div class="row"><label>joinSpec</label><input type="text" data-field="joinSpec" value="${esc(n.joinSpec || '')}" placeholder="e.g. ready"></div>` : ''}
        ${isBar ? `<div class="row"><label>Direction</label><select data-field="orientation">${opt('', 'Horizontal', n.orientation || '')}${opt('vertical', 'Vertical', n.orientation || '')}</select></div>` : ''}
        ${actionLike && !isObj ? `<div class="row"><label>Keyword</label><input type="text" data-field="keyword" value="${esc(n.keyword || '')}" placeholder="e.g. «iterative»"></div>` : ''}
        ${actionLike ? `<div class="row"><label>Pins</label><textarea data-field="pins" rows="${Math.max(2, (n.pins || []).length + 1)}" placeholder="in order : Order&#10;out receipt : Receipt @right">${esc((n.pins || []).map(pinLine).join('\n'))}</textarea></div>` : ''}
        <div class="row"><label>Swimlane</label><select data-field="lane">${doc.lanes.map(l => opt(l.id, l.implicit ? 'No swimlane' : l.name, n.lane)).join('')}</select></div>
        <div class="row"><label>Region</label><select data-field="region">${opt('', 'None', regionOf ? regionOf.id : '')}${(doc.regions || []).map(r => opt(r.id, `${r.kind === 'structured' ? 'Structured' : 'Interruptible'} ${r.label || ''} (${r.id})`, regionOf ? regionOf.id : '')).join('')}</select></div>
        <div class="row"><label>X / Y</label><div class="pair"><input type="number" data-field="x" value="${r1(n.x)}"><input type="number" data-field="y" value="${r1(n.y)}"></div></div>
        <div class="row"><label>Width / Height</label><div class="pair"><input type="number" data-field="width" min="4" value="${r1(n.width)}"><input type="number" data-field="height" min="4" value="${r1(n.height)}"></div></div>
        <div class="muted small">${ins} incoming, ${outs} outgoing edges</div>
        <div class="btn-row"><button data-cmd="connect-from">Connect from this node</button><button data-cmd="autosize">Auto Size</button><button data-cmd="add-note">Attach Note</button></div>
        <div class="btn-row"><button data-cmd="new-region" data-kind="interruptible">Create Interruptible Region</button><button data-cmd="new-region" data-kind="structured">Create Structured Node</button><button class="danger" data-cmd="delete">Delete Node</button></div>`;
    } else if (s.kind === 'edge') {
      const e = doc.edges.find(x => x.id === s.id);
      const a = M.shapeById(doc, e.from), b = M.shapeById(doc, e.to);
      const pinSel = (owner, field, dir) => {
        const pins = (owner && owner.pins || []).filter(p => p.dir === dir || p.role === 'exception');
        if (!pins.length) return '';
        return `<div class="row"><label>${field === 'sourcePin' ? 'Source pin' : 'Target pin'}</label><select data-field="${field}">${opt('', 'Node boundary', e[field] || '')}${pins.map(p => opt(p.id, p.name || p.role || p.id, e[field] || '')).join('')}</select></div>`;
      };
      h = `<h2>Edge ${esc(e.id)}</h2>
        <div class="row"><label>Source</label><span>${esc(shapeName(doc, e.from))}</span></div>
        <div class="row"><label>Target</label><span>${esc(shapeName(doc, e.to))}</span></div>
        <div class="row"><label>Type</label><select data-field="kind">${EDGE_KIND_NAMES.map(([v, t]) => opt(v, t, e.kind || 'control')).join('')}</select></div>
        <div class="row"><label>Guard</label><input type="text" data-field="label" value="${esc(e.label || '')}" placeholder="e.g. [approved]"></div>
        <div class="row"><label>Constraint</label><input type="text" data-field="constraint" value="${esc(e.constraint || '')}" placeholder="e.g. {min = 1, max = 3}"></div>
        <div class="row"><label>Name</label><input type="text" data-field="name" value="${esc(e.name || '')}" placeholder="Exception type / interruption name"></div>
        ${pinSel(a, 'sourcePin', 'out')}${pinSel(b, 'targetPin', 'in')}
        <div class="row"><label>Route</label><span>${e.manual ? 'Manual' : 'Automatic'}, ${(e.waypoints || []).length} waypoints</span></div>
        <p class="muted small">Drag a square handle to move that edge segment.</p>
        <div class="btn-row"><button data-cmd="reset-edge">Reset to Automatic Route</button><button data-cmd="reverse-edge">Reverse Direction</button><button class="danger" data-cmd="delete">Delete Edge</button></div>`;
    } else if (s.kind === 'region') {
      const r = M.regionById(doc, s.id);
      const used = doc.edges.filter(e => e.from === r.id || e.to === r.id).length;
      h = `<h2>Region ${esc(r.id)}</h2>
        <div class="row"><label>Type</label><select data-field="kind">${opt('interruptible', 'Interruptible Region', r.kind)}${opt('structured', 'Structured Node', r.kind)}</select></div>
        <div class="row"><label>Label</label><input type="text" data-field="label" value="${esc(r.label || '')}"></div>
        <div class="row"><label>Members</label><span>${r.members.map(m => esc(shapeName(doc, m))).join(', ') || '—'}</span></div>
        <p class="muted small">The region resizes to fit its members. Use the Region field in a node's properties to change its membership.${used ? ` ${used} edges connect to this region.` : ''}</p>
        <div class="btn-row"><button class="danger" data-cmd="delete">Delete Region and Keep Nodes</button></div>`;
    } else if (s.kind === 'note') {
      const q = M.noteById(doc, s.id);
      h = `<h2>Note ${esc(q.id)}</h2>
        <div class="row"><label>Content</label><textarea data-field="text" rows="3">${esc(q.text)}</textarea></div>
        <div class="row"><label>Attach to</label><select data-field="attachTo">${opt('', 'None', q.attachTo || '')}${doc.nodes.map(n => opt(n.id, shapeName(doc, n.id), q.attachTo || '')).join('')}${(doc.regions || []).map(r => opt(r.id, shapeName(doc, r.id), q.attachTo || '')).join('')}</select></div>
        <div class="btn-row"><button class="danger" data-cmd="delete">Delete Note</button></div>`;
    } else if (s.kind === 'lane') {
      const l = M.laneById(doc, s.id);
      const count = doc.nodes.filter(n => n.lane === l.id).length;
      h = `<h2>Swimlane</h2>
        <div class="row"><label>Name</label><input type="text" data-field="name" value="${esc(l.name)}"></div>
        <div class="row"><label>Width</label><input type="number" data-field="width" min="${M.minLaneWidth(doc, l.id)}" value="${r1(l.width)}"></div>
        <div class="row"><label>Order</label><span>${l.order + 1} of ${doc.lanes.length}, ${count} nodes</span></div>
        <div class="btn-row"><button data-cmd="lane-left">◀ Move Left</button><button data-cmd="lane-right">Move Right ▶</button><button class="danger" data-cmd="delete">Delete Swimlane</button></div>`;
    }
    box.innerHTML = h;
  }

  /** Refresh numeric fields (positions change while dragging) without rebuilding the panel. */
  function refreshPropsValues() {
    const s = state.sel;
    if (!s || !state.doc) return;
    const obj = s.kind === 'node' ? M.nodeById(state.doc, s.id) : s.kind === 'lane' ? M.laneById(state.doc, s.id)
      : s.kind === 'note' ? M.noteById(state.doc, s.id) : s.kind === 'region' ? M.regionById(state.doc, s.id)
      : state.doc.edges.find(e => e.id === s.id);
    if (!obj) { validateSelection(); renderProps(); return; }
    $$('#props input[type=number]').forEach(inp => {
      if (document.activeElement === inp) return;
      const v = obj[inp.dataset.field];
      if (Number.isFinite(v)) inp.value = r1(v);
    });
    const laneSel = $('#props select[data-field="lane"]');
    if (laneSel && document.activeElement !== laneSel && obj.lane !== undefined) {
      laneSel.value = obj.lane;
    }
  }

  const propsBox = $('#props');
  propsBox.addEventListener('focusin', () => { fieldBefore = snapshot(); });
  propsBox.addEventListener('input', e => {
    const f = e.target.dataset.field;
    const s = state.sel;
    if (!f || !s) return;
    // live preview for text
    if (s.kind === 'node' && (f === 'label' || f === 'objectType' || f === 'state')) { M.updateNode(state.doc, s.id, { [f]: e.target.value }); afterChange(); }
    if (s.kind === 'edge' && (f === 'label' || f === 'constraint' || f === 'name')) { const ed = state.doc.edges.find(x => x.id === s.id); ed[f] = e.target.value || undefined; requestRender(); }
    if (s.kind === 'lane' && f === 'name') { M.laneById(state.doc, s.id).name = e.target.value; requestRender(); }
    if (s.kind === 'note' && f === 'text') { M.updateNote(state.doc, s.id, { text: e.target.value }); afterChange(); }
    if (s.kind === 'region' && f === 'label') { M.updateRegion(state.doc, s.id, { label: e.target.value }); afterChange(); }
  });
  propsBox.addEventListener('change', e => {
    const f = e.target.dataset.field;
    const s = state.sel;
    if (!f || !s) return;
    const doc = state.doc;
    const before = fieldBefore || snapshot();
    const val = e.target.value;
    try {
      if (s.kind === 'node') {
        const n = M.nodeById(doc, s.id);
        if (f === 'x' || f === 'y') M.moveNode(doc, s.id, f === 'x' ? +val : n.x, f === 'y' ? +val : n.y);
        else if (f === 'width' || f === 'height') { n[f] = Math.max(4, +val || n[f]); M.updateEdgesForNode(doc, s.id); }
        else if (f === 'pins') M.setPins(doc, s.id, parsePins(val, n.pins));
        else if (f === 'region') M.setNodeRegion(doc, s.id, val || null);
        else if (['objectType', 'state', 'keyword', 'joinSpec', 'orientation'].includes(f)) {
          if (val) M.updateNode(doc, s.id, { [f]: val });
          else { delete n[f]; M.updateNode(doc, s.id, { type: n.type }); }
        } else M.updateNode(doc, s.id, { [f]: val });
      } else if (s.kind === 'edge') {
        const ed = doc.edges.find(x => x.id === s.id);
        if (val) ed[f] = val; else delete ed[f];
        if (f === 'sourcePin' || f === 'targetPin') M.resetEdge(doc, ed);
      } else if (s.kind === 'lane') {
        if (f === 'name') M.laneById(doc, s.id).name = val || '(unnamed)';
        if (f === 'width') M.resizeLane(doc, s.id, +val);
      } else if (s.kind === 'note') {
        M.updateNote(doc, s.id, { [f]: val });
      } else if (s.kind === 'region') {
        M.updateRegion(doc, s.id, { [f]: val });
      }
    } catch (err) { toast(err.message, 5000); return; }
    commit(before);
    fieldBefore = snapshot();
    if (['type', 'lane', 'region', 'pins', 'kind', 'orientation'].includes(f)) renderProps();
  });
  propsBox.addEventListener('click', e => {
    const cmd = e.target.dataset && e.target.dataset.cmd;
    const s = state.sel;
    if (!cmd || !s) return;
    const doc = state.doc;
    switch (cmd) {
      case 'delete': deleteSelection(); break;
      case 'connect-from': setMode('connect'); state.connectFrom = s.id; $('#mode-hint').textContent = 'Click the target node (Esc to cancel).'; render(); break;
      case 'autosize': mutate(() => { const n = M.nodeById(doc, s.id); delete n.width; delete n.height; M.updateNode(doc, s.id, { type: n.type }); }); renderProps(); break;
      case 'add-note': {
        const q = mutate(() => M.addNote(doc, { text: 'Note', attachTo: s.id }));
        select('note', q.id); render(); focusField('text');
        break;
      }
      case 'new-region': {
        const r = mutate(() => { const reg = M.addRegion(doc, { kind: e.target.dataset.kind, members: [] }); M.setNodeRegion(doc, s.id, reg.id); return reg; });
        select('region', r.id); render();
        toast('Region created. Use node properties to add members.');
        break;
      }
      case 'reset-edge': mutate(() => M.resetEdge(doc, doc.edges.find(x => x.id === s.id))); renderProps(); break;
      case 'reverse-edge': mutate(() => {
        const ed = doc.edges.find(x => x.id === s.id);
        const t = ed.from; ed.from = ed.to; ed.to = t;
        const sp = ed.sourcePin; if (ed.targetPin) ed.sourcePin = ed.targetPin; else delete ed.sourcePin;
        if (sp) ed.targetPin = sp; else delete ed.targetPin;
        M.resetEdge(doc, ed);
      }); renderProps(); break;
      case 'lane-left': case 'lane-right': mutate(() => M.moveLane(doc, s.id, cmd === 'lane-left' ? -1 : 1)); renderProps(); break;
    }
  });

  // ---------------------------------------------------------- metrics --
  let metricsTimer = 0;
  function scheduleMetrics() { clearTimeout(metricsTimer); metricsTimer = setTimeout(renderMetrics, 120); }
  function renderMetrics() {
    const doc = state.doc;
    if (!doc) return;
    const m = AL.computeMetrics(doc);
    const a = doc.meta.autoMetrics;
    const rows = [
      ['Edge crossings', 'crossings', 'lower'], ['Edges through nodes', 'edgeNodeIntersections', 'zero'], ['Node overlaps', 'nodeOverlaps', 'zero'],
      ['Nodes outside swimlanes', 'nodesOutsideLane', 'zero'], ['Upward edges (loops)', 'upwardEdges'], ['Bends', 'bends', 'lower'],
      ['Total edge length', 'totalEdgeLength', 'lower'], ['Swimlane span', 'laneSpan', 'lower'],
    ];
    let h = `<tr><td></td><td class="cur muted small" style="font-weight:400">Current</td>${a ? '<td class="auto muted small">Auto Layout</td>' : ''}</tr>`;
    for (const [label, key, rule] of rows) {
      const cls = rule === 'zero' && m[key] > 0 ? 'bad' : (rule === 'lower' && a && m[key] < a[key]) ? 'good' : (rule === 'lower' && a && m[key] > a[key] && key === 'crossings') ? 'bad' : '';
      h += `<tr class="${cls}"><td>${label}</td><td class="cur">${m[key].toLocaleString()}</td>${a ? `<td class="auto muted">${(a[key] ?? '-').toLocaleString()}</td>` : ''}</tr>`;
    }
    h += `<tr><td>Nodes / Edges / Swimlanes</td><td class="cur">${m.nodes} / ${m.edges} / ${m.lanes}</td>${a ? '<td></td>' : ''}</tr>`;
    $('#metrics').innerHTML = h;
    const L = doc.meta.lastAutoLayout;
    const laneName = id => { const l = M.laneById(doc, id); return l ? l.name : id; };
    $('#layout-info').innerHTML = L ? `Last automatic layout: ${L.layers} layers, ${L.dummyNodes} dummy nodes, ${L.reversedEdges} reversed feedback edges.
      Swimlane search (${L.laneSearch}) evaluated ${L.candidatesEvaluated} orders in ${L.timeMs} ms.<br>
      Input order: ${L.laneOrderInput.map(laneName).map(esc).join(' → ')}<br>Best order: ${L.laneOrder.map(laneName).map(esc).join(' → ')}` : '';
  }

  function updateStatus() {
    const doc = state.doc;
    const st = { auto: 'Automatic layout', structured: 'Structured layout (PrettyAD)', modified: 'Manually edited', restored: 'Restored from saved file' }[doc.meta.layoutState] || '';
    $('#doc-status').textContent = `${st}${state.dirty ? ' · Unsaved changes' : ' · Saved'}`;
    if (document.activeElement !== $('#doc-name')) $('#doc-name').value = state.name;
  }

  // --------------------------------------------------- file operations --
  function loadInput(data, name, quiet, loadOpts) {
    let res;
    try { res = M.prepare(data, layoutOptions()); } catch (err) { toast('Could not load: ' + err.message, 5000); return false; }
    state.doc = res.doc;
    state.name = name || (res.doc.meta && res.doc.meta.name) || 'untitled';
    state.undo = []; state.redo = []; state.sel = null; state.mode = 'select';
    state.dirty = loadOpts && loadOpts.clean ? false : res.mode !== 'restored';
    if (res.mode === 'auto') res.doc.meta.autoMetrics = AL.computeMetrics(res.doc);
    renderProps(); afterChange();
    clearTimeout(metricsTimer);
    renderMetrics();
    fit();
    if (!quiet) {
      const msg = {
        restored: 'Restored the saved layout without re-layout.',
        partial: 'Restored the layout and positioned nodes with missing coordinates.',
        auto: `Applied automatic layout to data without coordinates (${res.doc.meta.lastAutoLayout ? res.doc.meta.lastAutoLayout.timeMs + ' ms' : ''})`,
      }[res.mode];
      toast(msg + (res.warnings.length ? `. See the console for ${res.warnings.length} warnings.` : ''), 4200);
    }
    if (res.warnings.length) console.warn('Import warnings:\n' + res.warnings.join('\n'));
    return true;
  }
  function layoutOptions() { return { laneOrder: $('#opt-lanes').checked ? 'optimize' : 'keep' }; }
  function confirmDiscard() { return !state.dirty || confirm('Discard unsaved changes?'); }

  async function save() {
    const name = ST.safeName($('#doc-name').value || state.name);
    state.name = name;
    state.doc.meta.name = name;
    try {
      const res = await ST.save(name, M.serialize(state.doc));
      state.dirty = false;
      updateStatus();
      toast(`Saved "${res.name}" to ${res.where.join(' and ')}`);
    } catch (err) { toast(err.message, 5000); }
  }

  async function openDialog() {
    const dlg = $('#open-dialog');
    const ul = $('#saved-list');
    ul.innerHTML = '<li class="muted">Loading…</li>';
    dlg.showModal();
    const items = await ST.list();
    ul.innerHTML = items.length ? items.map(it => `<li><div><b>${esc(it.name)}</b><div class="src">${it.sources.map(s => s === 'server' ? 'Server' : 'Browser').join(' + ')} · ${esc(it.savedAt ? new Date(it.savedAt).toLocaleString() : '')}</div></div>
      <span><button type="button" data-open="${esc(it.name)}">Open</button> <button type="button" data-del="${esc(it.name)}">Delete</button></span></li>`).join('')
      : '<li class="muted">No saved diagrams.</li>';
  }
  $('#saved-list').addEventListener('click', async e => {
    const o = e.target.dataset.open, d = e.target.dataset.del;
    if (o) {
      if (!confirmDiscard()) return;
      try {
        if (loadInput(await ST.load(o), o)) {
          sampleSel.value = '';
          lastSampleValue = '';
          $('#open-dialog').close();
        }
      } catch (err) { toast(err.message); }
    } else if (d && confirm(`Delete "${d}"?`)) {
      await ST.remove(d); openDialog();
    }
  });

  $('#file-input').addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f || !confirmDiscard()) return;
    try {
      const data = JSON.parse(await f.text());
      if (loadInput(data, ST.safeName(f.name.replace(/\.json$/i, '')))) {
        sampleSel.value = '';
        lastSampleValue = '';
      }
    } catch (err) { toast('Invalid JSON: ' + err.message, 5000); }
  });

  function runAutoLayout() {
    if (state.doc.meta.layoutState === 'modified' && !confirm('Run automatic layout and replace manual positions? You can undo this change.')) return;
    let info;
    mutate(() => {
      info = M.autoLayout(state.doc, layoutOptions());
      state.doc.meta.autoMetrics = AL.computeMetrics(state.doc);
    }, { keepState: true });
    fit();
    toast(`Automatic layout: ${state.doc.meta.autoMetrics.crossings} crossings, ${info.layers} layers, ${info.candidatesEvaluated} swimlane orders evaluated (${info.timeMs} ms).`, 4500);
  }

  /**
   * PrettyAD's structured layout, rebuilt from the process algebra the
   * diagram was created from. If the structure is unchanged, only positions
   * and routes are replaced (text edits are kept).
   */
  function runStructuredLayout() {
    const src = state.doc.meta.source;
    if (!src || !src.processAlgebra) return;
    let fresh;
    try { fresh = M.prepare(UML.fromProcessAlgebra(src.processAlgebra, src.context, 'structured')).doc; } catch (err) { toast('Structured layout failed: ' + err.message, 5000); return; }
    const doc = state.doc;
    const ids = list => list.map(o => o.id).sort().join('\u0001');
    const same = ids(doc.nodes) === ids(fresh.nodes) && ids(doc.edges) === ids(fresh.edges) && ids(doc.lanes) === ids(fresh.lanes);
    if (!same && !confirm('Rebuild the diagram from its original process algebra? This removes elements added since import. You can undo this change.')) return;
    mutate(() => {
      if (same) {
        for (const l of doc.lanes) { const f = M.laneById(fresh, l.id); l.order = f.order; l.width = f.width; }
        for (const n of doc.nodes) { const f = M.nodeById(fresh, n.id); Object.assign(n, { x: f.x, y: f.y, width: f.width, height: f.height, lane: f.lane }); }
        for (const e of doc.edges) {
          const f = fresh.edges.find(x => x.id === e.id);
          Object.assign(e, { sourcePort: f.sourcePort, targetPort: f.targetPort, waypoints: f.waypoints, manual: f.manual });
        }
        for (const q of doc.notes || []) { const f = M.noteById(fresh, q.id); if (f) Object.assign(q, { x: f.x, y: f.y }); }
      } else {
        fresh.meta = Object.assign({}, doc.meta, { source: src });
        state.doc = fresh;
      }
      state.doc.meta.layoutState = 'structured';
      delete state.doc.meta.autoMetrics;
    }, { keepState: true });
    validateSelection(); renderProps(); fit();
    toast('Applied structured layout (PrettyAD).');
  }

  // ------------------------------------------------- process algebra --
  const PA_EXAMPLES = UML.examples().filter(ex => !/^Invalid/.test(ex.category));
  const paDialog = $('#pa-dialog');
  function fillPA(ex) {
    $('#pa-source').value = ex.pa;
    $('#pa-context').value = JSON.stringify(ex.context || {}, null, 2);
    $('#pa-error').textContent = '';
  }
  function openPADialog(index) {
    const sel = $('#pa-example');
    if (!sel.options.length) {
      let h = '<option value="">Enter manually</option>', cat = null;
      UML.examples().forEach((ex, i) => {
        if (ex.category !== cat) { if (cat !== null) h += '</optgroup>'; cat = ex.category; h += `<optgroup label="${esc(cat)}">`; }
        h += `<option value="${i}">${esc(ex.name)}</option>`;
      });
      sel.innerHTML = h + '</optgroup>';
    }
    if (index != null) { sel.value = String(index); fillPA(UML.examples()[index]); }
    else if (!$('#pa-source').value) { sel.value = '0'; fillPA(UML.examples()[0]); }
    paDialog.showModal();
  }
  $('#pa-example').addEventListener('change', e => { if (e.target.value !== '') fillPA(UML.examples()[+e.target.value]); });
  /** Builds a document from process algebra; returns false (and shows why) on errors. */
  function loadProcessAlgebra(source, context, layout, name, loadOpts) {
    let input;
    try { input = UML.fromProcessAlgebra(source, context, layout); } catch (err) {
      const where = err.line ? ` (line ${err.line}, column ${err.column})` : '';
      return { error: `${err.stage === 'parse' || err.line ? 'Syntax error' : 'Semantic error'}${where}: ${err.message}` };
    }
    loadInput(input, name, true, loadOpts);
    state.doc.meta.layoutState = layout === 'structured' ? 'structured' : 'auto';
    state.dirty = loadOpts && loadOpts.clean ? false : true;
    updateStatus();
    clearTimeout(metricsTimer);
    renderMetrics();
    toast(layout === 'structured' ? 'Created from process algebra with PrettyAD structured layout.' : 'Created from process algebra with automatic layout.', 4000);
    return { ok: true };
  }
  $('#pa-load').addEventListener('click', () => {
    let context = {};
    const raw = $('#pa-context').value.trim();
    if (raw) {
      try { context = JSON.parse(raw); } catch (err) { $('#pa-error').textContent = 'Invalid interaction definitions JSON: ' + err.message; return; }
    }
    if (!confirmDiscard()) return;
    const layout = ($('input[name=pa-layout]:checked') || {}).value || 'structured';
    const sel = $('#pa-example');
    const name = sel.value !== '' ? 'pa-' + ST.safeName(UML.examples()[+sel.value].name).toLowerCase() : 'process-algebra';
    const res = loadProcessAlgebra($('#pa-source').value, context, layout, name);
    if (res.error) { $('#pa-error').textContent = res.error; return; }
    paDialog.close();
    $('#sample-select').value = '';
    lastSampleValue = '';
  });

  // ------------------------------------------------------------ toolbar --
  $('.toolbar').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    switch (b.dataset.action) {
      case 'random': {
        if (!confirmDiscard()) return;
        const seed = Math.floor(Math.random() * 100000);
        const d = SAMPLES.randomDiagram({ nodes: 30, edges: 40, lanes: 4, loops: 2, seed });
        loadInput(d, d.name, false, { clean: true });
        $('#sample-select').value = '';
        lastSampleValue = '';
        break;
      }
      case 'process-algebra': openPADialog(); break;
      case 'auto-layout': runAutoLayout(); break;
      case 'structured-layout': runStructuredLayout(); break;
      case 'mode-add-node': setMode(state.mode === 'addNode' ? 'select' : 'addNode'); break;
      case 'mode-connect': setMode(state.mode === 'connect' ? 'select' : 'connect'); break;
      case 'add-lane': {
        const l = mutate(() => M.addLane(state.doc, 'New Swimlane ' + (state.doc.lanes.length + 1)));
        select('lane', l.id); render(); focusField('name');
        break;
      }
      case 'add-note': {
        const s = state.sel;
        const attach = s && (s.kind === 'node' || s.kind === 'region') ? s.id : undefined;
        const q = mutate(() => M.addNote(state.doc, { text: 'Note', attachTo: attach }));
        select('note', q.id); render(); focusField('text');
        break;
      }
      case 'delete': deleteSelection(); break;
      case 'undo': undo(); break;
      case 'redo': redo(); break;
      case 'save': save(); break;
      case 'open': openDialog(); break;
      case 'import': $('#file-input').click(); break;
      case 'export-json': exportJSON(); break;
      case 'export-svg': exportSVG(); break;
      case 'export-png': exportPNG(); break;
      case 'zoom-in': zoomBy(1.18); break;
      case 'zoom-out': zoomBy(1 / 1.18); break;
      case 'fit': fit(); break;
    }
  });
  const sampleSel = $('#sample-select');
  let lastSampleValue = 'order-fulfilment';
  sampleSel.innerHTML = '<option value="">—</option><optgroup label="Graph Data (Automatic Layout)">' +
    SAMPLES.list.map(s => `<option value="${s.name}">${esc(s.title)}</option>`).join('') + '</optgroup>' +
    '<optgroup label="Process Algebra Presets (Structured Layout)">' +
    PA_EXAMPLES.map(ex => `<option value="pa:${UML.examples().indexOf(ex)}">${esc(ex.name)}</option>`).join('') + '</optgroup>';
  function loadSample(value) {
    if (value.startsWith('pa:')) {
      const ex = UML.examples()[+value.slice(3)];
      if (!ex) return false;
      const res = loadProcessAlgebra(ex.pa, ex.context, 'structured', 'pa-' + ST.safeName(ex.name).toLowerCase(), { clean: true });
      if (res.error) toast(res.error, 6000);
      return !res.error;
    }
    return loadInput(SAMPLES.get(value), value, false, { clean: true });
  }
  sampleSel.addEventListener('change', () => {
    if (!sampleSel.value) return;
    if (!confirmDiscard()) { sampleSel.value = lastSampleValue; return; }
    if (loadSample(sampleSel.value)) lastSampleValue = sampleSel.value;
    else sampleSel.value = lastSampleValue;
  });
  $('#doc-name').addEventListener('change', e => { state.name = ST.safeName(e.target.value); state.dirty = true; updateStatus(); });
  const onResize = () => { if (!destroyed) requestRender(); };
  window.addEventListener('resize', onResize);

  // ------------------------------------------------------------ startup --
  (async function start() {
    sampleSel.value = 'order-fulfilment';
    lastSampleValue = 'order-fulfilment';
    loadInput(SAMPLES.get('order-fulfilment'), 'order-fulfilment', true, { clean: true });
  }());

  function importJsonText(text, filename) {
    const data = JSON.parse(text);
    const baseName = ST.safeName(String(filename || 'activity').replace(/\.json$/i, ''));
    const ok = loadInput(data, baseName);
    if (ok) {
      sampleSel.value = '';
      lastSampleValue = '';
    }
    return ok;
  }

  return {
    render,
    fit,
    importJsonText,
    destroy() {
      destroyed = true;
      clearTimeout(toastTimer);
      clearTimeout(metricsTimer);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    },
  };
};
