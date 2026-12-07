# Instalación — QR Scanner API

Extensión portable para Chrome/Edge/Chromium **114 o superior**.

## 1. Cargar la extensión (una sola vez por equipo)

1. Descomprime el paquete (`qr-scanner-api-vX.Y.zip` o `.tar.gz`) en una carpeta estable
   (no la muevas después, o vuelve a cargarla).
2. Abre `chrome://extensions` en el navegador.
3. Activa **Modo de desarrollador** (arriba a la derecha).
4. Pulsa **Cargar descomprimida** y selecciona la carpeta descomprimida.
5. La extensión queda instalada. Fíjala en la barra de herramientas si lo deseas.

> En Edge el procedimiento es idéntico en `edge://extensions`.

## 2. Uso

- Haz clic en el ícono de la extensión: se abre el **panel lateral** (side panel).
  El panel **no se cierra** al hacer clic en la página ni al cambiar de pestaña.
- Selecciona la pestaña de la app en el desplegable superior (de ahí se toman
  `sessionStorage`, el `usuarioNit`/`rc` y el origen para la API).
- Escanea un QR o escribe un UUID manual y pulsa **Consultar**.
- Si la respuesta trae `documento`, se descarga automáticamente `documento.json`
  (incluye el nodo `EstadoDTE`). El botón "Guardar documento.json" permite repetir la descarga.
- **Abrir escaneo en pantalla completa** abre `scanner.html` en una pestaña (útil en móvil).

## 3. Generar un paquete

En Linux/macOS (o Git Bash en Windows):

```sh
sh build.sh
```

Genera el paquete en `dist/`. Si hay `zip` disponible produce un `.zip`; si no, un `.tar.gz`.
Si hay `openssl`, además genera `key.pem` y embebe la clave pública en el manifest del paquete
para que el **ID de la extensión** sea estable entre equipos.

> Conserva `key.pem` en privado y no lo distribuyas: solo se usa para firmar/actualizar el paquete.

## 4. Opcional: instalar sin el paso manual

La instalación silenciosa (sin "Cargar descomprimida") requiere una de estas vías, que no forman
parte de este paquete:

- **Chrome Web Store** (aunque sea no listada): instalación con un clic y auto-actualización.
- **Política empresarial** (`ExtensionInstallForcelist` / `ExtensionSettings`): fuerza la instalación
  en equipos gestionados (GPO, registro de Windows, MDM). Consulta a tu administrador.

Para obtener un `.crx` con ID fijo también puedes usar `chrome://extensions` →
**Empaquetar extensión** (genera `.crx` y `.pem`).
