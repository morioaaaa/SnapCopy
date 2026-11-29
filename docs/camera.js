import { boundedSize, canvasOf, clamp } from './graphics.js';

export function createCamera(views, changed) {
  const { camera: video, finder, sample, 'zoom-label': zoomLabel, 'focus-box': box } = views;
  let activeStream = null;
  let activeTrack = null;
  let facing = 'environment';
  let source = 'off';
  let requested = false;
  let ticket = 0;
  let zoom = null;
  let focus = null;
  let focusModes = [];
  let focusTimer;
  let canFlip = false;
  const fingers = new Map();
  let pinch;
  let tap;
  let pendingZoom = null;
  let configuring = false;

  function stopStreams() {
    ticket++;
    clearTimeout(focusTimer);
    activeStream?.getTracks().forEach(track => track.stop());
    activeStream = null;
    activeTrack = null;
    video.pause();
    video.srcObject = null;
    box.hidden = true;
    zoomLabel.hidden = true;
    zoom = null;
    focus = null;
    focusModes = [];
    pendingZoom = null;
    configuring = false;
    canFlip = false;
    fingers.clear();
    pinch = null;
    tap = null;
  }

  function show(next, message = '') {
    source = next;
    finder.dataset.source = next;
    finder.dataset.facing = facing;
    video.hidden = next !== 'live';
    sample.hidden = next === 'live';
    changed(next, message);
  }

  function stop() {
    requested = false;
    stopStreams();
    show('off');
  }

  async function cameraCount(track, currentTicket) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (currentTicket !== ticket) return;
      canFlip = devices.filter(device => device.kind === 'videoinput').length > 1 || !track.getSettings().deviceId;
      changed(source);
    } catch {
      if (currentTicket === ticket) {
        canFlip = true;
        changed(source);
      }
    }
  }

  function explain(error) {
    return ({
      NotAllowedError: 'ブラウザーのサイト設定でカメラを許可してから、もう一度お試しください。',
      NotFoundError: 'カメラが見つかりません。カメラのある端末で開くか、サンプルをお試しください。',
      NotReadableError: 'カメラを使っている別のアプリを閉じてから、もう一度お試しください。',
      OverconstrainedError: '指定したカメラを利用できません。別のカメラでお試しください。',
    })[error.name] || 'カメラを起動できませんでした。ブラウザーで開き直してください。';
  }

  async function start({ switchFacing = false } = {}) {
    if (document.hidden) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      show('off', isSecureContext ? 'このブラウザーではカメラを利用できません。SafariやChromeの最新版でお試しください。' : 'カメラにはHTTPSが必要です。安全な接続で開き直してください。');
      return;
    }
    const oldFacing = facing;
    if (switchFacing) facing = facing === 'environment' ? 'user' : 'environment';
    requested = true;
    stopStreams();
    const currentTicket = ticket;
    show('pending');
    try {
      const stream = await acquire(currentTicket, switchFacing);
      if (!stream) return;
      if (currentTicket !== ticket) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      activeStream = stream;
      activeTrack = activeStream.getVideoTracks()[0];
      video.srcObject = activeStream;
      video.hidden = false;
      await video.play();
      if (ticket !== currentTicket || document.hidden) return;
      const settings = activeTrack.getSettings();
      const capabilities = activeTrack.getCapabilities?.() ?? {};
      facing = settings.facingMode || facing;
      if (Number.isFinite(capabilities.zoom?.max) && capabilities.zoom.max > capabilities.zoom.min) {
        zoom = { ...capabilities.zoom, value: settings.zoom ?? Math.max(1, capabilities.zoom.min) };
        zoomLabel.hidden = false;
        updateZoomLabel();
      }
      focusModes = Array.isArray(capabilities.focusMode) ? capabilities.focusMode : [];
      const constraints = navigator.mediaDevices.getSupportedConstraints?.() ?? {};
      focus = Boolean(capabilities.pointsOfInterest || constraints.pointsOfInterest);
      activeTrack.addEventListener('ended', () => {
        if (ticket !== currentTicket) return;
        stop();
        show('off', 'カメラが切断されました。カメラを再度起動してください。');
      }, { once: true });
      show('live');
      void cameraCount(activeTrack, currentTicket);
    } catch (error) {
      if (ticket !== currentTicket) return;
      stop();
      if (switchFacing) {
        facing = oldFacing;
        await start();
        if (source === 'live') changed(source, 'もう一方のカメラを利用できませんでした。');
      } else {
        show('off', explain(error));
      }
    }
  }

  async function acquire(currentTicket, exact) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: exact ? { exact: facing } : { ideal: facing },
        width: { ideal: 3840 },
        height: { ideal: 2160 },
      },
    });
    if (currentTicket === ticket && !document.hidden) return stream;
    stream.getTracks().forEach(track => track.stop());
    return null;
  }

  async function startSample() {
    stop();
    const currentTicket = ticket;
    try {
      if (!(sample.complete && sample.naturalWidth)) {
        if (sample.decode) await sample.decode();
        else await new Promise((resolve, reject) => { sample.onload = resolve; sample.onerror = reject; });
      }
      if (currentTicket === ticket) show('sample');
    } catch {
      if (currentTicket === ticket) show('off', 'サンプル画像を読み込めませんでした。ページを再読み込みしてください。');
    }
  }

  function suspend() {
    if (source === 'live' || source === 'pending') {
      stopStreams();
      show('off');
    }
  }

  function resume() {
    if (requested && source === 'off') void start();
  }

  function snapshot() {
    const input = source === 'live' ? video : source === 'sample' ? sample : null;
    if (!input) return null;
    const width = input.videoWidth ?? input.naturalWidth;
    const height = input.videoHeight ?? input.naturalHeight;
    if (!width || !height || (input === video && video.readyState < 2)) return null;
    const size = boundedSize(width, height);
    const canvas = canvasOf(size.width, size.height);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.drawImage(input, 0, 0, size.width, size.height);
    return canvas;
  }

  function updateZoomLabel() {
    zoomLabel.textContent = `${Number(zoom.value.toFixed(2))}×`;
  }

  async function applyZoom(value) {
    pendingZoom = value;
    if (configuring) return;
    configuring = true;
    const track = activeTrack;
    while (pendingZoom !== null && track === activeTrack) {
      const next = pendingZoom;
      pendingZoom = null;
      try {
        if (track.getSettings().zoom !== next) await track.applyConstraints({ advanced: [{ zoom: next }] });
        if (track !== activeTrack) return;
        zoom.value = track.getSettings().zoom ?? next;
        updateZoomLabel();
      } catch {
        if (track !== activeTrack) return;
        zoom = null;
        zoomLabel.hidden = true;
        pendingZoom = null;
      }
    }
    if (track === activeTrack) configuring = false;
  }

  async function focusAt(point) {
    if (!focus && !focusModes.includes('single-shot')) return;
    const rect = finder.getBoundingClientRect();
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) return;
    const scale = Math.min(rect.width / width, rect.height / height);
    const shownW = width * scale;
    const shownH = height * scale;
    const offsetX = point.x - rect.left;
    const offsetY = point.y - rect.top;
    const x = (offsetX - (rect.width - shownW) / 2) / shownW;
    const y = (offsetY - (rect.height - shownH) / 2) / shownH;
    if ([x, y].some(n => n < 0 || n > 1)) return;

    const track = activeTrack;
    const properties = {};
    if (zoom) properties.zoom = zoom.value;
    if (focus) properties.pointsOfInterest = [{ x: facing === 'user' ? 1 - x : x, y }];
    if (focusModes.includes('single-shot')) properties.focusMode = 'single-shot';
    else if (focusModes.includes('continuous')) properties.focusMode = 'continuous';
    try {
      await track.applyConstraints({ advanced: [properties] });
      if (track !== activeTrack || !focus) return;
      box.style.left = `${offsetX}px`;
      box.style.top = `${offsetY}px`;
      box.hidden = false;
      clearTimeout(focusTimer);
      focusTimer = setTimeout(() => { box.hidden = true; }, 570);
    } catch {
      // Devices can advertise a capability and still decline point control.
    }
  }

  function spacing() {
    const [a, b] = fingers.values();
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  finder.addEventListener('pointerdown', event => {
    if (source !== 'live' || event.target.closest('button') || event.button !== 0) return;
    finder.setPointerCapture(event.pointerId);
    const point = { x: event.clientX, y: event.clientY };
    fingers.set(event.pointerId, point);
    if (fingers.size === 1) tap = point;
    else {
      tap = null;
      if (fingers.size === 2 && zoom) pinch = { spacing: Math.max(1, spacing()), value: zoom.value };
    }
  });

  finder.addEventListener('pointermove', event => {
    if (!fingers.has(event.pointerId)) return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!pinch || fingers.size !== 2 || !zoom) return;
    const desired = pinch.value * spacing() / pinch.spacing;
    const value = zoom.step > 0 ? zoom.min + Math.round((desired - zoom.min) / zoom.step) * zoom.step : desired;
    void applyZoom(clamp(value, zoom.min, zoom.max));
  });

  function finishPointer(event) {
    if (!fingers.delete(event.pointerId)) return;
    if (event.type === 'pointerup' && tap && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) < 12) void focusAt(tap);
    pinch = null;
    tap = null;
  }

  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    finder.addEventListener(type, finishPointer);
  }

  return {
    start, startSample, stop, suspend, resume, snapshot,
    get source() { return source; },
    get facing() { return facing; },
    get canFlip() { return canFlip; },
    get resolution() { return video.videoWidth; },
  };
}
