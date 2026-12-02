import { captureFrame, createCamera } from './camera.js';
import { compareBytes, drawPattern, encodeGrid, FORMAT, formatHex, parseHex } from './format.js';
import { scanFrame } from './vision.js';

const byId = id => document.getElementById(id);
const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
const sourceCanvas = document.createElement('canvas');
const screen = byId('gba-screen');
const input = byId('input-hex');
const reference = byId('reference-hex');
const decoderStage = byId('scan-stage');
const still = byId('scan-still');
const overlay = byId('marker-overlay');
const cameraButton = byId('camera-button');
const camera = createCamera(byId('camera-video'));
const imageInput = byId('image-input');
const crcLabels = { passed: 'Passed', failed: 'Failed', disabled: 'Disabled', invalid: 'Unreadable' };
const sliders = ['size', 'brightness', 'contrast'];

let encoderBytes;
let physical = false;
let latestResult;
let captureId = 0;
let cameraState = 'off';
let previousPacket = '';
let repeatCount = 0;
let requestId = 0;
let worker;
const pending = new Map();

try {
  worker = new Worker(new URL('./scan-worker.js', import.meta.url), { type: 'module' });
  worker.addEventListener('message', ({ data: { id, result, error } }) => {
    const request = pending.get(id);
    pending.delete(id);
    if (error) request.reject(new Error(error));
    else request.resolve(result);
  });
  worker.addEventListener('error', error => {
    error.preventDefault();
    worker.terminate();
    worker = null;
    for (const request of pending.values()) request.reject(new Error('Scan worker unavailable'));
    pending.clear();
  });
} catch {
  worker = null;
}

async function processFrame(canvas) {
  const readPixels = () => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  if (worker) {
    const id = ++requestId;
    const frame = readPixels();
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, frame }, [frame.data.buffer]);
      });
    } catch (error) {
      pending.delete(id);
      if (worker) throw error;
    }
  }
  return scanFrame(readPixels());
}

function setText(id, text) {
  const element = byId(id);
  if (element.textContent !== text) element.textContent = text;
}

function setStatus(text, tone = '') {
  setText('scan-status', text);
  byId('scan-status').dataset.tone = tone;
}

function showFieldError(field, message, visible) {
  setText(`${field}-error`, visible ? message : '');
  byId(`${field}-error`).hidden = !visible;
  byId(`${field}-hex`).setAttribute('aria-invalid', String(visible));
}

function drawScreen() {
  if (byId('encoder').hidden) return;
  screen.style.width = physical ? `${FORMAT.screen.physicalWidthMm}mm` : `${FORMAT.screen.width * byId('size').value / 100}px`;
  screen.style.aspectRatio = `${FORMAT.screen.width} / ${FORMAT.screen.height}`;
  const { width, height } = screen.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  screen.width = Math.max(1, Math.round(width * ratio));
  screen.height = Math.max(1, Math.round(height * ratio));
  const context = screen.getContext('2d');
  context.imageSmoothingEnabled = false;
  context.drawImage(sourceCanvas, 0, 0, screen.width, screen.height);
}

function updateEncoder() {
  const { bytes, count, error } = parseHex(input.value);
  encoderBytes = bytes;
  setText('byte-count', `${count ?? '—'} / ${FORMAT.payloadBytes} bytes`);
  byId('byte-count').className = bytes ? 'pill good' : 'pill neutral';
  showFieldError('input', error, Boolean(error && input.value.trim()));
  byId('test-pattern').disabled = !bytes;
  byId('use-encoder').disabled = !bytes;
  byId('screen-placeholder').hidden = Boolean(bytes);
  for (const id of sliders) setText(`${id}-value`, `${byId(id).value}%`);
  if (physical) setText('size-value', 'Physical');
  byId('physical-size').setAttribute('aria-pressed', String(physical));
  byId('physical-note').hidden = !physical;
  setText('screen-caption', physical ? 'Approx. original LCD size' : `${FORMAT.grid.cellSize} × ${FORMAT.grid.cellSize} px per cell`);
  drawPattern(sourceCanvas, bytes && encodeGrid(bytes, byId('include-crc').checked), {
    brightness: byId('brightness').value / 100,
    contrast: byId('contrast').value / 100,
  });
  drawScreen();
}

function setCameraState(state) {
  cameraState = state;
  cameraButton.textContent = { off: 'Start rear camera', opening: 'Cancel camera request', live: 'Stop camera' }[state];
}

function stopCamera() {
  captureId++;
  camera.stop();
  setCameraState('off');
  if (decoderStage.dataset.view === 'camera') {
    decoderStage.dataset.view = 'empty';
    overlay.width = 0;
    setText('source-label', 'Ready');
  }
}

function selectTab(name, focus = false) {
  if (name === 'encoder') endCameraSession();
  for (const tab of tabs) {
    const selected = tab.dataset.tab === name;
    tab.tabIndex = selected ? 0 : -1;
    tab.setAttribute('aria-selected', String(selected));
    byId(tab.dataset.tab).hidden = !selected;
    if (selected && focus) tab.focus({ preventScroll: true });
  }
  if (name === 'encoder') drawScreen();
  if (focus) window.scrollTo(0, 0);
}

function drawOverlay(markers, width, height) {
  overlay.width = width;
  overlay.height = height;
  const context = overlay.getContext('2d');
  context.lineWidth = Math.max(1.5, Math.max(width, height) / 250);
  context.lineJoin = 'round';
  for (const marker of markers) {
    const color = marker.orientation ? '#9fe9ff' : '#53f1ac';
    context.beginPath();
    for (const corner of marker.corners) {
      context.lineTo(marker.center.x + (corner.x - marker.center.x) * 1.2, marker.center.y + (corner.y - marker.center.y) * 1.2);
    }
    context.closePath();
    context.strokeStyle = color;
    context.stroke();
    if (marker.orientation) {
      context.beginPath();
      context.arc(marker.center.x, marker.center.y, context.lineWidth, 0, 2 * Math.PI);
      context.fillStyle = color;
      context.fill();
    }
  }
}

function drawCorrected({ width, height, pixels }) {
  const canvas = byId('corrected-image');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  const image = context.createImageData(width, height);
  for (let i = 0; i < pixels.length; i++) {
    const pixel = i * 4;
    image.data[pixel] = image.data[pixel + 1] = image.data[pixel + 2] = pixels[i];
    image.data[pixel + 3] = 255;
  }
  context.putImageData(image, 0, 0);
}

function drawDecodedGrid(bits, differences) {
  const canvas = byId('decoded-grid');
  const { columns, rows, cellSize } = FORMAT.grid;
  canvas.width = columns * cellSize;
  canvas.height = rows * cellSize;
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < bits.length; i++) {
    if (!bits[i] && !differences?.[i]) continue;
    const x = (i % columns) * cellSize;
    const y = Math.floor(i / columns) * cellSize;
    context.fillStyle = differences?.[i] ? '#f87885' : '#000000';
    context.fillRect(x, y, cellSize, cellSize);
    if (bits[i] && differences?.[i]) {
      context.fillStyle = '#000000';
      context.fillRect(x + 1, y + 1, cellSize - 2, cellSize - 2);
    }
  }
}

function updateComparison() {
  const { bytes, error } = parseHex(reference.value);
  showFieldError('reference', error, Boolean(error && reference.value.trim()));
  const comparison = bytes && latestResult?.bytes && compareBytes(bytes, latestResult.bytes);
  const accuracy = comparison && `${Number(comparison.accuracy.toFixed(2))}%`;
  setText('accuracy', accuracy || '—');
  setText('matching-bytes', `${comparison?.matchingBytes ?? '—'} / ${FORMAT.payloadBytes}`);
  setText('matching-bits', `${comparison?.matchingBits ?? '—'} / ${FORMAT.payloadBytes * 8}`);
  byId('accuracy').className = comparison ? (comparison.accuracy === 100 ? 'good' : 'warn') : '';
  byId('difference-legend').hidden = !comparison || comparison.accuracy === 100;
  if (latestResult?.bits) drawDecodedGrid(latestResult.bits, comparison?.differences);
  const label = byId('verification-label');
  if (comparison) {
    label.textContent = comparison.accuracy === 100 ? 'Exact match' : 'Differences found';
    label.className = comparison.accuracy === 100 ? 'pill good' : 'pill warn';
  } else if (latestResult?.bytes) {
    label.textContent = latestResult.integrity === 'passed' ? 'CRC verified' : 'Pattern read';
    label.className = latestResult.integrity === 'passed' ? 'pill good' : 'pill neutral';
  } else {
    label.textContent = 'Waiting for scan';
    label.className = 'pill neutral';
  }
}

function renderResult(result) {
  latestResult = result;
  const markerCount = result?.markers.length ?? 0;
  setText('marker-count', `${markerCount} / ${FORMAT.markers.length}`);
  byId('marker-count').className = markerCount === FORMAT.markers.length ? 'good' : '';
  const integrity = result?.integrity;
  setText('crc-status', crcLabels[integrity] ?? '—');
  const crc = byId('crc-status');
  crc.className = integrity === 'passed' ? 'good' : (integrity === 'invalid' || integrity === 'failed' ? 'warn' : '');
  crc.title = result?.receivedCrc === undefined ? '' : `Received ${result.receivedCrc.toString(16).toUpperCase().padStart(4, '0')} · Computed ${result.calculatedCrc.toString(16).toUpperCase().padStart(4, '0')}`;
  const recovered = result?.bytes ? formatHex(result.bytes, 10) : '';
  if (byId('recovered-hex').value !== recovered) {
    byId('recovered-hex').value = recovered;
    byId('copy-status').hidden = true;
  }
  byId('copy-button').disabled = !result?.bytes;
  byId('diagnostics').hidden = !result?.corrected;
  if (result?.corrected) drawCorrected(result.corrected);
  updateComparison();
}

function showStill(canvas) {
  still.width = canvas.width;
  still.height = canvas.height;
  still.getContext('2d').drawImage(canvas, 0, 0);
  decoderStage.dataset.view = 'still';
}

function describeScan(result) {
  if (!result.bytes) return ['Could not locate all four markers. Include the entire pattern in the frame.', 'warning'];
  const recovered = `Recovered ${result.bytes.length} bytes.`;
  if (result.integrity === 'passed') return [`${recovered} CRC16 passed.`, 'good'];
  if (result.integrity === 'disabled') return [`${recovered} CRC16 was disabled.`, 'good'];
  if (result.integrity === 'failed') return [`${recovered} CRC16 failed. Try a clearer view.`, 'warning'];
  return [`${recovered} The CRC16 field was unreadable.`, 'warning'];
}

async function scanStill(loadCanvas, label) {
  stopCamera();
  const id = captureId;
  renderResult(undefined);
  overlay.width = 0;
  decoderStage.dataset.view = 'empty';
  setText('source-label', label);
  setStatus('Reading the pattern…');
  try {
    const canvas = await loadCanvas();
    if (id !== captureId) return;
    showStill(canvas);
    const result = await processFrame(canvas);
    if (id !== captureId) return;
    drawOverlay(result.markers, canvas.width, canvas.height);
    renderResult(result);
    setStatus(...describeScan(result));
  } catch {
    if (id === captureId) setStatus('Could not read the image. Try a PNG or JPEG photo.', 'warning');
  }
}

function acceptCameraFrame(result) {
  if (result.integrity === 'passed') return true;
  if (result.integrity !== 'disabled') {
    repeatCount = 0;
    previousPacket = '';
    return false;
  }
  const packet = formatHex(result.bytes);
  repeatCount = packet === previousPacket ? repeatCount + 1 : 1;
  previousPacket = packet;
  return repeatCount >= 3;
}

async function openCamera() {
  const id = ++captureId;
  repeatCount = 0;
  previousPacket = '';
  renderResult(undefined);
  overlay.width = 0;
  decoderStage.dataset.view = 'empty';
  setCameraState('opening');
  setText('source-label', 'Opening camera');
  setStatus('Waiting for camera permission…');
  try {
    const started = await camera.start({
      onFrame: async canvas => {
        if (id !== captureId) return;
        const result = await processFrame(canvas);
        if (id !== captureId) return;
        drawOverlay(result.markers, canvas.width, canvas.height);
        renderResult(result);
        if (acceptCameraFrame(result)) {
          showStill(canvas);
          stopCamera();
          setText('source-label', 'Captured');
          setStatus(...describeScan(result));
        } else if (result.integrity === 'disabled') {
          setStatus('Hold steady while the decoder confirms the same bytes across frames.');
        } else if (result.bytes) {
          setStatus(...describeScan(result));
        } else {
          setStatus('Searching for all four markers…');
        }
      },
      onEnded: message => {
        stopCamera();
        setStatus(message ?? 'The camera connection ended.', 'warning');
      },
    });
    if (!started || id !== captureId) return;
    decoderStage.dataset.view = 'camera';
    setCameraState('live');
    setText('source-label', 'Camera live');
    setStatus('Searching for all four markers…');
  } catch (error) {
    if (id !== captureId) return;
    stopCamera();
    setText('source-label', 'Ready');
    const message = {
      NotAllowedError: 'Camera permission was denied. Allow it in browser settings or choose a photo.',
      NotFoundError: 'No camera was found. Choose a photo to scan instead.',
      NotReadableError: 'The camera is unavailable. Close other apps using it and try again.',
    }[error.name];
    setStatus(message ?? error.message ?? 'Could not open the camera.', 'warning');
  }
}

function endCameraSession() {
  if (cameraState === 'off') return;
  stopCamera();
  setText('source-label', 'Ready');
  setStatus('Camera stopped.');
}

function showData(bytes) {
  input.value = formatHex(bytes, 10);
  updateEncoder();
}

for (const tab of tabs) {
  tab.addEventListener('click', () => selectTab(tab.dataset.tab, true));
  tab.addEventListener('keydown', event => {
    const next = { Home: tabs[0], End: tabs.at(-1), ArrowLeft: tabs.find(item => item !== tab), ArrowRight: tabs.find(item => item !== tab) }[event.key];
    if (!next) return;
    event.preventDefault();
    selectTab(next.dataset.tab, true);
  });
}
input.addEventListener('input', updateEncoder);
byId('include-crc').addEventListener('change', updateEncoder);
for (const id of sliders) {
  byId(id).addEventListener('input', () => {
    if (id === 'size') physical = false;
    updateEncoder();
  });
}
byId('physical-size').addEventListener('click', () => {
  physical = !physical;
  updateEncoder();
});
window.addEventListener('resize', drawScreen);
byId('random-data').addEventListener('click', () => showData(crypto.getRandomValues(new Uint8Array(FORMAT.payloadBytes))));
byId('clear-data').addEventListener('click', () => {
  input.value = '';
  updateEncoder();
  input.focus();
});
byId('test-pattern').addEventListener('click', () => {
  if (!encoderBytes) return;
  reference.value = formatHex(encoderBytes, 10);
  selectTab('decoder', true);
  void scanStill(() => captureFrame(sourceCanvas, sourceCanvas.width, sourceCanvas.height), 'Encoder test');
});
reference.addEventListener('input', updateComparison);
byId('use-encoder').addEventListener('click', () => {
  if (!encoderBytes) return;
  reference.value = formatHex(encoderBytes, 10);
  updateComparison();
});
cameraButton.addEventListener('click', () => {
  if (cameraState === 'off') void openCamera();
  else endCameraSession();
});
byId('upload-button').addEventListener('click', () => imageInput.click());
imageInput.addEventListener('change', () => {
  const file = imageInput.files[0];
  imageInput.value = '';
  if (!file) return;
  void scanStill(async () => {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return captureFrame(image, image.naturalWidth, image.naturalHeight);
    } finally {
      URL.revokeObjectURL(url);
    }
  }, 'Photo');
});
byId('copy-button').addEventListener('click', async () => {
  const bytes = latestResult?.bytes;
  if (!bytes) return;
  const status = byId('copy-status');
  try {
    await navigator.clipboard.writeText(formatHex(bytes));
    status.textContent = `Copied ${bytes.length} bytes to the clipboard.`;
  } catch {
    byId('recovered-hex').focus();
    byId('recovered-hex').select();
    status.textContent = 'Hex selected. Use your device’s copy command.';
  }
  status.hidden = false;
});
window.addEventListener('pagehide', endCameraSession);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) endCameraSession();
});

if (matchMedia('(max-width: 34rem)').matches) byId('size').value = 100;
setText('screen-dimensions', `${FORMAT.screen.width} × ${FORMAT.screen.height} px`);
setText('grid-dimensions', `${FORMAT.grid.columns} × ${FORMAT.grid.rows} grid`);
setText('physical-size', `${FORMAT.screen.physicalWidthMm} × ${Math.round(FORMAT.screen.physicalWidthMm * FORMAT.screen.height / FORMAT.screen.width)} mm`);
renderResult(undefined);
// Deterministic example bytes keep the first screen immediately scannable.
const example = Uint8Array.from({ length: FORMAT.payloadBytes }, (_, i) => (i * 73 + (i * i >>> 2) + 0x98) & 0xff);
showData(example);
