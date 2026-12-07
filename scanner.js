const video = document.getElementById('video');
const statusEl = document.getElementById('status');
const resultEl = document.getElementById('result');
const qrValueEl = document.getElementById('qrValue');
const apiLabelEl = document.getElementById('apiLabel');
const apiResponseEl = document.getElementById('apiResponse');
const rescanBtn = document.getElementById('rescanBtn');
const closeBtn = document.getElementById('closeBtn');
const manualUuidInput = document.getElementById('manualUuid');
const downloadBtn = document.getElementById('downloadBtn');
const sendManualBtn = document.getElementById('sendManualBtn');
const cancelBtn = document.getElementById('cancelBtn');
let lastDocData = null;
let lastCode = '';
let batchDocs = [];
let batchRunning = false;
let batchCancelled = false;

document.querySelector('title').textContent = 'Escáner QR';

const canvas = document.createElement('canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });

let stream = null;
let scanLoop = null;
let lastValue = null;
let lastValueTS = 0;

const DEFAULT_API_TEMPLATE = '/prod/consulta/query/listaByFilter';
const UUID_RE = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;
const UUID_GLOBAL_RE = new RegExp(UUID_RE.source, 'g');
const INTER_ITEM_DELAY_MS = 500;
const DOWNLOAD_TIMEOUT_MS = 120000;

function extractUuid(text) {
  const m = UUID_RE.exec(String(text == null ? '' : text));
  return m ? m[0] : null;
}

function normalizeRoute(value) {
  const v = String(value == null ? '' : value).trim();
  if (!v || v === '{qr}') return DEFAULT_API_TEMPLATE;
  return v;
}

chrome.storage.local.get({ apiTemplate: DEFAULT_API_TEMPLATE, pageTabId: null, pageOrigin: '' }).then(config => {
  window._config = config;

  initCamera();
}).catch(() => initCamera());

function setStatus(msg) {
  statusEl.textContent = msg;
}

async function initCamera() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    video.srcObject = stream;

    video.onloadedmetadata = () => {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      scanLoop = requestAnimationFrame(scanFrame);
    };
    setStatus('Apunta al código QR');
  } catch (err) {
    setStatus('Cámara no disponible: ' + (err && err.message || err));
  }
}

function scanFrame() {
  if (!stream || !video.videoWidth) {
    scanLoop = requestAnimationFrame(scanFrame);
    return;
  }
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const code = jsQR(imageData.data, imageData.width, imageData.height);

  if (code && code.data && code.data.trim()) {
    const now = Date.now();
    if (code.data === lastValue && now - lastValueTS > 900) {
      stopCamera();
      processDecoded(code.data, 'qr');
      return;
    }
    lastValue = code.data;
    lastValueTS = now;
    setStatus('Detectado…');
  }
  scanLoop = requestAnimationFrame(scanFrame);
}

function stopCamera() {
  cancelAnimationFrame(scanLoop);
  scanLoop = null;
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  video.srcObject = null;
}

async function processDecoded(rawValue) {
  const codigoGeneracion = extractUuid(rawValue);
  if (!codigoGeneracion) {
    setStatus('El código QR no contiene un UUID válido.');
    return;
  }
  await runBatch([codigoGeneracion], []);
}

function parseUuidList(text) {
  const chunks = String(text == null ? '' : text)
    .split(/[\n,;]+/)
    .map(s => s.trim())
    .filter(Boolean);
  const valid = [];
  const invalid = [];
  const seen = new Set();
  for (const chunk of chunks) {
    const uuids = chunk.match(UUID_GLOBAL_RE) || [];
    if (!uuids.length) { invalid.push(chunk); continue; }
    for (const uuid of uuids) {
      const key = uuid.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      valid.push(uuid);
    }
  }
  return { valid, invalid };
}

function setBatchBusy(busy) {
  batchRunning = busy;
  rescanBtn.disabled = busy;
  sendManualBtn.disabled = busy;
  manualUuidInput.disabled = busy;
  cancelBtn.classList.toggle('hidden', !busy);
}

async function sendManualList() {
  if (batchRunning) return;
  const { valid, invalid } = parseUuidList(manualUuidInput.value);
  if (!valid.length) {
    setStatus('Ingresa al menos un UUID válido.');
    return;
  }
  stopCamera();
  await runBatch(valid, invalid);
}

async function runBatch(codes, invalid) {
  batchCancelled = false;
  batchDocs = [];
  lastDocData = null;
  lastCode = '';
  setBatchBusy(true);

  resultEl.classList.add('visible');
  qrValueEl.textContent = codes.length === 1 ? codes[0] : codes.length + ' códigos';
  apiLabelEl.textContent = '';
  apiResponseEl.textContent = '';
  downloadBtn.classList.add('hidden');

  const cfg = window._config || {};
  const detailed = codes.length === 1;
  const lines = [];
  if (invalid.length) lines.push('Ignorados (' + invalid.length + '): ' + invalid.join(', '));

  let okCount = 0;
  let errCount = 0;
  const total = codes.length;

  for (let i = 0; i < total; i++) {
    if (batchCancelled) {
      lines.push('Detenido por el usuario. Faltan ' + (total - i) + ' código(s).');
      if (!detailed) apiResponseEl.textContent = lines.join('\n');
      break;
    }
    const code = codes[i];
    const pos = (i + 1) + '/' + total;
    setStatus('Consultando ' + pos + '…');
    apiLabelEl.textContent = pos + ' — ' + code;

    let resp = null;
    if (cfg.pageTabId && cfg.pageOrigin) {
      resp = await fetchFromPage(code, cfg.pageOrigin);
      if (resp && resp.url) apiLabelEl.textContent = pos + ' — POST ' + resp.url;
    }

    let line;
    if (resp && resp.ok) {
      const docData = extractDocumento(resp.body);
      const downloads = buildDownloads(docData, code);
      batchDocs = batchDocs.concat(downloads);
      lastDocData = docData;
      lastCode = code;

      let saved = 0;
      for (const dl of downloads) {
        const done = await downloadAndWait(dl.data, dl.filename);
        if (done) saved++;
      }

      if (downloads.length && saved === downloads.length) {
        okCount++;
        line = code + ' — ✓ ' + downloads.length + ' documento(s) descargado(s) (' + resp.status + ')';
      } else if (!downloads.length) {
        okCount++;
        line = code + ' — ✓ sin documento en la respuesta (' + resp.status + ')';
      } else {
        errCount++;
        line = code + ' — ⚠ respuesta ok pero falló la descarga (' + saved + '/' + downloads.length + ')';
      }

      if (detailed) {
        apiResponseEl.textContent =
          'Payload enviado:\n' + JSON.stringify(resp.payload, null, 2) +
          '\n\nRespuesta (' + resp.status + '):\n' + resp.body +
          '\n\n' + line;
      }
    } else if (resp && resp.status) {
      errCount++;
      line = code + ' — ✗ ' + resp.status + ' ' + truncateText(resp.body || resp.error || '', 200);
      if (detailed) {
        apiResponseEl.textContent = line +
          (resp.payload ? '\n\nPayload:\n' + JSON.stringify(resp.payload, null, 2) : '');
      }
    } else {
      errCount++;
      line = code + ' — ✗ ' + ((resp && resp.error) || 'sin llamada a API (no se detectó una página web activa)');
      if (detailed) apiResponseEl.textContent = line;
    }

    if (!detailed) {
      lines.push(line);
      apiResponseEl.textContent = lines.join('\n');
    }

    if (i < total - 1 && !batchCancelled) await sleep(INTER_ITEM_DELAY_MS);
  }

  if (batchDocs.length) downloadBtn.classList.remove('hidden');
  const summary = 'Listo: ' + okCount + ' ok, ' + errCount + ' error(es).';
  setStatus(summary);
  setBatchBusy(false);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function truncateText(text, max) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

async function fetchFromPage(codigoGeneracion, pageOrigin) {
  const cfg = window._config || {};
  const route = normalizeRoute(cfg.apiTemplate);
  let url;
  if (/^https?:\/\//i.test(route)) {
    url = route;
  } else {
    try {
      url = new URL(route, pageOrigin).href;
    } catch (_) {
      return { ok: false, error: 'Ruta de API inválida: "' + route + '". Revisa la configuración.' };
    }
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: cfg.pageTabId },
      args: [codigoGeneracion, url],
      func: async (codigoGeneracion, fullUrl) => {
        try {
          if (location.origin !== new URL(fullUrl).origin) {
            return { ok: false, error: 'Origen de página distinto del esperado.' };
          }
          const usuarioNit = (sessionStorage.getItem('usuarioNit') || '').trim();
          let nitEmision = usuarioNit;
          let duiEmision = usuarioNit;
          const rcRaw = sessionStorage.getItem('rc');
          if (rcRaw) {
            try {
              const rc = JSON.parse(rcRaw);
              if (rc && typeof rc === 'object') {
                if (rc.nit != null && String(rc.nit).trim()) nitEmision = String(rc.nit).trim();
                if (rc.dui != null && String(rc.dui).trim()) duiEmision = String(rc.dui).trim();
              }
            } catch (_) {}
          }
          const token = (sessionStorage.getItem('token') || '').trim();
          const authorization = token && !/^Bearer\s/i.test(token) ? 'Bearer ' + token : token;
          const payload = {
            codigoGeneracion,
            nitEmision,
            duiEmision,
            tipoRpt: 'R'
          };
          const res = await fetch(fullUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'application/json',
              'Authorization': authorization
            },
            credentials: 'include',
            body: JSON.stringify(payload)
          });
          const body = await res.text();
          return {
            ok: res.ok,
            status: res.status,
            body,
            payload,
            url: res.url || fullUrl
          };
        } catch (e) {
          return { ok: false, error: String(e && e.message || e) };
        }
      }
    });
    const injection = results && results[0];
    if (!injection) return { ok: false, error: 'La inyección en la página no devolvió resultado.' };
    if (injection.error) {
      return { ok: false, error: String(injection.error && injection.error.message || injection.error) };
    }
    if (!injection.result) return { ok: false, error: 'La inyección en la página no devolvió respuesta.' };
    return injection.result;
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

function buildDocumentoWithEstado(parent) {
  if (!parent || typeof parent !== 'object' || parent.documento == null) return null;
  const doc = parent.documento;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return doc;
  const estado = {};
  for (const key of Object.keys(parent)) {
    if (key === 'documento') continue;
    if (key === 'selloRecibido') continue;
    estado[key] = parent[key];
  }
  return Object.assign({}, doc, {
    selloRecibido: parent.selloRecibido,
    EstadoDTE: estado
  });
}

function extractDocumento(rawBody) {
  try {
    const parsed = JSON.parse(rawBody);
    if (Array.isArray(parsed.body)) {
      const docs = parsed.body.map(buildDocumentoWithEstado).filter(d => d != null);
      if (docs.length === 1) return docs[0];
      if (docs.length > 1) return docs;
    }
    if (parsed.body && parsed.body.documento) return buildDocumentoWithEstado(parsed.body);
    if (parsed.documento != null) return buildDocumentoWithEstado(parsed);
  } catch (_) {}
  return null;
}

function buildDownloads(docData, code) {
  if (docData == null) return [];
  const safe = String(code || 'documento').trim() || 'documento';
  if (Array.isArray(docData)) {
    return docData.map((data, i) => ({ data, filename: 'documento-' + safe + '-' + (i + 1) + '.json' }));
  }
  return [{ data: docData, filename: 'documento-' + safe + '.json' }];
}

function downloadAndWait(data, filename) {
  return new Promise(resolve => {
    let blobUrl;
    try {
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      blobUrl = URL.createObjectURL(blob);
    } catch (_) {
      resolve(false);
      return;
    }
    let settled = false;
    let timer = null;
    let downloadId = null;
    const finish = ok => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(onChanged);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      resolve(ok);
    };
    const onChanged = delta => {
      if (delta.id !== downloadId) return;
      if (delta.state && delta.state.current === 'complete') finish(true);
      else if (delta.state && delta.state.current === 'interrupted') finish(false);
    };
    timer = setTimeout(() => finish(false), DOWNLOAD_TIMEOUT_MS);
    chrome.downloads.download({ url: blobUrl, filename, saveAs: false }, id => {
      if (chrome.runtime.lastError || id == null) { finish(false); return; }
      downloadId = id;
      chrome.downloads.onChanged.addListener(onChanged);
      chrome.downloads.search({ id }, items => {
        const item = items && items[0];
        if (item && item.state === 'complete') finish(true);
        else if (item && item.state === 'interrupted') finish(false);
      });
    });
  });
}

async function downloadAll() {
  if (!batchDocs.length) return;
  downloadBtn.disabled = true;
  for (const dl of batchDocs) await downloadAndWait(dl.data, dl.filename);
  downloadBtn.disabled = false;
}

rescanBtn.addEventListener('click', () => {
  if (batchRunning) return;
  resultEl.classList.remove('visible');
  downloadBtn.classList.add('hidden');
  cancelBtn.classList.add('hidden');
  lastValue = null;
  initCamera();
});

downloadBtn.addEventListener('click', downloadAll);
sendManualBtn.addEventListener('click', sendManualList);
cancelBtn.addEventListener('click', () => { batchCancelled = true; });

manualUuidInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) sendManualList();
});

closeBtn.addEventListener('click', () => window.close());