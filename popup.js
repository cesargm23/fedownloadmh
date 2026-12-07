const video = document.getElementById('video');
const canvas = document.getElementById('canvas');
const statusEl = document.getElementById('status');
const resultEl = document.getElementById('result');
const qrValueEl = document.getElementById('qrValue');
const apiLabelEl = document.getElementById('apiLabel');
const apiResponseEl = document.getElementById('apiResponse');
const scanBtn = document.getElementById('scanBtn');
const fullPageBtn = document.getElementById('fullPageBtn');
const videoWrap = document.getElementById('video-wrap');
const apiTemplateInput = document.getElementById('apiTemplate');
const originEl = document.getElementById('origin');
const manualUuidInput = document.getElementById('manualUuid');
const sendBtn = document.getElementById('sendBtn');
const downloadBtn = document.getElementById('downloadBtn');
const tabSelect = document.getElementById('tabSelect');
const batchProgressEl = document.getElementById('batchProgress');
const cancelBtn = document.getElementById('cancelBtn');

let stream = null;
let scanLoop = null;
let lastValue = null;
let lastValueTS = 0;
let currentTab = null;
let lastDocData = null;
let lastCode = '';
let batchDocs = [];
let batchRunning = false;
let batchCancelled = false;
const SCAN_TIMEOUT_MS = 60000;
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

function isWebTab(tab) {
  try {
    if (!tab.url) return false;
    const u = new URL(tab.url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (_) { return false; }
}

function displayOriginFor(tab) {
  let url = '';
  if (isWebTab(tab)) {
    try { url = new URL(tab.url).origin; } catch (_) {}
  }
  originEl.textContent = url || 'Sin página web';
  originEl.title = url || '';
}

function setSelectedTab(tab) {
  currentTab = tab || null;
  displayOriginFor(currentTab);
}

async function refreshTabs() {
  const tabs = await chrome.tabs.query({});
  const pages = tabs.filter(isWebTab);
  pages.sort((a, b) => (a.active ? -1 : 1));

  const activeId = currentTab && currentTab.id;
  tabSelect.innerHTML = '';
  let bestMatch = null;

  for (const t of pages) {
    const opt = document.createElement('option');
    let origin = '';
    try { origin = new URL(t.url).origin; } catch (_) {}
    opt.value = String(t.id);
    opt.textContent = (t.active ? '● ' : '') + origin + ' — ' + (t.title || '');
    if (t.id === activeId) opt.selected = true;
    tabSelect.appendChild(opt);
  }

  const selectedId = parseInt(tabSelect.value, 10);
  bestMatch = pages.find(t => t.id === selectedId) || pages[0];

  setSelectedTab(bestMatch || null);

  tabSelect.addEventListener('change', () => {
    const id = parseInt(tabSelect.value, 10);
    setSelectedTab(pages.find(t => t.id === id) || null);
  });
}

(async function init() {
  await chrome.storage.local.get({ apiTemplate: DEFAULT_API_TEMPLATE }).then(s => {
    const route = normalizeRoute(s.apiTemplate);
    apiTemplateInput.value = route;
    if (route !== s.apiTemplate) chrome.storage.local.set({ apiTemplate: route });
  });

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    setSelectedTab(tabs[0] || null);
    await refreshTabs();
  } catch (_) {}

  apiTemplateInput.addEventListener('change', () => {
    chrome.storage.local.set({ apiTemplate: apiTemplateInput.value });
  });

  fullPageBtn.addEventListener('click', openFullPage);
  scanBtn.addEventListener('click', toggleScan);
  sendBtn.addEventListener('click', sendManualList);
  downloadBtn.addEventListener('click', downloadAll);
  cancelBtn.addEventListener('click', () => { batchCancelled = true; });
  manualUuidInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) sendManualList();
  });
})();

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
  scanBtn.disabled = busy;
  sendBtn.disabled = busy;
  manualUuidInput.disabled = busy;
  sendBtn.textContent = busy ? '⏳ Procesando…' : '🔎 Consultar lista';
  cancelBtn.classList.toggle('hidden', !busy);
}

async function sendManualList() {
  if (batchRunning) return;
  const { valid, invalid } = parseUuidList(manualUuidInput.value);
  if (!valid.length) {
    setStatus('Ingresa al menos un UUID válido para consultar.', 'error');
    return;
  }
  stopScan();
  await runBatch(valid, invalid);
}

async function runBatch(codes, invalid) {
  batchCancelled = false;
  batchDocs = [];
  lastDocData = null;
  lastCode = '';
  setBatchBusy(true);

  resultEl.classList.remove('hidden');
  fullPageBtn.classList.remove('hidden');
  qrValueEl.textContent = codes.length === 1 ? codes[0] : codes.length + ' códigos';
  apiLabelEl.textContent = '';
  apiResponseEl.textContent = '';
  downloadBtn.classList.add('hidden');
  if (batchProgressEl) batchProgressEl.classList.remove('hidden');

  const detailed = codes.length === 1;
  const lines = [];
  if (invalid.length) {
    lines.push('Ignorados (' + invalid.length + '): ' + invalid.join(', '));
    apiResponseEl.textContent = lines.join('\n');
  }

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
    setStatus('Consultando ' + pos + '…', 'muted');
    if (batchProgressEl) batchProgressEl.textContent = 'Consultando ' + pos + ' — ' + code;
    apiLabelEl.textContent = pos + ' — ' + code;

    let response;
    try {
      response = await callApi(code);
    } catch (e) {
      response = { ok: false, error: String(e && e.message || e) };
    }

    let line;
    if (response && response.ok) {
      const docData = extractDocumento(response.body);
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
        line = code + ' — ✓ ' + downloads.length + ' documento(s) descargado(s) (' + response.status + ')';
      } else if (!downloads.length) {
        okCount++;
        line = code + ' — ✓ sin documento en la respuesta (' + response.status + ')';
      } else {
        errCount++;
        line = code + ' — ⚠ respuesta ok pero falló la descarga (' + saved + '/' + downloads.length + ')';
      }

      if (detailed) {
        apiResponseEl.textContent =
          'Payload enviado:\n' + JSON.stringify(response.payload, null, 2) +
          '\n\nRespuesta (' + response.status + '):\n' + response.body +
          '\n\n' + line;
      }
    } else {
      errCount++;
      if (response && response.status) {
        line = code + ' — ✗ ' + response.status + ' ' + truncateText(response.body || response.error || '', 200);
      } else {
        line = code + ' — ✗ ' + ((response && response.error) || 'sin respuesta');
      }
      if (detailed) {
        apiResponseEl.textContent = line +
          (response && response.payload ? '\n\nPayload:\n' + JSON.stringify(response.payload, null, 2) : '');
      }
    }

    if (!detailed) {
      lines.push(line);
      apiResponseEl.textContent = lines.join('\n');
    }

    if (i < total - 1 && !batchCancelled) await sleep(INTER_ITEM_DELAY_MS);
  }

  if (batchDocs.length) downloadBtn.classList.remove('hidden');

  const summary = 'Listo: ' + okCount + ' ok, ' + errCount + ' error(es).';
  setStatus(summary, errCount ? 'error' : 'ok');
  if (batchProgressEl) batchProgressEl.textContent = summary;

  setBatchBusy(false);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function truncateText(text, max) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

function setStatus(msg, cls) {
  statusEl.textContent = msg;
  statusEl.className = cls || (msg === 'Presiona Iniciar escaneo' ? 'muted' : 'ok');
}

async function toggleScan() {
  if (stream) {
    stopScan();
    return;
  }
  setStatus('Solicitando cámara…');
  scanBtn.disabled = true;

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
  } catch (err) {
    setStatus('Permite el acceso a la cámara en Chrome/Edge.', 'error');
    scanBtn.disabled = false;
    return;
  }

  video.srcObject = stream;
  videoWrap.classList.remove('hidden');
  videoWrap.classList.remove('detecting');
  scanBtn.textContent = '⏹ Detener escaneo';
  scanBtn.disabled = false;
  setStatus('Apunta al código QR.');

  canvas.width = 1280;
  canvas.height = 720;
  lastValue = null;
  scanLoop = requestAnimationFrame(scanFrame);
  setTimeout(() => { if (scanLoop && video.srcObject) { setStatus('Se alcanzó el límite de escaneo.', 'error'); stopScan(); } }, SCAN_TIMEOUT_MS);
}

function stopScan() {
  cancelAnimationFrame(scanLoop);
  scanLoop = null;
  if (stream) {
    stream.getTracks().forEach(t => t.stop());
    stream = null;
  }
  video.srcObject = null;
  videoWrap.classList.add('hidden');
  scanBtn.textContent = '📷 Iniciar escaneo';
  scanBtn.disabled = false;
}

function scanFrame() {
  if (!stream || !video.videoWidth) {
    scanLoop = requestAnimationFrame(scanFrame);
    return;
  }

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

  const code = jsQR(imageData.data, imageData.width, imageData.height);

  if (code && code.data && code.data.trim()) {
    const now = Date.now();
    if (code.data === lastValue && now - lastValueTS > 900) {
      confirmDecoded(code.data);
      return;
    }
    lastValue = code.data;
    lastValueTS = now;
    videoWrap.classList.add('detecting');
  } else {
    videoWrap.classList.remove('detecting');
  }

  scanLoop = requestAnimationFrame(scanFrame);
}

function confirmDecoded(value) {
  stopScan();
  const codigoGeneracion = extractUuid(value);
  if (!codigoGeneracion) {
    resultEl.classList.add('hidden');
    fullPageBtn.classList.add('hidden');
    setStatus('El código QR no contiene un UUID válido.', 'error');
    return;
  }
  showResult(codigoGeneracion, { source: 'qr', raw: value });
}

function buildApiUrl(pageOrigin) {
  const route = normalizeRoute(apiTemplateInput.value);
  if (/^https?:\/\//i.test(route)) {
    try { return { url: new URL(route).href, normalized: true }; } catch (_) {}
  }
  if (pageOrigin) {
    try { return { url: new URL(route, pageOrigin).href, normalized: true }; } catch (_) {}
  }
  return { url: route, normalized: false };
}

async function showResult(codigoGeneracion, meta) {
  const source = (meta && meta.source) === 'manual' ? 'manual' : 'qr';
  const label = source === 'manual' ? 'UUID consultado' : 'Código QR procesado';

  qrValueEl.textContent = codigoGeneracion;
  apiResponseEl.textContent = '';
  downloadBtn.classList.add('hidden');

  let pageOrigin = '';
  if (currentTab && currentTab.url) {
    try { pageOrigin = new URL(currentTab.url).origin; } catch (_) {}
  }

  const response = await callApi(codigoGeneracion, pageOrigin);

  if (response && response.url) {
    apiLabelEl.textContent = 'POST ' + response.url;
  }

  if (response && response.ok) {
    apiResponseEl.textContent =
      'Payload enviado:\n' + JSON.stringify(response.payload, null, 2) +
      '\n\nRespuesta (' + response.status + '):\n' + response.body;
    setStatus(label + ' y la API respondió.', 'ok');

    const docData = extractDocumento(response.body);
    lastDocData = docData;
    lastCode = codigoGeneracion;
    batchDocs = buildDownloads(docData, codigoGeneracion);
    if (batchDocs.length) {
      downloadBtn.classList.remove('hidden');
      downloadAll();
    }
  } else if (response && response.status) {
    apiResponseEl.textContent =
      'Error (' + response.status + '):\n' + (response.body || response.error || '') +
      (response.payload ? '\n\nPayload:\n' + JSON.stringify(response.payload, null, 2) : '');
    lastDocData = null;
    batchDocs = [];
    setStatus(label + ' pero la API respondió con error (' + response.status + ').', 'error');
  } else {
    apiResponseEl.textContent =
      (response && response.error ? 'Error: ' + response.error : '(llamada no ejecutada)') +
      (response && response.payload ? '\n\nPayload:\n' + JSON.stringify(response.payload, null, 2) : '');
    lastDocData = null;
    batchDocs = [];
    setStatus('No se pudo consultar la API.', 'error');
  }

  resultEl.classList.remove('hidden');
  fullPageBtn.classList.remove('hidden');
}

async function callApi(codigoGeneracion, pageOrigin) {
  let tab = currentTab;
  if (!tab || !tab.url) {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      tab = tabs[0] || null;
      if (tab) currentTab = tab;
    } catch (_) {}
  }

  let origin = pageOrigin;
  if (!origin && tab && tab.url) {
    try { origin = new URL(tab.url).origin; } catch (_) {}
  }

  if (!tab || !origin || !/^https?:\/\//.test(origin)) {
    console.log('[QR] callApi sin tab/origen http válido', { tab, origin });
    return { ok: false, error: 'La pestaña seleccionada no es un sitio web (http/https). Elige la pestaña de la app en el selector superior.' };
  }

  const apiCfg = buildApiUrl(origin);

  if (!apiCfg || !apiCfg.url) {
    return { ok: false, error: 'Ruta de API vacía en la configuración.' };
  }

  try {
    new URL(apiCfg.url);
  } catch (_) {
    return { ok: false, error: 'Ruta de API inválida: "' + apiCfg.url + '". Revisa la configuración (debe ser una ruta absoluta o empezar con "/").' };
  }

  console.log('[QR] callApi', { tab: tab.id, origin, url: apiCfg.url, codigoGeneracion });

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [codigoGeneracion, apiCfg.url],
      func: async (codigoGeneracion, url) => {
        try {
          if (location.origin !== new URL(url).origin) {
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
          const res = await fetch(url, {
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
            url: res.url || url
          };
        } catch (e) {
          return { ok: false, error: String(e && e.message || e) };
        }
      }
    });
    const injection = results && results[0];
    if (!injection) {
      return { ok: false, error: 'La inyección en la página no devolvió resultado.' };
    }
    if (injection.error) {
      return { ok: false, error: String(injection.error && injection.error.message || injection.error) };
    }
    if (!injection.result) {
      return { ok: false, error: 'La inyección en la página no devolvió respuesta.' };
    }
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

function openFullPage() {
  stopScan();
  const url = chrome.runtime.getURL('scanner.html');
  chrome.storage.local.get({ apiTemplate: DEFAULT_API_TEMPLATE }).then(s => {
    let pageTabId = null;
    let pageOrigin = '';
    if (currentTab && currentTab.url) {
      try { pageOrigin = new URL(currentTab.url).origin; } catch (_) {}
      if (pageOrigin && !pageOrigin.startsWith('null')) pageTabId = currentTab.id;
    }
    const route = normalizeRoute(s.apiTemplate || apiTemplateInput.value);
    chrome.storage.local.set({ pageTabId, pageOrigin, apiTemplate: route });
  });
  chrome.tabs.create({ url });
}