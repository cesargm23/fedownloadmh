# QR Scanner API

Extensión de Chrome/Edge (Manifest V3) para escanear códigos QR o pegar UUIDs y
consultar una API **del mismo origen** de la pestaña activa, reutilizando la
sesión del usuario, y descargar el documento resultante en JSON.

## Características

- Escaneo de QR con la cámara usando `jsQR` (sin servicios externos).
- Consulta por UUID individual o **por lotes**: pega una lista separada por
  Enter, coma o punto y coma.
- Procesamiento **estrictamente secuencial**: una consulta → espera a que el
  archivo termine de descargarse → pausa de 500 ms → siguiente código.
- Deduplicación automática de UUIDs repetidos.
- Continúa con el resto si un código falla y muestra un resumen (`ok`/errores).
- Botón **Detener** para cortar el lote tras el elemento actual.
- Descarga automática de `documento-<UUID>.json`; si una respuesta trae varios
  documentos, usa sufijos `-1`, `-2`, etc.
- Inyecta `selloRecibido` (de `body[0].selloRecibido`) en la **raíz** del JSON,
  junto con el objeto `documento` y el nodo `EstadoDTE`.
- Dos modos de uso: **panel lateral** y **pantalla completa**.

## Requisitos

- Chrome, Edge o Chromium **114 o superior** (por el Side Panel).
- Acceso a la cámara.
- Estar logueado en la aplicación web cuyo `sessionStorage` y cookies se usan
  para autenticar la consulta.

## Instalación

1. Descarga/descomprime el paquete (`.zip` o `.tar.gz`) en una carpeta estable.
2. Abre `chrome://extensions` (o `edge://extensions`).
3. Activa **Modo de desarrollador**.
4. Pulsa **Cargar descomprimida** y selecciona la carpeta descomprimida.
5. Fija la extensión en la barra de herramientas si lo deseas.

> Guía detallada en [`INSTALL.md`](INSTALL.md).

## Uso

### Consulta individual

1. Abre la app en una pestaña y loguéate.
2. Abre el panel lateral de la extensión y selecciona esa pestaña en el
   desplegable superior.
3. Escanea un QR o escribe el UUID y pulsa **Consultar**.
4. El documento se descarga automáticamente.

### Consulta por lotes

1. Pega varios UUIDs en el área de texto, separados por Enter, coma o `;`.
2. Pulsa **Consultar lista**.
3. La extensión los procesa uno a uno, en orden, mostrando el progreso y el
   resumen final. Puedes pulsar **Detener** para cortar el lote.
4. Los documentos se descargan como `documento-<UUID>.json`.

> Nota: Chrome puede pedir confirmación la primera vez que se descargan varios
> archivos seguidos.

### Pantalla completa

El botón **Abrir escaneo en pantalla completa** abre `scanner.html` en una
pestaña, útil en móviles o cuando el panel lateral es incómodo.

## Cómo funciona

1. Se selecciona una pestaña web (http/https).
2. Al consultar, la extensión inyecta una función en esa pestaña con
   `chrome.scripting.executeScript`.
3. Dentro de la página se leen de `sessionStorage`:
   - `usuarioNit`
   - `rc` (JSON con `nit` y `dui`)
   - `token`
4. Se construye el payload:
   ```json
   {
     "codigoGeneracion": "<UUID>",
     "nitEmision": "<nit>",
     "duiEmision": "<dui>",
     "tipoRpt": "R"
   }
   ```
5. Se hace `POST` a la API del mismo origen con `credentials: 'include'` y
   cabecera `Authorization: Bearer <token>`.
6. Si la respuesta contiene `documento`, se construye el JSON de salida y se
   descarga.

La verificación de `location.origin` evita enviar la petición a un origen
distinto del de la pestaña seleccionada.

## Configuración

- **Ruta de la API**: se guarda en `chrome.storage.local` bajo `apiTemplate`.
  Por defecto: `/prod/consulta/query/listaByFilter`.
  Admiten rutas relativas (`/ruta`) o absolutas del mismo origen.
- **Pausa entre códigos**: 500 ms (constante `INTER_ITEM_DELAY_MS`).
- **Timeout de descarga**: 120 s (constante `DOWNLOAD_TIMEOUT_MS`).

## Estructura del proyecto

```
manifest.json      Configuración MV3 (side panel, permisos, iconos)
background.js      Abre el panel lateral al hacer clic en el ícono
popup.html/.js/.css   Panel lateral (escaneo + consulta por lotes)
scanner.html/.js/.css Escaneo a pantalla completa
vendor/jsqr.js     Decodificador de QR
icons/             Iconos 16/48/128
build.sh           Empaquetado en dist/
INSTALL.md         Guía de instalación
Mejoras/           Notas de cambios y memoria del proyecto
```

## Empaquetado

En Linux/macOS (o Git Bash en Windows):

```sh
sh build.sh
```

Genera el paquete en `dist/` (`.zip` si hay `zip`, si no `.tar.gz`). Si hay
`openssl`, crea `key.pem` y embebe la clave pública en el manifest del paquete
para mantener un **ID de extensión estable**.

> Conserva `key.pem` en privado; solo sirve para firmar/actualizar el paquete.

## Permisos

| Permiso | Uso |
| --- | --- |
| `activeTab`, `scripting` | Inyectar la consulta en la pestaña seleccionada |
| `storage` | Guardar la ruta de API y el contexto de la pestaña |
| `downloads` | Guardar los documentos JSON |
| `sidePanel` | Mostrar la interfaz en el panel lateral |
| `host_permissions: <all_urls>` | Acceder a pestañas web para leer `sessionStorage` y llamar a la API |

## Seguridad y privacidad

- El `token` y los datos de sesión se leen de la pestaña y se envían **solo**
  al mismo origen de la API.
- No se envían datos a servidores de terceros ni se usan servicios de analítica.
- El permiso `<all_urls>` es amplio; si solo se usa con un dominio conocido,
  conviene restringirlo a ese origen.

## Solución de problemas

- **No se puede consultar**: selecciona la pestaña correcta de la app en el
  desplegable; debe ser `http/https` y estar logueada.
- **Error de origen distinto**: la ruta de API no coincide con el origen de la
  pestaña seleccionada.
- **No abre la cámara**: concede permisos de cámara a la extensión.
- **El proveedor bloquea**: verifica que el proceso sea secuencial y ajusta la
  pausa (`INTER_ITEM_DELAY_MS`) si es necesario.
- **Descargas repetidas**: Chrome puede pedir permiso al descargar varios
  archivos; acéptalo.

## Licencia

Indica aquí la licencia de tu proyecto.
