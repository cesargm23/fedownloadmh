# Memoria — Carga por lotes de UUIDs (secuencial estricta)

Fecha: 2026-12-07
Extensión: QR Scanner API (MV3)

## Objetivo

Permitir pegar un listado de códigos (UUIDs) separados por Enter, coma o
punto y coma, y procesarlos **uno detrás de otro** en serie estricta:
consultar la API, esperar a que el documento termine de descargarse y solo
entonces pasar al siguiente código. Un solo UUID debe seguir funcionando
igual que antes.

Motivo clave: evitar que el proveedor bloquee por peticiones/descargas
simultáneas. Nada de `Promise.all` ni de disparar operaciones sin `await`.

## Decisiones acordadas

- Alcance: **panel lateral** (`popup.*`) **y** pantalla completa (`scanner.*`).
- Nombre de archivos: `documento-<UUID>.json`. Si una respuesta trae varios
  documentos, `documento-<UUID>-1.json`, `-2`, etc.
- Ante error en un código: registrar y **continuar** con el resto.
- Duplicados: **deduplicar** UUIDs preservando el orden de aparición.
- Descargas: se espera a que cada archivo **finalice** antes del siguiente.
- Pausa entre códigos: **500 ms**.

## Detalle de implementación

### Parseo de la lista
- `parseUuidList(text)`:
  - Divide por saltos de línea, comas y punto y coma: `/[\n,;]+/`.
  - En cada fragmento extrae UUID(s) con una regex global.
  - Deduplica por minúsculas preservando orden.
  - Devuelve `{ valid, invalid }`.

### UI
- `#manualUuid` pasa de `<input>` a `<textarea rows="4">`.
- Etiqueta "UUIDs (uno por línea o separados por coma)".
- Botón "🔎 Consultar lista".
- Botón "⏹ Detener" visible solo durante el lote.
- Línea de progreso `#batchProgress` en el panel lateral.
- Botón de descarga: "⬇ Guardar todos los documentos".
- Enter en el textarea = salto de línea; Ctrl/Cmd+Enter envía.

### Descarga secuencial real
- `downloadAndWait(data, filename)`:
  - Crea Blob + objectURL y llama `chrome.downloads.download({ saveAs:false })`.
  - Resuelve **solo** cuando `chrome.downloads.onChanged` reporta
    `state === 'complete'` (o `'interrupted'` / timeout de seguridad).
  - Verifica con `chrome.downloads.search` por si terminó antes de enganchar
    el listener.
  - Revoca el objectURL al finalizar.
- `buildDownloads(docData, code)`: normaliza el resultado de
  `extractDocumento` (objeto o arreglo) a una lista `{ data, filename }`.
- `downloadAll()`: re-descarga en serie la colección acumulada del lote.

### Bucle del lote (serial)
```
for (let i = 0; i < codes.length; i++) {
  if (batchCancelled) break;
  setStatus(`Consultando ${i+1}/${total}…`);
  const resp = await callApi(code);          // una petición a la vez
  const downloads = buildDownloads(extractDocumento(resp.body), code);
  for (const dl of downloads)
    await downloadAndWait(dl.data, dl.filename);  // espera fin de descarga
  await sleep(500);                          // respiro entre códigos
}
```
- Sin concurrencia, sin `Promise.all`.
- Contadores `ok` / `error`; resumen final `Listo: X ok, Y error(es).`
- `batchRunning` evita reentrada; textarea y botón deshabilitados mientras corre.
- `batchCancelled` corta **tras** el elemento actual (nunca a mitad de una descarga).

### Resultados en pantalla
- Un solo código: vista detallada (payload + respuesta + estado), como antes.
- Varios códigos: resumen por línea, p. ej.
  `uuid — ✓ 1 documento(s) descargado(s) (200)` o `uuid — ✗ 401 …`.

## Archivos tocados
- `Mejoras/memoria-carga-por-lotes.md` (este archivo).
- `popup.html`, `popup.css`, `popup.js`.
- `scanner.html`, `scanner.css`, `scanner.js`.

## Verificación
1. Un UUID: mismo comportamiento (API + descarga `documento-<UUID>.json`).
2. Lista de 3 con 1 error: descarga secuencial de válidos, reporta error y sigue.
3. En `chrome://downloads` los archivos aparecen en orden, uno a la vez.
4. Duplicados: se procesan una sola vez.
5. Probar en panel lateral y en pantalla completa.

## Cambio posterior — `selloRecibido` en la raíz

La API devuelve `body[0].selloRecibido`. Antes solo se guardaba el objeto
`body[0].documento` (con los hermanos dentro de `EstadoDTE`). Ahora, en
`buildDocumentoWithEstado` (`popup.js` y `scanner.js`) se inyecta
`selloRecibido` en la **raíz** del JSON descargado y se **excluye** de
`EstadoDTE`:

```js
for (const key of Object.keys(parent)) {
  if (key === 'documento') continue;
  if (key === 'selloRecibido') continue;
  estado[key] = parent[key];
}
return Object.assign({}, doc, {
  selloRecibido: parent.selloRecibido,
  EstadoDTE: estado
});
```

Así el `documento-<UUID>.json` incluye `selloRecibido` únicamente arriba.
Aplica a respuestas donde `body` es arreglo (cada elemento) y a los formatos
`body.documento` / `documento`.

