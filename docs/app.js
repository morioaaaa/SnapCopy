import {
  boundedSize, canvasOf, clamp, clearCanvas, combinedPng, decode, editSize, encode,
  moveCrop, originalEdit, paintPreview, photoPng, pixelCrop, rotatedEdit, scaleCrop, setRatio,
} from './graphics.js';
import { createCamera } from './camera.js';

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].filter(el => !el.id.startsWith('i-')).map(el => [el.id, el]));
const LIMIT = 5;
const MAX_UNDO = 24;
const PREP_DELAY = 130;
const history = [];
const selected = new Set();
const editorPointers = new Map();
const pngSupported = Boolean(isSecureContext && navigator.clipboard?.write && window.ClipboardItem &&
  (typeof ClipboardItem.supports !== 'function' || ClipboardItem.supports('image/png')));
const nativeDialogs = Boolean(window.HTMLDialogElement?.prototype.showModal);
let nextId = 0;
let generation = 0;
let mode = 'single';
let showGrid = true;
let autoCopy = false;
let shooting = false;
let clipboardBusy = false;
let activePhoto = null;
let selecting = false;
let toastTimer;
let editImage = null;
let pendingEditor = 0;
let editorPng = null;
let prepJob;
let gesture = null;
let drag = null;
let skipClick = null;
let layout = 'vertical';
let combineTicket = 0;
let combinePhotos = [];
let comboBlob = null;
let comboURL = '';
let separatePrepared = null;
let separatePending = false;
let combineQueue = Promise.resolve();
let manualURL = '';
let toastHost = null;

const camera = createCamera(ui, showCamera);

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

function toast(text, error = false) {
  clearTimeout(toastTimer);
  const dialog = ui['manual-copy'].open ? ui['manual-copy'] : ui.combine.open ? ui.combine : null;
  toastHost?.remove();
  toastHost = null;
  if (dialog) {
    toastHost = document.createElement('p');
    toastHost.className = 'dialog-toast';
    toastHost.setAttribute('role', 'status');
    toastHost.dataset.error = String(error);
    toastHost.textContent = text;
    dialog.append(toastHost);
    ui.toast.hidden = true;
  } else {
    ui['toast-text'].textContent = text;
    ui['toast-icon'].replaceChildren(icon(error ? 'help' : 'check'));
    ui.toast.dataset.error = String(error);
    ui.toast.hidden = false;
  }
  toastTimer = setTimeout(hideToast, error ? 7200 : 3000);
}

function hideToast() {
  ui.toast.hidden = true;
  toastHost?.remove();
  toastHost = null;
}

function pressed(el, value) {
  el.setAttribute('aria-pressed', String(value));
}

function checked(el, value) {
  el.setAttribute('aria-checked', String(value));
}

function showCamera(source, message = '') {
  const live = source === 'live';
  const pending = source === 'pending';
  const sample = source === 'sample';
  const ready = live || sample;
  ui['camera-status'].dataset.on = String(ready);
  ui['status-label'].textContent = live ? 'カメラ使用中' : sample ? 'サンプル使用中' : pending ? 'カメラ起動中' : 'カメラ停止中';
  ui['lens-label'].textContent = live ? (camera.facing === 'user' ? 'インカメラ' : 'カメラ') : sample ? 'サンプル画像' : 'プレビュー';
  const resolution = live ? camera.resolution : sample ? ui.sample.naturalWidth : 0;
  ui['quality-label'].textContent = resolution >= 3800 ? '4K' : resolution >= 1900 ? 'HD' : '写真';
  ui['start-screen'].hidden = ready;
  ui['start-title'].textContent = pending ? 'カメラ起動中…' : 'カメラを起動';
  ui['camera-message'].textContent = message && !ready ? message : '撮った写真を、そのままクリップボードへ。';
  ui['start-camera'].disabled = pending;
  ui['camera-actions'].hidden = source === 'off';
  ui['camera-stop'].querySelector('span').textContent = sample ? 'サンプルを終了' : 'カメラを停止';
  ui.flip.disabled = !live || !camera.canFlip;
  ui.shutter.disabled = pending || shooting;
  if (message && ready) toast(message, true);
}

function openDialog(dialog) {
  if (dialog.open) return;
  if (nativeDialogs) dialog.showModal();
  else {
    dialog.classList.add('dialog-fallback');
    dialog.setAttribute('open', '');
  }
}

function closeDialog(dialog) {
  if (!dialog.open) return;
  if (nativeDialogs) dialog.close();
  else {
    dialog.removeAttribute('open');
    dialog.dispatchEvent(new Event('close'));
  }
}

for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => closeDialog(button.closest('dialog')));
}

function revoke(url) {
  if (url) URL.revokeObjectURL(url);
  return '';
}

function dispose(photo) {
  photo.url = revoke(photo.url);
  photo.thumb = revoke(photo.thumb);
  photo.undo.length = 0;
  photo.autoPng = null;
}

function historySlot(photo, position) {
  if (!photo) {
    const slot = document.createElement('div');
    slot.className = 'history-slot';
    slot.setAttribute('aria-hidden', 'true');
    slot.append(icon('photo'));
    return slot;
  }
  const slot = document.createElement('button');
  slot.className = 'history-slot';
  slot.dataset.photo = photo.id;
  slot.type = 'button';
  slot.setAttribute('aria-label', `写真 ${position + 1}${photo.copied ? '、コピー済み' : ''}`);
  pressed(slot, selecting ? selected.has(photo.id) : activePhoto === photo);
  const img = new Image();
  img.src = photo.thumb;
  img.alt = '';
  img.draggable = false;
  slot.append(img);
  if (selecting && selected.has(photo.id)) {
    const flag = document.createElement('span');
    flag.className = 'thumb-selected';
    flag.textContent = [...history.filter(item => selected.has(item.id))].indexOf(photo) + 1;
    flag.setAttribute('aria-hidden', 'true');
    slot.append(flag);
  }
  if (photo.copied) {
    const flag = document.createElement('span');
    flag.className = 'thumb-check';
    flag.append(icon('check'));
    slot.append(flag);
  }
  return slot;
}

function renderHistory() {
  const focusedId = document.activeElement?.dataset.photo;
  clearDrag();
  ui['history-slots'].replaceChildren(...Array.from({ length: LIMIT }, (_, i) => historySlot(history[i], i)));
  if (focusedId) ui['history-slots'].querySelector(`[data-photo="${focusedId}"]`)?.focus({ preventScroll: true });
  ui['history-count'].textContent = `${history.length} / ${LIMIT}`;
  ui['multi-toggle'].disabled = history.length < 2 && !selecting;
  pressed(ui['multi-toggle'], selecting);
  ui['multi-toggle'].querySelector('span').textContent = selecting ? '選択を終了' : '複数選択';
  ui['delete-all'].disabled = !history.length;
  ui['combine-open'].hidden = !selecting;
  ui['combine-open'].disabled = selected.size < 2;
  ui['history-hint'].textContent = selecting ? `${selected.size}枚を選択中` : history.length ? 'ドラッグで並べ替え' : '最新5枚を一時保持します';
}

function setSelecting(value) {
  selecting = value;
  selected.clear();
  if (value && activePhoto) selected.add(activePhoto.id);
  renderHistory();
}

function removePhoto(photo) {
  const index = history.indexOf(photo);
  if (index < 0) return;
  history.splice(index, 1);
  selected.delete(photo.id);
  if (activePhoto === photo) showCapture(false);
  dispose(photo);
  if (!history.length) selecting = false;
  renderHistory();
}

function clearPhotos() {
  generation++;
  closeDialog(ui.combine);
  closeDialog(ui['manual-copy']);
  showCapture(false);
  for (const photo of history) dispose(photo);
  history.length = 0;
  selecting = false;
  selected.clear();
  renderHistory();
}

function markCopied(versions) {
  for (const [photo, edit] of versions) if (photo.url && photo.edit === edit) photo.copied = true;
  renderHistory();
}

function clipboardWrite(blobs) {
  if (!pngSupported || clipboardBusy) return null;
  try {
    const items = blobs.map(blob => new ClipboardItem({ 'image/png': blob }));
    const pending = navigator.clipboard.write(items);
    clipboardBusy = true;
    return pending.finally(() => { clipboardBusy = false; });
  } catch (error) {
    return Promise.reject(error);
  }
}

function copyError(error) {
  if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
    return 'コピーが許可されませんでした。この画面を前面にして、もう一度コピーを押してください。';
  }
  return '画像をコピーできませんでした。もう一度押すか、「長押しでコピー」をお試しください。';
}

function manualCopy(blob) {
  if (!blob) return;
  manualURL = revoke(manualURL);
  manualURL = URL.createObjectURL(blob);
  ui['manual-image'].src = manualURL;
  openDialog(ui['manual-copy']);
}

function useCopy(blob, photos) {
  if (!blob) return;
  if (!pngSupported) {
    manualCopy(blob);
    return;
  }
  if (clipboardBusy) {
    toast('前のコピーが完了したら、もう一度押してください。', true);
    return;
  }
  hideToast();
  const versions = photos.map(photo => [photo, photo.edit]);
  const operation = clipboardWrite([blob]);
  operation.then(() => {
    if (!photos.some(photo => photo.url)) return;
    markCopied(versions);
    toast('PNG画像をコピーしました');
  }).catch(error => {
    enableManualButton(blob, photos);
    toast(copyError(error), true);
  });
}

function enableManualButton(blob, photos) {
  const combined = ui.combine.open && comboBlob === blob;
  if (combined) {
    failedCombo = blob;
    syncComboButtons();
  } else if (activePhoto === photos[0] && editorPng === blob) {
    failedEdit = blob;
    syncEditorButtons();
  }
}

let failedEdit = null;
let failedCombo = null;

function bindManualRetry(button, blob, failed) {
  if (failed === blob && blob) {
    const parent = button.parentElement;
    if (parent.querySelector('.manual-retry')) return;
    const retry = document.createElement('button');
    retry.className = 'soft manual-retry';
    retry.textContent = '長押しでコピー';
    retry.addEventListener('click', () => manualCopy(blob));
    parent.append(retry);
  } else button.parentElement.querySelector('.manual-retry')?.remove();
}

async function capture() {
  if (shooting) return;
  if (camera.source === 'off') {
    void camera.start();
    return;
  }
  if (camera.source === 'pending') return;
  let frame;
  try {
    frame = camera.snapshot();
  } catch {
    toast('撮影できませんでした。カメラを再起動してお試しください。', true);
    return;
  }
  if (!frame) {
    toast('カメラの映像が表示されてから、もう一度お試しください。', true);
    return;
  }

  shooting = true;
  const currentGeneration = generation;
  const captureMode = mode;
  const width = frame.width;
  const height = frame.height;
  const photo = { id: ++nextId, width, height, url: '', thumb: '', edit: originalEdit(), undo: [], copied: false };
  const thumbSize = boundedSize(width, height, 260);
  const thumbCanvas = canvasOf(thumbSize.width, thumbSize.height);
  const auto = autoCopy && pngSupported && !clipboardBusy;
  let resolvePng;
  let rejectPng;
  let automatic;
  if (auto) {
    const deferredPng = new Promise((resolve, reject) => { resolvePng = resolve; rejectPng = reject; });
    void deferredPng.catch(() => {});
    automatic = clipboardWrite([deferredPng]);
    void automatic?.catch(() => {});
  }
  showCamera(camera.source);
  ui.flash.classList.remove('active');
  void ui.flash.offsetWidth;
  ui.flash.classList.add('active');

  try {
    thumbCanvas.getContext('2d', { alpha: false }).drawImage(frame, 0, 0, thumbSize.width, thumbSize.height);
    const [original, thumb] = await Promise.all([
      encode(frame, 'image/jpeg', .97).finally(() => clearCanvas(frame)),
      encode(thumbCanvas, 'image/jpeg', .84).finally(() => clearCanvas(thumbCanvas)),
    ]);
    if (currentGeneration !== generation) throw new DOMException('Capture discarded', 'AbortError');
    if (history.length === LIMIT) removePhoto(history.reduce((oldest, item) => item.id < oldest.id ? item : oldest));
    photo.url = URL.createObjectURL(original);
    photo.thumb = URL.createObjectURL(thumb);
    history.unshift(photo);
    renderHistory();
    if (automatic) {
      const originalVersion = { ...photo };
      photo.autoPng = decode(originalVersion.url).then(async image => {
        try {
          return await photoPng(image, originalVersion);
        } finally {
          image.removeAttribute('src');
        }
      });
      const prepared = photo.autoPng;
      prepared.then(blob => {
        if (!photo.url) throw new DOMException('Capture discarded', 'AbortError');
        resolvePng(blob);
      }).catch(rejectPng).finally(() => {
        if (captureMode !== 'single' || activePhoto !== photo || photo.edit !== originalVersion.edit) photo.autoPng = null;
      });
    }
    if (captureMode === 'single') showEditor(photo);
  } catch (error) {
    clearCanvas(frame);
    clearCanvas(thumbCanvas);
    rejectPng?.(error);
    if (currentGeneration === generation) toast('撮影画像を準備できませんでした。シャッターをもう一度押してください。', true);
    return;
  } finally {
    shooting = false;
    showCamera(camera.source);
  }

  if (automatic) {
    const capturedEdit = photo.edit;
    automatic.then(() => {
      if (!photo.url) return;
      markCopied([[photo, capturedEdit]]);
      toast('PNG画像を自動コピーしました');
    }).catch(() => {
      if (!photo.url) return;
      toast('自動コピーを利用できませんでした。履歴から写真を開き、「画像をコピー」を押してください。', true);
    });
  } else if (autoCopy && pngSupported) {
    toast('前のコピーが進行中です。履歴からこの写真をコピーできます。', true);
  }
}

function releaseEditor() {
  if (activePhoto) activePhoto.autoPng = null;
  pendingEditor++;
  clearTimeout(prepJob);
  editorPng = null;
  failedEdit = null;
  if (editImage) editImage.removeAttribute('src');
  editImage = null;
  clearCanvas(ui['edit-image']);
  ui['editor-stage'].style.width = '0px';
  ui['editor-stage'].style.height = '0px';
  editorPointers.clear();
  gesture = null;
  syncEditorButtons();
}

function showCapture(render = true) {
  releaseEditor();
  activePhoto = null;
  syncEditorButtons();
  ui['editor-panel'].hidden = true;
  ui['capture-panel'].hidden = false;
  ui['screen-title'].textContent = 'カメラ';
  if (render) {
    renderHistory();
    resumeCamera();
  }
}

function showEditor(photo) {
  if (activePhoto === photo && editImage) return;
  releaseEditor();
  activePhoto = photo;
  ui['capture-panel'].hidden = true;
  ui['editor-panel'].hidden = false;
  ui['screen-title'].textContent = '写真を編集';
  ui['editor-loading'].hidden = false;
  const expected = pendingEditor;
  renderHistory();
  camera.suspend();
  decode(photo.url).then(image => {
    if (expected !== pendingEditor || !photo.url) {
      image.removeAttribute('src');
      return;
    }
    editImage = image;
    ui['editor-loading'].hidden = true;
    paintEditor();
    queueEditorPng();
  }).catch(() => {
    if (expected !== pendingEditor) return;
    ui['editor-loading'].hidden = true;
    toast('写真を表示できませんでした。履歴から写真を選び直してください。', true);
  });
}

function resumeCamera() {
  if (!activePhoto && !document.hidden) camera.resume();
}

function resizeEditor() {
  if (!activePhoto || !editImage) return;
  const size = editSize(activePhoto);
  const view = ui['editor-viewport'];
  const scale = Math.min((view.clientWidth - 28) / size.width, (view.clientHeight - 28) / size.height);
  ui['editor-stage'].style.width = `${Math.max(1, size.width * scale)}px`;
  ui['editor-stage'].style.height = `${Math.max(1, size.height * scale)}px`;
  updateCrop();
}

function updateCrop() {
  if (!activePhoto) return;
  const { x, y, w, h } = activePhoto.edit.crop;
  Object.assign(ui['crop-box'].style, { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%' });
  const pixels = pixelCrop(activePhoto);
  ui['image-size'].textContent = `${pixels.width} × ${pixels.height} px`;
  for (const button of ui.ratios.querySelectorAll('button')) pressed(button, button.dataset.ratio === activePhoto.edit.ratio);
}

function paintEditor() {
  paintPreview(ui['edit-image'], editImage, activePhoto);
  resizeEditor();
}

function syncEditorButtons() {
  ui['copy-photo'].disabled = !editorPng || !activePhoto;
  ui['copy-photo'].querySelector('span').textContent = !pngSupported ? '長押しでコピー' : editorPng || !activePhoto ? '画像をコピー' : '画像を準備中…';
  ui.undo.disabled = !activePhoto?.undo.length;
  for (const button of ui['editor-panel'].querySelectorAll('#rotate, #reset, #crop-in, #crop-out, #ratios button')) button.disabled = !editImage;
  bindManualRetry(ui['copy-photo'], editorPng, failedEdit);
}

function queueEditorPng() {
  clearTimeout(prepJob);
  const photo = activePhoto;
  const image = editImage;
  const edit = photo.edit;
  const expected = pendingEditor;
  editorPng = null;
  failedEdit = null;
  syncEditorButtons();
  prepJob = setTimeout(async () => {
    if (expected !== pendingEditor || edit !== photo.edit || gesture) return;
    try {
      const prepared = photo.autoPng;
      photo.autoPng = null;
      const blob = await (prepared?.catch(() => photoPng(image, { ...photo, edit })) || photoPng(image, { ...photo, edit }));
      if (expected !== pendingEditor || edit !== photo.edit || gesture) return;
      editorPng = blob;
      syncEditorButtons();
    } catch {
      if (expected === pendingEditor) toast('PNGを準備できませんでした。写真を開き直してください。', true);
    }
  }, PREP_DELAY);
}

function remember(photo, previous) {
  photo.undo.push(previous);
  if (photo.undo.length > MAX_UNDO) photo.undo.shift();
}

function applyEdit(next, save = true) {
  if (!activePhoto || !editImage) return;
  const previous = activePhoto.edit;
  if (save) remember(activePhoto, previous);
  activePhoto.edit = next;
  activePhoto.copied = false;
  activePhoto.autoPng = null;
  if (previous.turn !== next.turn) paintEditor();
  else updateCrop();
  renderHistory();
  queueEditorPng();
  updateThumbnail(activePhoto, editImage);
}

async function updateThumbnail(photo, image) {
  const edit = photo.edit;
  const size = pixelCrop(photo);
  const thumb = boundedSize(size.width, size.height, 260);
  const stage = canvasOf(thumb.width, thumb.height);
  try {
    const preview = canvasOf(1, 1);
    try {
      paintPreview(preview, image, photo);
      const base = editSize(photo);
      const ratioX = preview.width / base.width;
      const ratioY = preview.height / base.height;
      stage.getContext('2d', { alpha: false }).drawImage(preview, size.x * ratioX, size.y * ratioY, size.width * ratioX, size.height * ratioY, 0, 0, thumb.width, thumb.height);
    } finally {
      clearCanvas(preview);
    }
    const blob = await encode(stage, 'image/jpeg', .84);
    if (photo.url && edit === photo.edit) {
      revoke(photo.thumb);
      photo.thumb = URL.createObjectURL(blob);
      const thumbImage = ui['history-slots'].querySelector(`[data-photo="${photo.id}"] img`);
      if (thumbImage) thumbImage.src = photo.thumb;
    }
  } catch {
    // The full-resolution crop is still available if thumbnail encoding fails.
  } finally {
    clearCanvas(stage);
  }
}

function cropRatio() {
  const size = editSize(activePhoto);
  return Number(activePhoto.edit.ratio) * size.height / size.width;
}

function cropZoom(factor) {
  if (!activePhoto || !editImage) return;
  applyEdit({ ...activePhoto.edit, crop: scaleCrop(activePhoto.edit.crop, factor) });
}

function point(event) {
  const rect = ui['editor-stage'].getBoundingClientRect();
  return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
}

function pinchState() {
  const [first, second] = editorPointers.values();
  const rect = ui['editor-stage'].getBoundingClientRect();
  return {
    x: (first.x + second.x) / 2,
    y: (first.y + second.y) / 2,
    spacing: Math.max(1, Math.hypot((first.x - second.x) * rect.width, (first.y - second.y) * rect.height)),
  };
}

ui['editor-viewport'].addEventListener('pointerdown', event => {
  if (!editImage || event.button !== 0 || editorPointers.size >= 2) return;
  const viewport = ui['editor-viewport'];
  viewport.setPointerCapture(event.pointerId);
  const position = point(event);
  editorPointers.set(event.pointerId, position);
  if (!gesture) {
    gesture = {
      original: activePhoto.edit, base: activePhoto.edit.crop, start: position,
      handle: event.target.dataset.handle || (ui['crop-box'].contains(event.target) ? 'move' : ''),
      changed: false,
    };
  } else {
    gesture.base = activePhoto.edit.crop;
    gesture.pinch = pinchState();
  }
});

ui['editor-viewport'].addEventListener('pointermove', event => {
  if (!gesture || !editorPointers.has(event.pointerId)) return;
  const position = point(event);
  editorPointers.set(event.pointerId, position);
  let crop;
  if (gesture.pinch && editorPointers.size === 2) {
    const state = pinchState();
    crop = scaleCrop(gesture.base, gesture.pinch.spacing / state.spacing, state.x - gesture.pinch.x, state.y - gesture.pinch.y);
  } else if (gesture.handle && !gesture.pinch) {
    crop = moveCrop(gesture.base, gesture.handle, position.x - gesture.start.x, position.y - gesture.start.y, cropRatio());
  }
  if (!crop || Object.keys(crop).every(key => Math.abs(crop[key] - activePhoto.edit.crop[key]) < .0001)) return;
  if (!gesture.changed) {
    clearTimeout(prepJob);
    editorPng = null;
    activePhoto.autoPng = null;
    syncEditorButtons();
  }
  gesture.changed = true;
  activePhoto.edit = { ...activePhoto.edit, crop };
  updateCrop();
});

function finishCrop(event) {
  if (!gesture || !editorPointers.delete(event.pointerId) || editorPointers.size) return;
  const completed = gesture;
  gesture = null;
  if (completed.changed) {
    remember(activePhoto, completed.original);
    activePhoto.copied = false;
    renderHistory();
    updateThumbnail(activePhoto, editImage);
  }
  if (completed.changed || !editorPng) queueEditorPng();
}

for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  ui['editor-viewport'].addEventListener(type, finishCrop);
}
if ('ResizeObserver' in window) new ResizeObserver(resizeEditor).observe(ui['editor-viewport']);
else window.addEventListener('resize', resizeEditor);

function clearDrag() {
  if (!drag) return;
  drag.slot.classList.remove('dragging');
  drag.target?.classList.remove('drag-target');
  drag = null;
}

ui['history-slots'].addEventListener('pointerdown', event => {
  const slot = event.target.closest('[data-photo]');
  if (!slot || event.button !== 0 || drag) return;
  skipClick = null;
  drag = { slot, id: event.pointerId, x: event.clientX, y: event.clientY, target: null, moved: false };
  slot.setPointerCapture(event.pointerId);
});
ui['history-slots'].addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.id) return;
  if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 10) return;
  drag.moved = true;
  drag.slot.classList.add('dragging');
  const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-photo]') ?? null;
  drag.target?.classList.remove('drag-target');
  drag.target = target === drag.slot ? null : target;
  drag.target?.classList.add('drag-target');
});

function reorder(fromId, toId) {
  const from = history.findIndex(item => item.id === fromId);
  const to = history.findIndex(item => item.id === toId);
  if (from < 0 || to < 0 || from === to) return;
  const [photo] = history.splice(from, 1);
  history.splice(to, 0, photo);
  renderHistory();
}

function finishDrag(event) {
  if (!drag || event.pointerId !== drag.id) return;
  const current = drag;
  clearDrag();
  if (!current.moved) return;
  skipClick = current.slot.dataset.photo;
  if (event.type === 'pointerup' && current.target) reorder(Number(skipClick), Number(current.target.dataset.photo));
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) ui['history-slots'].addEventListener(type, finishDrag);

ui['history-slots'].addEventListener('click', event => {
  const slot = event.target.closest('[data-photo]');
  if (!slot) return;
  const id = Number(slot.dataset.photo);
  if (event.detail && skipClick === slot.dataset.photo) return;
  if (selecting) {
    if (!selected.delete(id)) selected.add(id);
    renderHistory();
  } else {
    const photo = history.find(item => item.id === id);
    if (photo) showEditor(photo);
  }
});

ui['history-slots'].addEventListener('keydown', event => {
  const slot = event.target.closest('[data-photo]');
  if (!slot || !event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const id = Number(slot.dataset.photo);
  const index = history.findIndex(photo => photo.id === id) + (event.key === 'ArrowLeft' ? -1 : 1);
  if (history[index]) reorder(id, history[index].id);
});

function clearComboPreview() {
  combineTicket++;
  comboBlob = null;
  failedCombo = null;
  ui['combined-image'].removeAttribute('src');
  ui['combined-image'].hidden = true;
  comboURL = revoke(comboURL);
}

function syncComboButtons() {
  ui['copy-combined'].disabled = !comboBlob;
  ui['copy-separate'].disabled = !pngSupported || separatePending;
  ui['copy-separate'].textContent = separatePending ? '画像を準備中…' : separatePrepared ? '個別画像をコピー' : '個別コピーを試す';
  bindManualRetry(ui['copy-combined'], comboBlob, failedCombo);
}

function renderCombination() {
  clearComboPreview();
  const ticket = combineTicket;
  const photos = combinePhotos.map(photo => ({ ...photo }));
  ui['combined-message'].textContent = '画像を準備中…';
  ui['combined-message'].hidden = false;
  for (const button of ui.layouts.querySelectorAll('button')) pressed(button, button.dataset.layout === layout);
  syncComboButtons();
  const choice = layout;
  const isCurrent = () => ticket === combineTicket && ui.combine.open;
  combineQueue = combineQueue.then(async () => {
    if (!isCurrent()) return;
    return combinedPng(photos, choice, isCurrent);
  }).then(blob => {
    if (!isCurrent() || !blob) return;
    comboBlob = blob;
    comboURL = URL.createObjectURL(blob);
    ui['combined-image'].src = comboURL;
    ui['combined-image'].hidden = false;
    ui['combined-message'].hidden = true;
    syncComboButtons();
  }).catch(() => {
    if (ticket !== combineTicket) return;
    ui['combined-message'].textContent = '画像を結合できませんでした。レイアウトを選び直してください。';
  });
}

async function prepareSeparate() {
  const photos = combinePhotos;
  separatePending = true;
  syncComboButtons();
  const blobs = [];
  let bytes = 0;
  try {
    for (const photo of photos) {
      if (photos !== combinePhotos || !ui.combine.open) return;
      const image = await decode(photo.url);
      try {
        const png = await photoPng(image, photo);
        bytes += png.size;
        if (bytes > 32 * 1024 * 1024) throw new RangeError('Clipboard size limit');
        blobs.push(png);
      } finally {
        image.removeAttribute('src');
      }
    }
    if (photos !== combinePhotos || !ui.combine.open) return;
    separatePrepared = blobs;
    toast('準備できました。「個別画像をコピー」を押してください。');
  } catch (error) {
    if (photos !== combinePhotos || !ui.combine.open) return;
    toast(error instanceof RangeError ? '個別コピーの画像容量が上限を超えました。結合画像をコピーしてください。' : '画像を準備できませんでした。結合画像をコピーしてください。', true);
  } finally {
    if (photos === combinePhotos) {
      separatePending = false;
      syncComboButtons();
    }
  }
}

function copySeparate() {
  if (!separatePrepared) {
    void prepareSeparate();
    return;
  }
  if (clipboardBusy) {
    toast('前のコピーが完了したら、もう一度押してください。', true);
    return;
  }
  const photos = combinePhotos;
  clipboardWrite(separatePrepared)?.then(() => {
    if (photos !== combinePhotos || !ui.combine.open) return;
    toast('貼り付け先で枚数を確認してください。一部しか貼り付けられない場合は結合画像をコピーしてください。');
  }).catch(error => {
    if (photos !== combinePhotos || !ui.combine.open) return;
    const denied = error.name === 'SecurityError' || (error.name === 'NotAllowedError' && /not focused|permission/i.test(error.message));
    toast(denied ? '個別コピーが許可されませんでした。もう一度押すか、結合画像をコピーしてください。' : 'この環境で複数の画像を個別にコピーできませんでした。結合画像をコピーしてください。', true);
  });
}

function setGrid() {
  showGrid = !showGrid;
  pressed(ui['grid-button'], showGrid);
  checked(ui['grid-toggle'], showGrid);
  ui['finder-grid'].hidden = !showGrid;
}

ui['start-camera'].addEventListener('click', () => { void camera.start(); });
ui['sample-start'].addEventListener('click', () => { void camera.startSample(); });
ui['camera-stop'].addEventListener('click', camera.stop);
ui.shutter.addEventListener('click', capture);
ui.flip.addEventListener('click', () => { void camera.start({ switchFacing: true }); });
ui['grid-button'].addEventListener('click', setGrid);
ui['grid-toggle'].addEventListener('click', setGrid);
ui['auto-toggle'].addEventListener('click', () => {
  autoCopy = !autoCopy;
  checked(ui['auto-toggle'], autoCopy);
});
ui['auto-toggle'].disabled = !pngSupported;
if (!pngSupported) ui['auto-toggle'].previousElementSibling.querySelector('small').textContent = 'この環境では利用できません';

for (const button of document.querySelectorAll('[data-mode]')) {
  button.addEventListener('click', () => {
    mode = button.dataset.mode;
    for (const option of document.querySelectorAll('[data-mode]')) pressed(option, option === button);
    ui['mode-detail'].textContent = mode === 'burst' ? '撮影画面のまま次を撮れます。' : '撮影後に編集画面を開きます。';
  });
}

ui['editor-back'].addEventListener('click', () => showCapture());
ui['delete-photo'].addEventListener('click', () => {
  if (!activePhoto) return;
  removePhoto(activePhoto);
  resumeCamera();
  toast('写真を削除しました');
});
ui['delete-all'].addEventListener('click', () => {
  clearPhotos();
  resumeCamera();
  toast('履歴を消去しました');
});
ui['multi-toggle'].addEventListener('click', () => setSelecting(!selecting));
ui['rotate'].addEventListener('click', () => applyEdit(rotatedEdit(activePhoto.edit)));
ui.undo.addEventListener('click', () => applyEdit(activePhoto.undo.pop(), false));
ui.reset.addEventListener('click', () => applyEdit(originalEdit()));
ui['crop-in'].addEventListener('click', () => cropZoom(.82));
ui['crop-out'].addEventListener('click', () => cropZoom(1.22));
ui.ratios.addEventListener('click', event => {
  const ratio = event.target.closest('[data-ratio]')?.dataset.ratio;
  if (ratio === undefined || !activePhoto || !editImage || ratio === activePhoto.edit.ratio) return;
  const size = editSize(activePhoto);
  const crop = setRatio(activePhoto.edit.crop, Number(ratio) * size.height / size.width);
  applyEdit({ ...activePhoto.edit, ratio, crop });
});
ui['copy-photo'].addEventListener('click', () => useCopy(editorPng, [activePhoto]));
ui['combine-open'].addEventListener('click', () => {
  combinePhotos = history.filter(photo => selected.has(photo.id));
  if (combinePhotos.length < 2) return;
  openDialog(ui.combine);
  renderCombination();
});
ui.layouts.addEventListener('click', event => {
  const next = event.target.closest('[data-layout]')?.dataset.layout;
  if (!next || next === layout) return;
  layout = next;
  renderCombination();
});
ui['copy-separate'].addEventListener('click', copySeparate);
ui['copy-combined'].addEventListener('click', () => useCopy(comboBlob, combinePhotos));
ui.combine.addEventListener('close', () => {
  clearComboPreview();
  combinePhotos = [];
  separatePrepared = null;
  separatePending = false;
  hideToast();
  syncComboButtons();
});
ui['manual-copy'].addEventListener('close', () => {
  ui['manual-image'].removeAttribute('src');
  manualURL = revoke(manualURL);
});
ui['help-open'].addEventListener('click', () => openDialog(ui.help));
ui['settings-open'].addEventListener('click', () => {
  const open = ui.sidebar.classList.toggle('open');
  ui['settings-open'].setAttribute('aria-expanded', String(open));
  if (open) ui['settings-close'].focus();
});
ui['settings-close'].addEventListener('click', () => {
  ui.sidebar.classList.remove('open');
  ui['settings-open'].setAttribute('aria-expanded', 'false');
  ui['settings-open'].focus();
});
ui['toast-close'].addEventListener('click', hideToast);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) camera.suspend();
  else resumeCamera();
});
window.addEventListener('pagehide', () => {
  camera.stop();
  clearPhotos();
  ui['manual-image'].removeAttribute('src');
  manualURL = revoke(manualURL);
});
renderHistory();
syncEditorButtons();
if ('serviceWorker' in navigator && isSecureContext) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
