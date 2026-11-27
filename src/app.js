import { Stroke, BRUSHES } from './brush.js';
import { createBattle } from './battle.js';
import {
  clamp, hexToRgb, rgbToHex, hsvToRgb, rgbToHsv, rgba,
  cloneCanvas, downloadBlob, safeFilename,
} from './utils.js';

const $ = (sel) => document.querySelector(sel);

const stage = $('#stage');
const boardWrap = $('#boardWrap');
const board = $('#board');
const overlay = $('#overlay');
const bctx = board.getContext('2d');
const octx = overlay.getContext('2d');

const ui = {
  docName: $('#docName'),
  docSize: $('#docSize'),
  stageBadge: $('#stageBadge'),
  stageHint: $('#stageHint'),
  brushCursor: $('#brushCursor'),
  undoBtn: $('#undoBtn'),
  redoBtn: $('#redoBtn'),
  zoomLabel: $('#zoomLabel'),
  colorChip: $('#colorChip'),
  svCanvas: $('#svCanvas'),
  svCursor: $('#svCursor'),
  hueRange: $('#hueRange'),
  hexInput: $('#hexInput'),
  swatches: $('#swatches'),
  opacityRange: $('#opacityRange'),
  opacityVal: $('#opacityVal'),
  toolName: $('#toolName'),
  sizeRange: $('#sizeRange'),
  sizeVal: $('#sizeVal'),
  flowRange: $('#flowRange'),
  flowVal: $('#flowVal'),
  hardRange: $('#hardRange'),
  hardVal: $('#hardVal'),
  symmetry: $('#symmetryToggle'),
  pressure: $('#pressureToggle'),
  layerList: $('#layerList'),
  layerCount: $('#layerCount'),
  blendSelect: $('#blendSelect'),
  layerOpacity: $('#layerOpacity'),
  layerOpacityVal: $('#layerOpacityVal'),
  toasts: $('#toasts'),
  side: $('#side'),
  brushPreview: $('#brushPreview'),
  exportMenu: $('#exportMenu'),
  newDialog: $('#newDialog'),
  helpDialog: $('#helpDialog'),
  confirmDialog: $('#confirmDialog'),
  confirmText: $('#confirmText'),
  openFile: $('#openFile'),
};

const project = {
  name: 'Без названия',
  w: 2400,
  h: 1600,
  layers: [],
  activeId: null,
};

const state = {
  tool: 'brush',
  h: 258,
  s: 0.05,
  v: 0.93,
  rgb: [233, 233, 242],
  brush: {
    type: 'round',
    size: 24,
    flow: 0.85,
    opacity: 1,
    hardness: 0.7,
    symmetry: false,
    pressure: true,
  },
  zoom: 1,
  panX: 0,
  panY: 0,
  spaceDown: false,
  dirty: false,
};

const history = { stack: [], index: 0 };
let layerSeq = 0;
let activeStroke = null;
let activeShape = null;
let eyedropPointer = null;
let panning = null;
let pinch = null;
const pointers = new Map();
let renderQueued = false;
let hasDrawn = false;

const PALETTE = [
  '#0e1014', '#ffffff', '#e9e9f2', '#ff6b6b',
  '#ffa94d', '#ffd43b', '#69db7c', '#38d9a9',
  '#4dabf7', '#7c6cff', '#da77f2', '#ff7ac8',
  '#f783ac', '#a9805c', '#495057', '#868e96',
];

const BLEND_LABELS = {
  'source-over': 'Обычный',
  multiply: 'Умножение',
  screen: 'Экран',
  overlay: 'Перекрытие',
  'soft-light': 'Мягкий свет',
  'hard-light': 'Жёсткий свет',
  'color-dodge': 'Осветление',
  darken: 'Тёмный',
  lighten: 'Светлый',
  lighter: 'Сложение',
};

const toolLabels = {
  brush: 'Кисть', eraser: 'Ластик', fill: 'Заливка', line: 'Линия',
  rect: 'Прямоугольник', ellipse: 'Эллипс', eyedropper: 'Пипетка', pan: 'Перемещение',
};

/* ---------------- brushes ---------------- */

const BRUSH_STORE = 'pigment.customBrushes.v1';
let customBrushes = [];

function loadCustomBrushes() {
  try {
    const raw = JSON.parse(localStorage.getItem(BRUSH_STORE) || '[]');
    if (Array.isArray(raw)) {
      customBrushes = raw.filter((b) => b && typeof b.name === 'string' && b.params).slice(0, 24);
    }
  } catch {
    customBrushes = [];
  }
}

function persistCustomBrushes() {
  try {
    localStorage.setItem(BRUSH_STORE, JSON.stringify(customBrushes));
  } catch {
    toast('Не удалось сохранить кисть: хранилище переполнено');
  }
}

function customPresetOf(entry) {
  const base = BRUSHES[entry.base] || BRUSHES.round;
  return { ...base, ...entry.params, label: entry.name, custom: true };
}

function presetFor(type) {
  if (BRUSHES[type]) return BRUSHES[type];
  const entry = customBrushes.find((b) => `c_${b.id}` === type);
  return entry ? customPresetOf(entry) : BRUSHES.round;
}

/* ---------------- layers ---------------- */

function createLayer({ name, fill, canvas } = {}) {
  const c = canvas || document.createElement('canvas');
  if (!canvas) {
    c.width = project.w;
    c.height = project.h;
  }
  const layer = {
    id: `l${++layerSeq}`,
    name: name || `Слой ${layerSeq}`,
    canvas: c,
    ctx: c.getContext('2d'),
    visible: true,
    opacity: 1,
    blend: 'source-over',
  };
  if (fill) {
    layer.ctx.fillStyle = fill;
    layer.ctx.fillRect(0, 0, c.width, c.height);
  }
  return layer;
}

function activeLayer() {
  return project.layers.find((l) => l.id === project.activeId) || project.layers[project.layers.length - 1];
}

function setActive(id) {
  if (!project.layers.some((l) => l.id === id)) return;
  project.activeId = id;
  renderLayers();
  updateLayerControls();
}

/* ---------------- render ---------------- */

function renderComposite() {
  bctx.setTransform(1, 0, 0, 1, 0, 0);
  bctx.clearRect(0, 0, project.w, project.h);
  for (const layer of project.layers) {
    if (!layer.visible) continue;
    bctx.globalAlpha = layer.opacity;
    bctx.globalCompositeOperation = layer.blend;
    bctx.drawImage(layer.canvas, 0, 0);
  }
  bctx.globalAlpha = 1;
  bctx.globalCompositeOperation = 'source-over';
}

function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderComposite();
  });
}

function applyView() {
  boardWrap.style.transform = `translate(-50%, -50%) translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
  const pct = Math.round(state.zoom * 100);
  ui.zoomLabel.textContent = `${pct}%`;
  updateBrushCursorSize();
}

function fitView() {
  const rect = stage.getBoundingClientRect();
  const pad = Math.min(120, Math.max(48, rect.width * 0.08));
  const z = Math.min((rect.width - pad) / project.w, (rect.height - pad) / project.h, 1.6);
  state.zoom = Math.max(0.05, z);
  state.panX = 0;
  state.panY = 0;
  applyView();
}

function zoomAt(factor, clientX, clientY) {
  const rect = stage.getBoundingClientRect();
  const px = clientX - rect.left - rect.width / 2;
  const py = clientY - rect.top - rect.height / 2;
  const docX = (px - state.panX) / state.zoom + project.w / 2;
  const docY = (py - state.panY) / state.zoom + project.h / 2;
  const next = clamp(state.zoom * factor, 0.04, 8);
  state.zoom = next;
  state.panX = px - next * (docX - project.w / 2);
  state.panY = py - next * (docY - project.h / 2);
  applyView();
}

/* ---------------- history ---------------- */

function pushHistory(entry) {
  if (history.index < history.stack.length) history.stack.length = history.index;
  history.stack.push(entry);
  if (history.stack.length > 60) history.stack.shift();
  history.index = history.stack.length;
  updateHistoryButtons();
  state.dirty = true;
  updateTitle();
}

function undo() {
  if (history.index <= 0) return;
  history.index -= 1;
  history.stack[history.index].undo();
  updateHistoryButtons();
}

function redo() {
  if (history.index >= history.stack.length) return;
  history.stack[history.index].redo();
  history.index += 1;
  updateHistoryButtons();
}

function updateHistoryButtons() {
  ui.undoBtn.disabled = history.index <= 0;
  ui.redoBtn.disabled = history.index >= history.stack.length;
}

function afterPixelsChanged(layer) {
  requestRender();
  updateThumb(layer);
}

function regionOf(bounds, pad = 2) {
  const x = clamp(Math.floor(bounds.x0 - pad), 0, project.w);
  const y = clamp(Math.floor(bounds.y0 - pad), 0, project.h);
  const x2 = clamp(Math.ceil(bounds.x1 + pad), 0, project.w);
  const y2 = clamp(Math.ceil(bounds.y1 + pad), 0, project.h);
  return { x, y, w: Math.max(0, x2 - x), h: Math.max(0, y2 - y) };
}

function commitPixels(layer, beforeCanvas, region, label) {
  if (region.w < 1 || region.h < 1) return;
  const beforeCtx = beforeCanvas.getContext('2d');
  const beforeCrop = beforeCtx.getImageData(region.x, region.y, region.w, region.h);
  const afterCrop = layer.ctx.getImageData(region.x, region.y, region.w, region.h);
  pushHistory({
    label,
    undo() {
      layer.ctx.putImageData(beforeCrop, region.x, region.y);
      afterPixelsChanged(layer);
    },
    redo() {
      layer.ctx.putImageData(afterCrop, region.x, region.y);
      afterPixelsChanged(layer);
    },
  });
}

/* ---------------- color ---------------- */

function syncColorUI() {
  const hex = rgbToHex(...state.rgb);
  if (document.activeElement !== ui.hexInput) ui.hexInput.value = hex.slice(1);
  ui.colorChip.style.background = hex;
  ui.hueRange.value = String(Math.round(state.h));
  ui.svCursor.style.left = `${state.s * 100}%`;
  ui.svCursor.style.top = `${(1 - state.v) * 100}%`;
  drawSV();
}

function drawSV() {
  const canvas = ui.svCanvas;
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = Math.max(1, Math.round(rect.width * dpr));
  const H = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = `hsl(${state.h}, 100%, 50%)`;
  ctx.fillRect(0, 0, W, H);
  const white = ctx.createLinearGradient(0, 0, W, 0);
  white.addColorStop(0, 'rgba(255,255,255,1)');
  white.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = white;
  ctx.fillRect(0, 0, W, H);
  const black = ctx.createLinearGradient(0, 0, 0, H);
  black.addColorStop(0, 'rgba(0,0,0,0)');
  black.addColorStop(1, 'rgba(0,0,0,1)');
  ctx.fillStyle = black;
  ctx.fillRect(0, 0, W, H);
}

function setColorRgb(rgb) {
  state.rgb = rgb.map((v) => clamp(Math.round(v), 0, 255));
  const [h, s, v] = rgbToHsv(...state.rgb);
  state.h = h;
  state.s = s;
  state.v = v;
  syncColorUI();
  drawBrushPreview();
}

function updateColorFromHSV() {
  state.rgb = hsvToRgb(state.h, state.s, state.v).map((v) => Math.round(clamp(v, 0, 255)));
  syncColorUI();
  drawBrushPreview();
}

/* ---------------- swatches ---------------- */

function buildSwatches() {
  ui.swatches.textContent = '';
  for (const hex of PALETTE) {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.type = 'button';
    b.style.background = hex;
    b.title = hex;
    b.addEventListener('click', () => setColorRgb(hexToRgb(hex)));
    ui.swatches.appendChild(b);
  }
}

/* ---------------- brush preview ---------------- */

function paintPreview(canvas, options) {
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = Math.max(1, Math.round((rect.width || 240) * dpr));
  const H = Math.max(1, Math.round((rect.height || 58) * dpr));
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(255,255,255,0.045)';
  ctx.fillRect(0, 0, W, H);
  const preview = new Stroke(ctx, { ...options, rgb: state.rgb, erase: false, mirrorAt: null });
  const x0 = 18 * dpr;
  const x1 = W - 18 * dpr;
  const y = H / 2;
  const steps = 70;
  preview.begin(x0, y, 0.25);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const x = x0 + (x1 - x0) * t;
    const wave = Math.sin(t * Math.PI * 1.6) * H * 0.14;
    const pressure = 0.25 + 0.75 * Math.sin(t * Math.PI);
    preview.move(x, y + wave, pressure);
  }
  preview.end();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

function drawBrushPreview() {
  const p = presetFor(state.brush.type);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  paintPreview(ui.brushPreview, {
    size: clamp(state.brush.size, 2, 40) * dpr * 0.7,
    flow: state.brush.flow * state.brush.opacity,
    hardness: state.brush.hardness,
    spacing: p.spacing,
    pressureSize: p.pressureSize,
    pressureFlow: p.pressureFlow,
    jitter: p.jitter,
    scatter: p.scatter || 0,
    grain: p.grain,
    shape: p.shape || 'round',
    aspect: p.aspect || 1,
    angle: p.angle || 0,
  });
}

/* ---------------- layers UI ---------------- */

const layerEls = new Map();

function renderLayers() {
  ui.layerList.textContent = '';
  layerEls.clear();

  [...project.layers].reverse().forEach((layer) => {
    const item = document.createElement('div');
    item.className = `layer-item${layer.id === project.activeId ? ' active' : ''}`;
    item.dataset.id = layer.id;

    const thumb = document.createElement('canvas');
    thumb.className = 'layer-thumb';
    thumb.width = 92;
    thumb.height = 66;
    drawThumb(thumb, layer);

    const meta = document.createElement('div');
    meta.className = 'layer-meta';
    const name = document.createElement('div');
    name.className = 'layer-name';
    name.textContent = layer.name;
    const sub = document.createElement('div');
    sub.className = 'layer-sub';
    const op = Math.round(layer.opacity * 100);
    sub.textContent = `${BLEND_LABELS[layer.blend] || 'Обычный'}${op < 100 ? ` · ${op}%` : ''}`;
    meta.append(name, sub);

    const eye = document.createElement('button');
    eye.className = `layer-eye${layer.visible ? '' : ' off'}`;
    eye.type = 'button';
    eye.title = layer.visible ? 'Скрыть слой' : 'Показать слой';
    eye.innerHTML = layer.visible
      ? '<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>'
      : '<svg viewBox="0 0 24 24"><path d="M3 3l18 18"/><path d="M10.6 6.1A10.9 10.9 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3.2 3.9M6.2 6.2C3.6 8 2 12 2 12s3.5 6 10 6a11 11 0 0 0 5.8-1.6"/></svg>';
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      layer.visible = !layer.visible;
      renderLayers();
      requestRender();
    });

    item.append(thumb, meta, eye);
    item.addEventListener('click', () => setActive(layer.id));
    ui.layerList.appendChild(item);
    layerEls.set(layer.id, { item, thumb });
  });

  const n = project.layers.length;
  ui.layerCount.textContent = `${n} ${n === 1 ? 'слой' : n < 5 ? 'слоя' : 'слоёв'}`;
}

function drawThumb(canvas, layer) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const scale = Math.min(canvas.width / layer.canvas.width, canvas.height / layer.canvas.height);
  const w = layer.canvas.width * scale;
  const h = layer.canvas.height * scale;
  ctx.drawImage(layer.canvas, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
}

function updateLayerSub(layer) {
  const entry = layerEls.get(layer.id);
  if (!entry) return;
  const sub = entry.item.querySelector('.layer-sub');
  if (!sub) return;
  const op = Math.round(layer.opacity * 100);
  sub.textContent = `${BLEND_LABELS[layer.blend] || 'Обычный'}${op < 100 ? ` · ${op}%` : ''}`;
}

function updateThumb(layer) {
  const entry = layerEls.get(layer.id);
  if (entry && entry.thumb) drawThumb(entry.thumb, layer);
}

function updateLayerControls() {
  const layer = activeLayer();
  if (!layer) return;
  ui.blendSelect.value = layer.blend;
  ui.layerOpacity.value = String(Math.round(layer.opacity * 100));
  ui.layerOpacityVal.textContent = `${Math.round(layer.opacity * 100)}%`;
}

/* ---------------- structural layer ops ---------------- */

function addLayer() {
  const layer = createLayer({ name: `Слой ${layerSeq + 1}` });
  const index = project.layers.findIndex((l) => l.id === project.activeId) + 1;
  const prevActive = project.activeId;
  project.layers.splice(index, 0, layer);
  project.activeId = layer.id;
  renderLayers();
  updateLayerControls();
  requestRender();
  pushHistory({
    label: 'Новый слой',
    undo() {
      project.layers = project.layers.filter((l) => l.id !== layer.id);
      project.activeId = prevActive;
      renderLayers();
      updateLayerControls();
      requestRender();
    },
    redo() {
      project.layers.splice(index, 0, layer);
      project.activeId = layer.id;
      renderLayers();
      updateLayerControls();
      requestRender();
    },
  });
}

function duplicateLayer() {
  const layer = activeLayer();
  if (!layer) return;
  const copy = createLayer({
    name: `${layer.name} копия`,
    canvas: cloneCanvas(layer.canvas),
  });
  copy.opacity = layer.opacity;
  copy.blend = layer.blend;
  const index = project.layers.findIndex((l) => l.id === layer.id) + 1;
  project.layers.splice(index, 0, copy);
  project.activeId = copy.id;
  renderLayers();
  updateLayerControls();
  requestRender();
  pushHistory({
    label: 'Дублировать слой',
    undo() {
      project.layers = project.layers.filter((l) => l.id !== copy.id);
      project.activeId = layer.id;
      renderLayers();
      updateLayerControls();
      requestRender();
    },
    redo() {
      project.layers.splice(index, 0, copy);
      project.activeId = copy.id;
      renderLayers();
      updateLayerControls();
      requestRender();
    },
  });
}

function deleteLayer() {
  if (project.layers.length <= 1) {
    toast('Нельзя удалить единственный слой');
    return;
  }
  const layer = activeLayer();
  const index = project.layers.findIndex((l) => l.id === layer.id);
  const prevActive = project.activeId;
  project.layers.splice(index, 1);
  project.activeId = project.layers[Math.max(0, index - 1)]?.id || project.layers[0].id;
  renderLayers();
  updateLayerControls();
  requestRender();
  pushHistory({
    label: 'Удалить слой',
    undo() {
      project.layers.splice(index, 0, layer);
      project.activeId = layer.id;
      renderLayers();
      updateLayerControls();
      requestRender();
    },
    redo() {
      project.layers = project.layers.filter((l) => l.id !== layer.id);
      project.activeId = prevActive;
      renderLayers();
      updateLayerControls();
      requestRender();
    },
  });
}

function clearLayer() {
  const layer = activeLayer();
  if (!layer) return;
  const before = cloneCanvas(layer.canvas);
  layer.ctx.clearRect(0, 0, project.w, project.h);
  afterPixelsChanged(layer);
  pushHistory({
    label: 'Очистить слой',
    undo() {
      layer.ctx.clearRect(0, 0, project.w, project.h);
      layer.ctx.drawImage(before, 0, 0);
      afterPixelsChanged(layer);
    },
    redo() {
      layer.ctx.clearRect(0, 0, project.w, project.h);
      afterPixelsChanged(layer);
    },
  });
}

function moveLayer(dir) {
  const layer = activeLayer();
  if (!layer) return;
  const from = project.layers.findIndex((l) => l.id === layer.id);
  const to = from + dir;
  if (to < 0 || to >= project.layers.length) return;
  project.layers.splice(from, 1);
  project.layers.splice(to, 0, layer);
  renderLayers();
  requestRender();
  pushHistory({
    label: 'Порядок слоёв',
    undo() {
      project.layers.splice(to, 1);
      project.layers.splice(from, 0, layer);
      renderLayers();
      requestRender();
    },
    redo() {
      project.layers.splice(from, 1);
      project.layers.splice(to, 0, layer);
      renderLayers();
      requestRender();
    },
  });
}

/* ---------------- coordinate helpers ---------------- */

function toDoc(clientX, clientY) {
  const r = board.getBoundingClientRect();
  return {
    x: (clientX - r.left) / r.width * project.w,
    y: (clientY - r.top) / r.height * project.h,
  };
}

function brushOptions() {
  const preset = presetFor(state.brush.type);
  return {
    size: state.brush.size,
    flow: state.brush.flow * state.brush.opacity,
    hardness: state.brush.hardness,
    spacing: preset.spacing,
    pressureSize: state.brush.pressure ? preset.pressureSize : 0.05,
    pressureFlow: state.brush.pressure ? preset.pressureFlow : 0,
    jitter: preset.jitter,
    grain: preset.grain,
    shape: preset.shape || 'round',
    aspect: preset.aspect || 1,
    angle: preset.angle || 0,
    scatter: preset.scatter || 0,
    rgb: state.rgb,
    erase: state.tool === 'eraser',
    mirrorAt: state.brush.symmetry ? project.w / 2 : null,
  };
}

function pressureOf(e) {
  if (!state.brush.pressure) return 1;
  if (e.pointerType === 'pen') return Math.max(0.08, e.pressure || 0.5);
  return 1;
}

/* ---------------- drawing ---------------- */

function beginStroke(e, point) {
  const layer = activeLayer();
  if (!layer) return;
  if (!layer.visible) {
    layer.visible = true;
    renderLayers();
  }
  const before = cloneCanvas(layer.canvas);
  const stroke = new Stroke(layer.ctx, brushOptions());
  stroke.begin(point.x, point.y, pressureOf(e));
  activeStroke = { stroke, layer, before };
  requestRender();
  if (!hasDrawn) {
    hasDrawn = true;
    ui.stageHint.classList.add('hide');
  }
}

function moveStroke(e) {
  if (!activeStroke) return;
  const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
  for (const ev of events.length ? events : [e]) {
    const pt = toDoc(ev.clientX, ev.clientY);
    activeStroke.stroke.move(pt.x, pt.y, pressureOf(ev));
  }
  requestRender();
  updateBrushCursor(e.clientX, e.clientY);
}

function finishStroke() {
  if (!activeStroke) return;
  const { stroke, layer, before } = activeStroke;
  const bounds = stroke.end();
  activeStroke = null;
  if (bounds) {
    const region = regionOf(bounds);
    commitPixels(layer, before, region, state.tool === 'eraser' ? 'Ластик' : 'Мазок');
    updateThumb(layer);
  }
  requestRender();
}

function abortStroke() {
  if (!activeStroke) return;
  const { layer, before } = activeStroke;
  activeStroke.stroke.end();
  activeStroke = null;
  layer.ctx.globalAlpha = 1;
  layer.ctx.globalCompositeOperation = 'source-over';
  layer.ctx.clearRect(0, 0, project.w, project.h);
  layer.ctx.drawImage(before, 0, 0);
  requestRender();
}

/* shapes */
function drawShape(ctx, tool, a, b, constrain) {
  ctx.save();
  ctx.strokeStyle = rgbToHex(...state.rgb);
  ctx.globalAlpha = state.brush.opacity;
  ctx.lineWidth = Math.max(1, state.brush.size);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  let ex = b.x;
  let ey = b.y;

  if (tool === 'line') {
    if (constrain) {
      const angle = Math.atan2(ey - a.y, ex - a.x);
      const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.hypot(ex - a.x, ey - a.y);
      ex = a.x + Math.cos(snapped) * len;
      ey = a.y + Math.sin(snapped) * len;
    }
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(ex, ey);
    ctx.stroke();
  } else if (tool === 'rect') {
    if (constrain) {
      const size = Math.max(Math.abs(ex - a.x), Math.abs(ey - a.y));
      ex = a.x + Math.sign(ex - a.x || 1) * size;
      ey = a.y + Math.sign(ey - a.y || 1) * size;
    }
    ctx.strokeRect(Math.min(a.x, ex), Math.min(a.y, ey), Math.abs(ex - a.x), Math.abs(ey - a.y));
  } else if (tool === 'ellipse') {
    if (constrain) {
      const size = Math.max(Math.abs(ex - a.x), Math.abs(ey - a.y));
      ex = a.x + Math.sign(ex - a.x || 1) * size;
      ey = a.y + Math.sign(ey - a.y || 1) * size;
    }
    const cx = (a.x + ex) / 2;
    const cy = (a.y + ey) / 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.abs(ex - a.x) / 2, Math.abs(ey - a.y) / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function beginShape(e, point) {
  const layer = activeLayer();
  if (!layer) return;
  if (!layer.visible) {
    layer.visible = true;
    renderLayers();
  }
  activeShape = {
    tool: state.tool,
    start: point,
    current: point,
    constrain: e.shiftKey,
    layer,
    before: cloneCanvas(layer.canvas),
  };
  octx.clearRect(0, 0, project.w, project.h);
}

function moveShape(e) {
  if (!activeShape) return;
  activeShape.current = toDoc(e.clientX, e.clientY);
  activeShape.constrain = e.shiftKey;
  octx.clearRect(0, 0, project.w, project.h);
  drawShape(octx, activeShape.tool, activeShape.start, activeShape.current, activeShape.constrain);
}

function finishShape() {
  if (!activeShape) return;
  const { layer, start, current, tool, constrain, before } = activeShape;
  activeShape = null;
  octx.clearRect(0, 0, project.w, project.h);
  drawShape(layer.ctx, tool, start, current, constrain);
  const pad = state.brush.size / 2 + 2;
  const bounds = {
    x0: Math.min(start.x, current.x) - pad,
    y0: Math.min(start.y, current.y) - pad,
    x1: Math.max(start.x, current.x) + pad,
    y1: Math.max(start.y, current.y) + pad,
  };
  const region = regionOf(bounds);
  commitPixels(layer, before, region, 'Фигура');
  updateThumb(layer);
  requestRender();
}

/* flood fill */
function floodFill(point) {
  const layer = activeLayer();
  if (!layer) return;
  const { w, h } = project;
  const x = Math.floor(point.x);
  const y = Math.floor(point.y);
  if (x < 0 || y < 0 || x >= w || y >= h) return;

  const before = cloneCanvas(layer.canvas);
  const img = layer.ctx.getImageData(0, 0, w, h);
  const data = img.data;
  const start = (y * w + x) * 4;
  const tr = data[start], tg = data[start + 1], tb = data[start + 2], ta = data[start + 3];

  const [fr, fg, fb] = state.rgb;
  const fa = Math.round(clamp(state.brush.opacity, 0, 1) * 255);
  if (tr === fr && tg === fg && tb === fb && ta === fa) return;

  const tol = 42;
  const visited = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const seed = y * w + x;
  stack[sp++] = seed;
  visited[seed] = 1;

  let minX = w, minY = h, maxX = -1, maxY = -1;
  let touched = 0;

  const matches = (p) => {
    const i = p * 4;
    return Math.abs(data[i] - tr) <= tol
      && Math.abs(data[i + 1] - tg) <= tol
      && Math.abs(data[i + 2] - tb) <= tol
      && Math.abs(data[i + 3] - ta) <= tol;
  };

  const paint = (p) => {
    const i = p * 4;
    const sa = fa / 255;
    if (sa >= 1) {
      data[i] = fr; data[i + 1] = fg; data[i + 2] = fb; data[i + 3] = 255;
      return;
    }
    const da = data[i + 3] / 255;
    const oa = sa + da * (1 - sa);
    if (oa === 0) return;
    data[i] = (fr * sa + data[i] * da * (1 - sa)) / oa;
    data[i + 1] = (fg * sa + data[i + 1] * da * (1 - sa)) / oa;
    data[i + 2] = (fb * sa + data[i + 2] * da * (1 - sa)) / oa;
    data[i + 3] = oa * 255;
  };

  while (sp > 0) {
    const p = stack[--sp];
    if (!matches(p)) continue;
    paint(p);
    touched += 1;
    const px = p % w;
    const py = (p / w) | 0;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;

    if (px > 0 && !visited[p - 1]) { visited[p - 1] = 1; if (matches(p - 1)) stack[sp++] = p - 1; }
    if (px < w - 1 && !visited[p + 1]) { visited[p + 1] = 1; if (matches(p + 1)) stack[sp++] = p + 1; }
    if (py > 0 && !visited[p - w]) { visited[p - w] = 1; if (matches(p - w)) stack[sp++] = p - w; }
    if (py < h - 1 && !visited[p + w]) { visited[p + w] = 1; if (matches(p + w)) stack[sp++] = p + w; }
  }

  if (!touched) return;
  layer.ctx.putImageData(img, 0, 0);
  const region = regionOf({ x0: minX, y0: minY, x1: maxX + 1, y1: maxY + 1 }, 0);
  commitPixels(layer, before, region, 'Заливка');
  updateThumb(layer);
  requestRender();
}

function pickColor(point) {
  const x = Math.floor(point.x);
  const y = Math.floor(point.y);
  if (x < 0 || y < 0 || x >= project.w || y >= project.h) return;
  const p = bctx.getImageData(x, y, 1, 1).data;
  if (p[3] === 0) return;
  setColorRgb([p[0], p[1], p[2]]);
}

/* ---------------- pointer handling ---------------- */

function stagePoint(e) {
  const r = stage.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function startPan(e) {
  panning = {
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    panX: state.panX,
    panY: state.panY,
    moved: false,
  };
  stage.setPointerCapture(e.pointerId);
  stage.style.cursor = 'grabbing';
  hideBrushCursor();
}

function onPointerDown(e) {
  if (e.button === 1 || e.button === 2) {
    if (e.button === 1) {
      e.preventDefault();
      startPan(e);
    }
    return;
  }
  if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;

  pointers.set(e.pointerId, stagePoint(e));

  if (pointers.size >= 2) {
    abortStroke();
    if (activeShape) {
      activeShape = null;
      octx.clearRect(0, 0, project.w, project.h);
    }
    panning = null;
    startPinch();
    return;
  }

  if (state.spaceDown || state.tool === 'pan') {
    startPan(e);
    return;
  }

  if (state.tool === 'eyedropper') {
    eyedropPointer = e.pointerId;
    stage.setPointerCapture(e.pointerId);
    pickColor(toDoc(e.clientX, e.clientY));
    return;
  }

  const point = toDoc(e.clientX, e.clientY);
  if (ui.side.classList.contains('open') && window.innerWidth <= 900) {
    ui.side.classList.remove('open');
    document.body.classList.remove('panel-open');
  }
  stage.setPointerCapture(e.pointerId);
  stage.style.cursor = 'crosshair';

  if (state.tool === 'fill') {
    floodFill(point);
    return;
  }
  if (state.tool === 'line' || state.tool === 'rect' || state.tool === 'ellipse') {
    beginShape(e, point);
    return;
  }
  beginStroke(e, point);
}

function onPointerMove(e) {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, stagePoint(e));

  if (pinch) {
    if (pointers.size >= 2) updatePinch();
    return;
  }

  if (panning && panning.pointerId === e.pointerId) {
    const dx = e.clientX - panning.startX;
    const dy = e.clientY - panning.startY;
    if (Math.abs(dx) + Math.abs(dy) > 2) panning.moved = true;
    state.panX = panning.panX + dx;
    state.panY = panning.panY + dy;
    applyView();
    return;
  }

  if (activeStroke) {
    moveStroke(e);
    return;
  }
  if (activeShape) {
    moveShape(e);
    return;
  }
  if (eyedropPointer === e.pointerId) {
    pickColor(toDoc(e.clientX, e.clientY));
    return;
  }

  updateBrushCursor(e.clientX, e.clientY);
}

function endInteractions(e) {
  pointers.delete(e.pointerId);

  if (pinch && pointers.size < 2) {
    pinch = null;
  }

  if (panning && panning.pointerId === e.pointerId) {
    panning = null;
    stage.style.cursor = '';
    if (e.pointerType !== 'mouse' || state.spaceDown || state.tool === 'pan') stage.style.cursor = '';
  }

  if (eyedropPointer === e.pointerId) eyedropPointer = null;
  if (activeStroke) finishStroke();
  if (activeShape) finishShape();
}

function startPinch() {
  const pts = [...pointers.values()];
  if (pts.length < 2) return;
  const [a, b] = pts;
  const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const rect = stage.getBoundingClientRect();
  const px = mid.x - rect.width / 2;
  const py = mid.y - rect.height / 2;
  pinch = {
    dist,
    zoom: state.zoom,
    panX: state.panX,
    panY: state.panY,
    docX: (px - state.panX) / state.zoom + project.w / 2,
    docY: (py - state.panY) / state.zoom + project.h / 2,
    px,
    py,
  };
}

function updatePinch() {
  const pts = [...pointers.values()];
  const [a, b] = pts;
  const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const rect = stage.getBoundingClientRect();
  const px = mid.x - rect.width / 2;
  const py = mid.y - rect.height / 2;
  const zoom = clamp(pinch.zoom * (dist / pinch.dist), 0.04, 8);
  state.zoom = zoom;
  state.panX = px - zoom * (pinch.docX - project.w / 2);
  state.panY = py - zoom * (pinch.docY - project.h / 2);
  applyView();
}

function onWheel(e) {
  e.preventDefault();
  const factor = Math.exp(-e.deltaY * 0.0015);
  zoomAt(factor, e.clientX, e.clientY);
}

/* ---------------- brush cursor ---------------- */

function updateBrushCursor(x, y) {
  const showTools = ['brush', 'eraser', 'line', 'rect', 'ellipse'];
  if (!showTools.includes(state.tool) || state.spaceDown || panning) {
    hideBrushCursor();
    return;
  }
  const size = state.brush.size * state.zoom;
  if (size < 3 || size > 1400) {
    hideBrushCursor();
    return;
  }
  ui.brushCursor.style.display = 'block';
  ui.brushCursor.style.width = `${size}px`;
  ui.brushCursor.style.height = `${size}px`;
  ui.brushCursor.style.left = `${x}px`;
  ui.brushCursor.style.top = `${y}px`;
}

function updateBrushCursorSize() {
  if (ui.brushCursor.style.display === 'block') {
    const size = state.brush.size * state.zoom;
    ui.brushCursor.style.width = `${size}px`;
    ui.brushCursor.style.height = `${size}px`;
  }
}

function hideBrushCursor() {
  ui.brushCursor.style.display = 'none';
}

/* ---------------- document ---------------- */

function setupDocSize() {
  board.width = project.w;
  board.height = project.h;
  overlay.width = project.w;
  overlay.height = project.h;
  boardWrap.style.width = `${project.w}px`;
  boardWrap.style.height = `${project.h}px`;
  ui.docSize.textContent = `${project.w} × ${project.h}`;
  ui.stageBadge.textContent = `${project.w} × ${project.h}`;
}

function newDocument(w, h, bg) {
  project.w = w;
  project.h = h;
  project.layers = [];
  project.activeId = null;
  history.stack = [];
  history.index = 0;
  hasDrawn = false;
  state.dirty = false;
  ui.stageHint.classList.remove('hide');

  if (bg === 'white' || bg === 'paper') {
    project.layers.push(createLayer({ name: 'Фон', fill: bg === 'paper' ? '#fbf7ef' : '#ffffff' }));
  }
  const layer = createLayer({ name: 'Слой 1' });
  project.layers.push(layer);
  project.activeId = layer.id;

  setupDocSize();
  renderLayers();
  updateLayerControls();
  renderComposite();
  updateHistoryButtons();
  fitView();
  drawBrushPreview();
  updateTitle();
}

function updateDocName() {
  project.name = ui.docName.value.trim() || 'Без названия';
  updateTitle();
}

function updateTitle() {
  document.title = `${project.name}${state.dirty ? ' •' : ''} — Pigment`;
}

/* ---------------- export & files ---------------- */

function compositeExport(withBackground) {
  const canvas = document.createElement('canvas');
  canvas.width = project.w;
  canvas.height = project.h;
  const ctx = canvas.getContext('2d');
  if (withBackground) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, project.w, project.h);
  }
  for (const layer of project.layers) {
    if (!layer.visible) continue;
    ctx.globalAlpha = layer.opacity;
    ctx.globalCompositeOperation = layer.blend;
    ctx.drawImage(layer.canvas, 0, 0);
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  return canvas;
}

function captureArtwork() {
  const full = compositeExport(true);
  const scale = Math.min(1, 900 / full.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(full.width * scale));
  canvas.height = Math.max(1, Math.round(full.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(full, 0, 0, canvas.width, canvas.height);
  let quality = 0.72;
  let url = canvas.toDataURL('image/jpeg', quality);
  while (url.length > 900000 && quality > 0.32) {
    quality -= 0.08;
    url = canvas.toDataURL('image/jpeg', quality);
  }
  return url.length <= 900000 ? url : null;
}

function exportImage(kind) {
  const withBg = kind !== 'png';
  const canvas = compositeExport(withBg);
  const type = kind === 'jpg' ? 'image/jpeg' : 'image/png';
  const ext = kind === 'jpg' ? 'jpg' : 'png';
  const base = safeFilename(project.name);
  canvas.toBlob((blob) => {
    if (!blob) {
      toast('Не удалось создать файл');
      return;
    }
    downloadBlob(blob, `${base}.${ext}`);
    toast(`Экспорт готов · ${project.w}×${project.h} ${ext.toUpperCase()}`);
  }, type, 0.92);
}

function saveProject() {
  const data = {
    app: 'pigment',
    version: 1,
    name: project.name,
    width: project.w,
    height: project.h,
    layers: project.layers.map((layer) => ({
      name: layer.name,
      visible: layer.visible,
      opacity: layer.opacity,
      blend: layer.blend,
      data: layer.canvas.toDataURL('image/png'),
    })),
  };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  downloadBlob(blob, `${safeFilename(project.name)}.pigment.json`);
  state.dirty = false;
  updateTitle();
  toast('Проект сохранён со слоями');
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function openProject(file) {
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (data.app !== 'pigment' || !Array.isArray(data.layers) || !data.layers.length) {
      throw new Error('not a pigment project');
    }
    const w = clamp(Number(data.width) || 0, 64, 4096);
    const h = clamp(Number(data.height) || 0, 64, 4096);
    if (!w || !h) throw new Error('bad size');

    project.w = w;
    project.h = h;
    project.layers = [];
    for (const entry of data.layers) {
      const layer = createLayer({ name: entry.name || 'Слой' });
      const img = await loadImage(entry.data);
      layer.ctx.drawImage(img, 0, 0, w, h);
      layer.visible = entry.visible !== false;
      layer.opacity = clamp(Number(entry.opacity) ?? 1, 0, 1);
      layer.blend = entry.blend || 'source-over';
      project.layers.push(layer);
    }
    project.activeId = project.layers[project.layers.length - 1].id;
    project.name = data.name || 'Без названия';
    ui.docName.value = project.name;
    history.stack = [];
    history.index = 0;
    state.dirty = false;
    setupDocSize();
    renderLayers();
    updateLayerControls();
    renderComposite();
    updateHistoryButtons();
    fitView();
    updateDocName();
    toast(`Проект открыт · ${project.layers.length} слоёв`);
  } catch (err) {
    console.error(err);
    toast('Это не файл проекта Pigment');
  }
}

/* ---------------- toast ---------------- */

let toastTimer = null;
function toast(message) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  ui.toasts.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .3s';
    setTimeout(() => el.remove(), 320);
  }, 2600);
  if (toastTimer) clearTimeout(toastTimer);
}

/* ---------------- tools & settings ---------------- */

function setTool(tool) {
  state.tool = tool;
  document.querySelectorAll('.tool[data-tool]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === tool);
  });
  ui.toolName.textContent = toolLabels[tool] || 'Кисть';
  stage.style.cursor = tool === 'pan' ? 'grab' : '';
  if (!['brush', 'eraser', 'line', 'rect', 'ellipse'].includes(tool)) hideBrushCursor();
}

function applyBrushType(type) {
  const preset = presetFor(type);
  state.brush.type = type;
  state.brush.hardness = preset.hardness;
  state.brush.flow = preset.flow;
  if (preset.custom && preset.size) state.brush.size = clamp(preset.size, 1, 300);
  document.querySelectorAll('.brush-type[data-brush]').forEach((b) => {
    b.classList.toggle('active', b.dataset.brush === type);
  });
  renderCustomBrushes();
  const chip = document.querySelector(`.brush-type[data-brush="${type}"]`);
  if (chip) chip.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  syncBrushUI();
  drawBrushPreview();
}

/* ---------------- custom brushes ---------------- */

let editingBrush = null;
const builder = { base: 'round', size: 24, flow: 85, hard: 70, space: 12, scatter: 0, jitter: 0, angle: 0, grain: false };

function renderCustomBrushes() {
  const list = $('#customBrushList');
  if (!list) return;
  list.textContent = '';
  if (!customBrushes.length) {
    const empty = document.createElement('span');
    empty.className = 'custom-empty';
    empty.textContent = 'Пока пусто — соберите свою кисть';
    list.appendChild(empty);
    return;
  }
  for (const entry of customBrushes) {
    const chip = document.createElement('div');
    const id = `c_${entry.id}`;
    chip.className = `custom-chip${state.brush.type === id ? ' active' : ''}`;
    chip.dataset.brush = id;
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'pick';
    pick.textContent = entry.name;
    pick.title = `${entry.name} · двойной клик — изменить`;
    pick.addEventListener('click', () => applyBrushType(id));
    pick.addEventListener('dblclick', () => openBrushBuilder(entry));
    const drop = document.createElement('button');
    drop.type = 'button';
    drop.className = 'drop';
    drop.textContent = '×';
    drop.title = 'Удалить кисть';
    drop.addEventListener('click', (e) => {
      e.stopPropagation();
      customBrushes = customBrushes.filter((b) => b.id !== entry.id);
      persistCustomBrushes();
      if (state.brush.type === id) applyBrushType('round');
      else renderCustomBrushes();
    });
    chip.append(pick, drop);
    list.appendChild(chip);
  }
}

function fillBaseOptions() {
  const sel = $('#cbBase');
  if (!sel) return;
  sel.textContent = '';
  Object.entries(BRUSHES).forEach(([id, p]) => {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = p.label;
    sel.appendChild(opt);
  });
}

function builderDefaults(base) {
  const p = BRUSHES[base] || BRUSHES.round;
  return {
    base,
    flow: Math.round(p.flow * 100),
    hard: Math.round(p.hardness * 100),
    space: Math.round(p.spacing * 100),
    scatter: Math.round((p.scatter || 0) * 100),
    jitter: Math.round((p.jitter || 0) * 100),
    angle: Math.round(p.angle || 0),
    grain: !!p.grain,
  };
}

function showBuilderValues() {
  $('#cbBase').value = builder.base;
  $('#cbSize').value = String(builder.size);
  $('#cbFlow').value = String(builder.flow);
  $('#cbHard').value = String(builder.hard);
  $('#cbSpace').value = String(builder.space);
  $('#cbScatter').value = String(builder.scatter);
  $('#cbJitter').value = String(builder.jitter);
  $('#cbAngle').value = String(builder.angle);
  $('#cbGrain').checked = builder.grain;
  updateBuilderPreview();
}

function collectBuilder() {
  builder.size = Number($('#cbSize').value) || 24;
  builder.flow = Number($('#cbFlow').value) || 1;
  builder.hard = Number($('#cbHard').value) || 0;
  builder.space = Number($('#cbSpace').value) || 10;
  builder.scatter = Number($('#cbScatter').value) || 0;
  builder.jitter = Number($('#cbJitter').value) || 0;
  builder.angle = Number($('#cbAngle').value) || 0;
  builder.grain = $('#cbGrain').checked;
  return builder;
}

function updateBuilderPreview() {
  const b = collectBuilder();
  $('#cbSizeVal').textContent = `${b.size} px`;
  $('#cbFlowVal').textContent = `${b.flow}%`;
  $('#cbHardVal').textContent = `${b.hard}%`;
  $('#cbSpaceVal').textContent = String(b.space);
  $('#cbScatterVal').textContent = `${b.scatter}%`;
  $('#cbJitterVal').textContent = `${b.jitter}%`;
  $('#cbAngleVal').textContent = `${b.angle}°`;
  const base = BRUSHES[b.base] || BRUSHES.round;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  paintPreview($('#cbPreview'), {
    size: clamp(b.size, 2, 70) * dpr * 0.65,
    flow: b.flow / 100,
    hardness: b.hard / 100,
    spacing: b.space / 100,
    scatter: b.scatter / 100,
    jitter: b.jitter / 100,
    angle: b.angle,
    grain: b.grain,
    shape: base.shape || 'round',
    aspect: base.aspect || 1,
    pressureSize: base.pressureSize,
    pressureFlow: base.pressureFlow,
  });
}

function openBrushBuilder(entry = null) {
  editingBrush = entry || null;
  $('#brushBuilderTitle').textContent = entry ? 'Изменить кисть' : 'Своя кисть';
  $('#cbName').value = entry ? entry.name : 'Моя кисть';
  if (entry) {
    const p = customPresetOf(entry);
    Object.assign(builder, {
      base: entry.base || 'round',
      size: p.size || 24,
      flow: Math.round(p.flow * 100),
      hard: Math.round(p.hardness * 100),
      space: Math.round(p.spacing * 100),
      scatter: Math.round((p.scatter || 0) * 100),
      jitter: Math.round((p.jitter || 0) * 100),
      angle: Math.round(p.angle || 0),
      grain: !!p.grain,
    });
  } else {
    const base = BRUSHES[state.brush.type] ? state.brush.type : 'round';
    Object.assign(builder, builderDefaults(base), { size: state.brush.size, grain: false });
  }
  showBuilderValues();
  $('#brushDialog').showModal();
  requestAnimationFrame(updateBuilderPreview);
}

function saveBuilder() {
  const b = collectBuilder();
  const name = ($('#cbName').value || '').trim().slice(0, 24) || 'Моя кисть';
  const base = BRUSHES[b.base] || BRUSHES.round;
  const params = {
    size: b.size,
    flow: b.flow / 100,
    hardness: b.hard / 100,
    spacing: b.space / 100,
    scatter: b.scatter / 100,
    jitter: b.jitter / 100,
    angle: b.angle,
    grain: b.grain,
    shape: base.shape || 'round',
    aspect: base.aspect || 1,
    pressureSize: base.pressureSize,
    pressureFlow: base.pressureFlow,
  };
  let id;
  if (editingBrush) {
    editingBrush.name = name;
    editingBrush.base = b.base;
    editingBrush.params = params;
    id = editingBrush.id;
  } else {
    id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    customBrushes.unshift({ id, name, base: b.base, params });
  }
  persistCustomBrushes();
  editingBrush = null;
  $('#brushDialog').close();
  applyBrushType(`c_${id}`);
  toast(`Кисть «${name}» сохранена`);
}

function syncBrushUI() {
  ui.sizeRange.value = String(state.brush.size);
  ui.sizeVal.textContent = `${Math.round(state.brush.size)} px`;
  ui.flowRange.value = String(Math.round(state.brush.flow * 100));
  ui.flowVal.textContent = `${Math.round(state.brush.flow * 100)}%`;
  ui.hardRange.value = String(Math.round(state.brush.hardness * 100));
  ui.hardVal.textContent = `${Math.round(state.brush.hardness * 100)}%`;
  ui.opacityRange.value = String(Math.round(state.brush.opacity * 100));
  ui.opacityVal.textContent = `${Math.round(state.brush.opacity * 100)}%`;
  updateBrushCursorSize();
}

function setSize(size) {
  state.brush.size = clamp(size, 1, 300);
  ui.sizeRange.value = String(state.brush.size);
  ui.sizeVal.textContent = `${Math.round(state.brush.size)} px`;
  updateBrushCursorSize();
  drawBrushPreview();
}

/* ---------------- dialogs ---------------- */

function openNewDialog() {
  ui.newDialog.showModal();
}

let confirmAction = null;

function requestConfirm(message, onConfirm, label) {
  ui.confirmText.textContent = message;
  $('#confirmYes').textContent = label || 'Продолжить';
  confirmAction = onConfirm;
  ui.confirmDialog.showModal();
}

function createFromDialog() {
  const w = clamp(Math.round(Number($('#newW').value) || 2400), 64, 4096);
  const h = clamp(Math.round(Number($('#newH').value) || 1600), 64, 4096);
  const bg = $('#newBg').value;
  const doCreate = () => {
    ui.newDialog.close();
    newDocument(w, h, bg);
    toast(`Новый холст ${w} × ${h}`);
  };
  if (history.stack.length) {
    requestConfirm('Текущий рисунок не сохранён — он будет потерян.', doCreate, 'Создать');
    return;
  }
  doCreate();
}

/* ---------------- UI binding ---------------- */

function bindUI() {
  document.querySelectorAll('.tool[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });

  document.querySelectorAll('.brush-type').forEach((btn) => {
    btn.addEventListener('click', () => applyBrushType(btn.dataset.brush));
  });

  $('#newBrushBtn').addEventListener('click', () => openBrushBuilder());
  $('#cbCancel').addEventListener('click', () => {
    editingBrush = null;
    $('#brushDialog').close();
  });
  $('#cbSave').addEventListener('click', saveBuilder);
  $('#cbBase').addEventListener('change', () => {
    Object.assign(builder, builderDefaults($('#cbBase').value), { size: Number($('#cbSize').value) || 24 });
    showBuilderValues();
  });
  ['cbSize', 'cbFlow', 'cbHard', 'cbSpace', 'cbScatter', 'cbJitter', 'cbAngle'].forEach((id) => {
    $('#' + id).addEventListener('input', updateBuilderPreview);
  });
  $('#cbGrain').addEventListener('change', updateBuilderPreview);

  ui.sizeRange.addEventListener('input', () => setSize(Number(ui.sizeRange.value)));
  ui.flowRange.addEventListener('input', () => {
    state.brush.flow = Number(ui.flowRange.value) / 100;
    ui.flowVal.textContent = `${ui.flowRange.value}%`;
    drawBrushPreview();
  });
  ui.hardRange.addEventListener('input', () => {
    state.brush.hardness = Number(ui.hardRange.value) / 100;
    ui.hardVal.textContent = `${ui.hardRange.value}%`;
    drawBrushPreview();
  });
  ui.opacityRange.addEventListener('input', () => {
    state.brush.opacity = Math.max(0.01, Number(ui.opacityRange.value) / 100);
    ui.opacityVal.textContent = `${ui.opacityRange.value}%`;
    drawBrushPreview();
  });
  ui.symmetry.addEventListener('change', () => {
    state.brush.symmetry = ui.symmetry.checked;
  });
  ui.pressure.addEventListener('change', () => {
    state.brush.pressure = ui.pressure.checked;
  });

  ui.hueRange.addEventListener('input', () => {
    state.h = Number(ui.hueRange.value);
    updateColorFromHSV();
  });

  const svPointer = (e) => {
    const rect = ui.svCanvas.getBoundingClientRect();
    state.s = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    state.v = clamp(1 - (e.clientY - rect.top) / rect.height, 0, 1);
    updateColorFromHSV();
  };
  let svDragging = false;
  ui.svCanvas.addEventListener('pointerdown', (e) => {
    svDragging = true;
    ui.svCanvas.setPointerCapture(e.pointerId);
    svPointer(e);
  });
  ui.svCanvas.addEventListener('pointermove', (e) => {
    if (svDragging) svPointer(e);
  });
  ui.svCanvas.addEventListener('pointerup', () => { svDragging = false; });
  ui.svCanvas.addEventListener('pointercancel', () => { svDragging = false; });

  ui.hexInput.addEventListener('input', () => {
    const rgb = hexToRgb(ui.hexInput.value);
    if (rgb) {
      state.rgb = rgb;
      const [h, s, v] = rgbToHsv(...rgb);
      state.h = h; state.s = s; state.v = v;
      ui.colorChip.style.background = rgbToHex(...rgb);
      drawSV();
      ui.svCursor.style.left = `${state.s * 100}%`;
      ui.svCursor.style.top = `${(1 - state.v) * 100}%`;
      ui.hueRange.value = String(Math.round(state.h));
      drawBrushPreview();
    }
  });
  ui.hexInput.addEventListener('blur', () => syncColorUI());

  $('#swapColors').addEventListener('click', () => {
    const bg = project.layers[0];
    const prev = rgbToHex(...state.rgb);
    if (bg && bg.name === 'Фон') {
      const data = bg.ctx.getImageData(project.w / 2 | 0, project.h / 2 | 0, 1, 1).data;
      const bgHex = rgbToHex(data[0], data[1], data[2]);
      setColorRgb(hexToRgb(bgHex) || [255, 255, 255]);
      bg.ctx.fillStyle = prev;
      bg.ctx.fillRect(0, 0, project.w, project.h);
      afterPixelsChanged(bg);
      pushHistory({
        label: 'Поменять цвета',
        undo() {
          bg.ctx.clearRect(0, 0, project.w, project.h);
          bg.ctx.fillStyle = bgHex;
          bg.ctx.fillRect(0, 0, project.w, project.h);
          afterPixelsChanged(bg);
        },
        redo() {
          bg.ctx.clearRect(0, 0, project.w, project.h);
          bg.ctx.fillStyle = prev;
          bg.ctx.fillRect(0, 0, project.w, project.h);
          afterPixelsChanged(bg);
        },
      });
    } else {
      setColorRgb([255, 255, 255]);
    }
  });

  ui.undoBtn.addEventListener('click', undo);
  ui.redoBtn.addEventListener('click', redo);

  $('#zoomIn').addEventListener('click', () => {
    const r = stage.getBoundingClientRect();
    zoomAt(1.25, r.left + r.width / 2, r.top + r.height / 2);
  });
  $('#zoomOut').addEventListener('click', () => {
    const r = stage.getBoundingClientRect();
    zoomAt(0.8, r.left + r.width / 2, r.top + r.height / 2);
  });
  ui.zoomLabel.addEventListener('click', fitView);

  $('#addLayer').addEventListener('click', addLayer);
  $('#dupLayer').addEventListener('click', duplicateLayer);
  $('#delLayer').addEventListener('click', deleteLayer);
  $('#clearLayer').addEventListener('click', clearLayer);
  $('#layerUp').addEventListener('click', () => moveLayer(1));
  $('#layerDown').addEventListener('click', () => moveLayer(-1));

  ui.blendSelect.addEventListener('change', () => {
    const layer = activeLayer();
    if (!layer) return;
    layer.blend = ui.blendSelect.value;
    renderLayers();
    requestRender();
  });
  ui.layerOpacity.addEventListener('input', () => {
    const layer = activeLayer();
    if (!layer) return;
    layer.opacity = Number(ui.layerOpacity.value) / 100;
    ui.layerOpacityVal.textContent = `${ui.layerOpacity.value}%`;
    updateLayerSub(layer);
    requestRender();
  });

  ui.docName.addEventListener('input', updateDocName);
  $('#newBtn').addEventListener('click', openNewDialog);
  $('#cancelNew').addEventListener('click', () => ui.newDialog.close());
  $('#createNew').addEventListener('click', createFromDialog);
  $('#confirmCancel').addEventListener('click', () => {
    confirmAction = null;
    ui.confirmDialog.close();
  });
  $('#confirmYes').addEventListener('click', () => {
    const fn = confirmAction;
    confirmAction = null;
    ui.confirmDialog.close();
    if (fn) fn();
  });
  ui.confirmDialog.addEventListener('close', () => { confirmAction = null; });
  document.querySelectorAll('.preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('#newW').value = btn.dataset.w;
      $('#newH').value = btn.dataset.h;
    });
  });

  $('#exportBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    ui.exportMenu.classList.toggle('open');
  });
  ui.exportMenu.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-export]');
    if (!btn) return;
    ui.exportMenu.classList.remove('open');
    exportImage(btn.dataset.export);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!ui.exportMenu.contains(e.target) && e.target.id !== 'exportBtn') {
      ui.exportMenu.classList.remove('open');
    }
  });

  $('#saveProjectBtn').addEventListener('click', saveProject);
  $('#openBtn').addEventListener('click', () => ui.openFile.click());
  ui.openFile.addEventListener('change', async () => {
    const file = ui.openFile.files?.[0];
    if (!file) return;
    const proceed = async () => {
      await openProject(file);
      ui.openFile.value = '';
    };
    if (history.stack.length) {
      requestConfirm('Открыть проект вместо текущего рисунка? Несохранённые правки будут потеряны.', proceed, 'Открыть');
    } else {
      await proceed();
    }
  });
  $('#helpBtn').addEventListener('click', () => ui.helpDialog.showModal());
  $('#mobilePanelBtn').addEventListener('click', () => {
    const open = ui.side.classList.toggle('open');
    document.body.classList.toggle('panel-open', open);
  });

  stage.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', endInteractions);
  window.addEventListener('pointercancel', endInteractions);
  stage.addEventListener('wheel', onWheel, { passive: false });
  stage.addEventListener('contextmenu', (e) => e.preventDefault());
  stage.addEventListener('pointerleave', () => {
    if (!activeStroke && !activeShape) hideBrushCursor();
  });

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', () => { state.spaceDown = false; });
  window.addEventListener('resize', () => {
    drawSV();
    drawBrushPreview();
  });
}

function onKeyDown(e) {
  const tag = (e.target.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
  if (e.key === 'Escape') {
    ui.exportMenu.classList.remove('open');
    hideBrushCursor();
    return;
  }
  if (typing) return;
  if (ui.newDialog.open || ui.helpDialog.open) return;

  const mod = e.ctrlKey || e.metaKey;
  if (mod) {
    if (e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
    } else if (e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo();
    } else if (e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveProject();
    } else if (e.key.toLowerCase() === 'e') {
      e.preventDefault();
      exportImage('png');
    } else if (e.key === '0') {
      e.preventDefault();
      fitView();
    }
    return;
  }

  switch (e.key.toLowerCase()) {
    case 'b': setTool('brush'); break;
    case 'e': setTool('eraser'); break;
    case 'g': setTool('fill'); break;
    case 'l': setTool('line'); break;
    case 'r': setTool('rect'); break;
    case 'o': setTool('ellipse'); break;
    case 'i': setTool('eyedropper'); break;
    case 'h': setTool('pan'); break;
    case '[': setSize(state.brush.size * 0.85); break;
    case ']': setSize(state.brush.size * 1.15); break;
    case '0': fitView(); break;
    case '+': case '=': {
      const r = stage.getBoundingClientRect();
      zoomAt(1.25, r.left + r.width / 2, r.top + r.height / 2);
      break;
    }
    case '-': {
      const r = stage.getBoundingClientRect();
      zoomAt(0.8, r.left + r.width / 2, r.top + r.height / 2);
      break;
    }
    case ' ':
      e.preventDefault();
      if (!state.spaceDown) {
        state.spaceDown = true;
        stage.style.cursor = 'grab';
        hideBrushCursor();
      }
      break;
    default:
      break;
  }
}

function onKeyUp(e) {
  if (e.key === ' ') {
    state.spaceDown = false;
    stage.style.cursor = state.tool === 'pan' ? 'grab' : '';
  }
}

/* ---------------- boot ---------------- */

function boot() {
  loadCustomBrushes();
  fillBaseOptions();
  buildSwatches();
  bindUI();
  newDocument(2400, 1600, 'white');
  const [h, s, v] = rgbToHsv(...state.rgb);
  state.h = h;
  state.s = s;
  state.v = v;
  syncColorUI();
  setTool('brush');
  applyBrushType('round');
  ui.docName.value = project.name;
  updateHistoryButtons();
  updateTitle();

  requestAnimationFrame(() => {
    fitView();
    drawSV();
    drawBrushPreview();
    setTimeout(() => {
      if (!hasDrawn) ui.stageHint.classList.remove('hide');
    }, 400);
  });

  createBattle({
    captureArtwork,
    toast,
    onRoundStart: (theme) => toast(`Раунд: ${theme}`),
  });
}

boot();
