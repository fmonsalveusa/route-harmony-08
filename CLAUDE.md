# CLAUDE.md — Contexto del proyecto Dispatch Up TMS

## Sobre el usuario

- **Nombre:** Francisco Monsalve (Fran)
- **Idioma:** Español latinoamericano, tono directo, sin rodeos
- **Nivel técnico:** Intermedio — entiende muchas cosas y aprende rápido
- **Negocio:** Owner Operators de Boxtruck y Hotshot, dueño de 58 Logistics LLC y AG-AR Transportation LLC
- **Ubicación:** Charlotte, NC (zona horaria Eastern)

## Cómo trabajar conmigo

- **Sé breve y ve al grano.** No expliques diagnósticos técnicos en detalle. No describas lo que vas a hacer — solo ejecuta y da el resultado final.
- **Responde en español** latinoamericano, tono conversacional.
- **Primero la respuesta, luego la explicación** si es necesaria. Máximo 2-3 párrafos.
- **No repitas lo que ya dije.** No parafrasees mi pregunta.
- **No me pidas que edite archivos manualmente.** Modifica tú el archivo y pásalo listo.
- **Siempre verifica antes de entregar:** usa `git diff --stat`, `Select-String`, o grep para confirmar que los cambios son correctos y que no se perdió nada.
- **Antes de tocar cualquier archivo, sácalo de git** (`git show HEAD:ruta`) para partir de la versión real, no de una copia local potencialmente desactualizada.

## Arquitectura del proyecto

### Repositorio
- **Repo:** `github.com/fmonsalveusa/route-harmony-08`
- **Local:** `C:\Users\fmons\route-harmony-08`
- **Es UN SOLO repo** para TMS web + driver mobile app

### Stack
- **Frontend:** React + TypeScript + Vite + TanStack Query + Tailwind CSS + shadcn/ui
- **Backend:** Supabase (PostgreSQL + Auth + Storage + Edge Functions + Realtime)
- **Supabase project ref:** `tejzatzzwivvaznxyqej`
- **Tenant ID:** `7b4e906b-3d75-44ba-a8b0-64bc923a3c36`
- **Mobile:** Capacitor 8 (core 8.1.0, android 8.3.0, ios 8.3.0)
- **iOS:** bundle `com.dispatchup.driver`, App Store ID `6761345616`, Team ID `AY3TN9N54Z`
- **Android:** package `com.dispatchup.app` (cuenta de organización 58 Logistics; antes `com.dispatchup.driver2`), keystore `C:\Users\fmons\my-keystore.keystore`, alias `dispatchup`

### Deploy
- **TMS Web:** Vercel auto-deploy al push a `main` → `www.dispatch-up.com`
- **Mobile app:** Codemagic (workflows separados Android/iOS). La app carga el JS desde `server.url: 'https://www.dispatch-up.com'` (NO usa archivos locales). Cambios de JS llegan sin recompilar, cambios nativos (plugins, permisos) requieren recompilar.
- **Edge Functions:** `supabase functions deploy <nombre> --project-ref tejzatzzwivvaznxyqej`
- **Landing page:** Mismo repo, misma URL

### Empresas
- **58 Logistics LLC** — company_id: `21f1d144-908f-4b6b-85e6-1e15e33ac0a3`, MC# 1708664
- **AG-AR Transportation LLC** — company_id: `789196fd-825a-45ea-b9e2-6da6bc189b10`, MC# 1155701

## Estructura de archivos clave

### TMS Web (admin/dispatcher)
- `src/pages/Loads.tsx` — Página principal de cargas
- `src/pages/Tracking.tsx` — Rastreo en tiempo real de flota
- `src/pages/Maintenance.tsx` — Mantenimiento de camiones (odómetro manual)
- `src/pages/Documents.tsx` — Documentos de firma electrónica
- `src/components/LoadFormDialog.tsx` — Formulario crear/editar carga
- `src/components/LoadDetailPanel.tsx` — Detalle de carga (paradas, fotos, rate confirmation)
- `src/components/StopPhotoGrid.tsx` — Grilla de fotos por parada (tiles con zoom)
- `src/components/StopDocumentGroup.tsx` — BOL/POD thumbnails
- `src/components/AppLayout.tsx` — Layout principal (menú, notificaciones, reminder)
- `src/components/LiveNotificationToasts.tsx` — Popups de notificaciones en tiempo real
- `src/components/MaintenanceReminder.tsx` — Recordatorio cada 48h a las 9AM Eastern
- `src/contexts/AuthContext.tsx` — Autenticación (SENSIBLE — no reinicia al cambiar de pestaña)
- `src/contexts/DriverTrackingContext.tsx` — Lógica de tracking GPS
- `src/hooks/useLoads.ts` — Hook de cargas (LOADS_SELECT define qué campos se traen)
- `src/hooks/useLoadStops.ts` — Hook de paradas (saveStops actualiza sin borrar: `save_load_stops`)
- `src/hooks/usePodDocuments.ts` — Hook de fotos/documentos de parada
- `src/hooks/useTruckMaintenance.ts` — Hook de mantenimiento (cálculo por odómetro)
- `src/lib/nativeTracking.ts` — Plugin GPS background (@capgo/background-geolocation)

### Driver Mobile App
- `src/pages/driver-app/DriverLoadDetail.tsx` — Detalle de carga del driver
- `src/pages/driver-app/DriverLoads.tsx` — Lista de cargas del driver
- `src/pages/driver-app/DriverProfile.tsx` — Perfil del driver
- `src/pages/driver-app/DriverTracking.tsx` — Pantalla de tracking GPS
- `src/components/driver-app/StopCard.tsx` — Card de parada donde el driver sube fotos

### Edge Functions (Supabase)
- `supabase/functions/driver-onboarding/index.ts` — Onboarding de drivers (firma leasing, crea driver)
- `supabase/functions/extract-pdf/index.ts` — Extracción IA de datos de rate confirmation
- `supabase/functions/send-meeting-request/index.ts` — Envío email de reunión (Gmail SMTP)

### Configuración nativa
- `ios/App/App/Info.plist` — Permisos iOS (ubicación, background modes)
- `android/app/src/main/AndroidManifest.xml` — Permisos Android
- `android/app/src/main/res/values/strings.xml` — Config notificación GPS background
- `capacitor.config.ts` — Config Capacitor (server.url, useLegacyBridge)

## Base de datos — Tablas importantes

### loads
- Campos principales: `id`, `reference_number`, `origin`, `destination`, `pickup_date`, `delivery_date`, `pickup_time`, `delivery_time`, `total_rate`, `status`, `driver_id` (TEXT, no UUID), `truck_id`, `dispatcher_id`, `company_id`, `pdf_url`, `factoring`
- Status flow: planned → dispatched → in_transit → on_site_pickup → picked_up → on_site_delivery → delivered
- `factoring`: pending → ready (al cambiar a ready se genera pago automáticamente via trigger `trg_generate_payment_on_factoring_ready`)

### load_stops
- `id`, `load_id`, `stop_type` (pickup/delivery), `address`, `stop_order`, `date`, `time` (TEXT), `photos` (JSONB), `tenant_id`
- **Al editar una carga las paradas NO se borran** (2026-12-23): `saveStops` llama a la función SQL `save_load_stops` (todo o nada), que actualiza cada parada con su mismo `id`, agrega las nuevas y quita solo las quitadas (sus fotos pasan a otra del mismo tipo). Fotos, POD, llegada/salida y detention quedan en su sitio. Si cambia la dirección se limpian ubicación y llegada/salida. Millas y ruta solo se borran si cambió el recorrido. Si alguien cambió las paradas mientras se editaba, no guarda y avisa. Nunca volver a borrar y recrear `load_stops`: así se perdían las fotos.
- Al volver a leer el RC en una carga existente, `keepStopIds` (`src/lib/matchStops.ts`) le pasa a cada parada leída el `id` de la que ya estaba.
- **Orden de paradas** (2026-12-07): el formulario agrupa Pick Up / Delivery y "Agregar Pick Up" inserta después del último pickup, así que todo quedaba P→P→D→D. Con más de 2 paradas sale "Orden de la ruta" (`LoadFormDialog.tsx`, `moveStop`) con flechas ↑↓ para el orden real (ej. #2835704: P1 Rocky Mount → D1 West Nyack → P2 West Nyack → D2 Rocky Mount). Al reordenar, cada parada conserva su `id`, así que sus fotos y llegada/salida la siguen. El detalle, el driver app y Tracking muestran por `stop_order`.

### pod_documents
- `id`, `load_id`, `stop_id`, `file_url`, `file_name`, `file_type`, `tenant_id`, `created_at`
- Bucket: `driver-documents`
- ⚠️ Necesita constraint UNIQUE en `driver_id` para upsert (en `driver_locations`)

### drivers
- `id` (UUID), `name`, `email`, `truck_id` (TEXT, apunta a trucks.id)
- Relación inversa: `drivers.truck_id` → `trucks.id` (NO es `trucks.driver_id`)
- `service_type`: 'owner_operator', 'company_driver', etc.
- Columnas de documentos: `leasing_agreement_url` (AG-AR), `leasing_agreement_58_url` (58 Logistics), `service_agreement_url`
- **Driver Inactive** (2026-12-04): el camión NO se desactiva solo (no hay trigger). Al pasar un driver a Inactive (chip de la lista o Editar driver, `src/pages/Drivers.tsx`), si su camión sigue activo sale "¿Desactivar también el camión?" → Sí lo pasa a Inactive en Fleet. Los mensajes automáticos de WhatsApp (GPS, vencimientos del driver y del camión, envío manual) excluyen inactivos; los de carga (POD, pickup/delivery del día) y el aviso de documento firmado siguen saliendo si aplican. Los pagos no se afectan: los ya generados quedan y el trigger de factoring "ready" genera el pago igual; solo "Pago manual" no lista drivers inactivos (Fran lo quiere así).
- **CRM "Cliente activo"** (2026-12-07): un contacto en esa columna se oculta si su driver (mismo teléfono, últimos 10 dígitos = `phone_key`) está Inactive y no hay otro driver activo con ese número; al reactivarlo vuelve a aparecer. Solo se oculta en el tablero (`inactiveKeys` en `src/pages/CRM.tsx`): la etapa del contacto no cambia.

### trucks
- `id` (UUID), `unit_number`, `current_odometer`, `odometer_updated_at`
- ⚠️ `trucks.driver_id` está NULL/no se usa. La relación driver↔truck es por `drivers.truck_id`

### driver_locations
- `driver_id` (UUID, UNIQUE constraint), `lat`, `lng`, `speed`, `heading`, `accuracy`, `tenant_id`, `updated_at`
- ⚠️ Las columnas son `lat`/`lng`, NO `latitude`/`longitude`

### payments
- Generados automáticamente por trigger `trg_generate_payment_on_factoring_ready` cuando `loads.factoring` cambia a 'ready'
- `recipient_type`: 'driver', 'investor', 'dispatcher'

### notifications
- Publicada en Supabase Realtime (`supabase_realtime`)
- LiveNotificationToasts escucha INSERTs y muestra popups
- Se reconecta automáticamente en CHANNEL_ERROR y al volver el foco a la pestaña
- **Popups agrupados** (2026-12-09, `LiveNotificationToasts.tsx`): se ve solo el último; arriba de él, botones "+N más" (despliega todos / "Agrupar") y "Cerrar todas" cuando hay más de uno. Las informativas (status, llegada, carga asignada, email enviado) se cierran solas a los 20 s (pausa con el mouse encima); las que piden acción (`STICKY_TYPES`: WhatsApp, documento firmado, POD, nuevo driver, mantenimiento, email fallido/respuesta) quedan hasta cerrarlas. Todas siguen en la campanita.

## Tipo mismatch conocido
- `loads.driver_id` es TEXT, `drivers.id` es UUID → en SQL usar `::text` para joins
- `drivers.truck_id` es TEXT, `trucks.id` es UUID → en JS usar `String()` para comparar
- `loads.truck_id` es TEXT, `trucks.id` es UUID → mismo patrón

## Lecciones importantes (errores recurrentes)

### Archivos desactualizados
- La carpeta local a veces tiene archivos viejos que no coinciden con git
- **SIEMPRE** sacar archivos de git antes de editar: `git show HEAD:ruta/archivo`
- **SIEMPRE** verificar con `git diff --stat` antes de commitear
- El `Copy-Item` de PowerShell falla silenciosamente si el archivo no existe en Downloads

### Capacitor / App móvil
- `window.open()`, `target="_blank"`, y `<a>.click()` NO funcionan en la app instalada (Capacitor)
- Usar `Browser.open()` de `@capacitor/browser` para abrir URLs
- Usar `Capacitor.isNativePlatform()` para detectar si es app nativa
- El WebView cachea JS agresivamente — para forzar actualización: Ajustes → Apps → Dispatch Up → Borrar caché
- Para PDFs desde base64 en Capacitor: usar overlay inline con iframe (no Filesystem ni Browser.open con data URLs)

### Auth
- El `onAuthStateChange: SIGNED_IN` se dispara al volver el foco a la pestaña
- El AuthContext tiene fix para NO reiniciar la app en ese caso (verifica `isSameUserAlreadyLoaded`)
- Tocar AuthContext es SENSIBLE — probar los 4 casos: login, refocus, user-switch, arranque

### Supabase
- Después de crear cualquier tabla nueva: `GRANT ALL ON TABLE [nombre] TO authenticated, service_role;`
- RLS está activado en la mayoría de tablas con políticas por tenant
- Los signed URLs de Storage expiran (1 hora por defecto) — no cachearlos entre sesiones
- Edge Functions toman nuevos secrets automáticamente sin redesplegar

### Gmail / SMTP
- **Un solo correo (2026-12-01):** TODO sale de 58logisticsllc@gmail.com (TMS y extensión de DAT). **TMS_SENDER_GMAIL** (`correo:apppassword`, hoy 58logistics.loads@gmail.com) es solo RESPALDO: si Gmail frena a la oficial por límite (5.4.5), el email sale por esa cuenta con Reply-To a la oficial y la oficial en COPIA visible (Cc) (`sendMail`/`backupSender` en `_shared/smtp.ts`; booking igual). DAT: siempre la oficial (ignora "Enviar desde"); si está al tope (20/h, 150/24 h) o Gmail la frena, rota a otra cuenta configurada.
- **2026-12-01: respaldo DESCONECTADO por pedido de Fran** (le llegaban copias a 58logistics.loads). Se borraron los secrets `TMS_SENDER_GMAIL` y `EXTRA_GMAIL_ACCOUNTS`: hoy TODO sale solo de la oficial, sin Cc ni Reply-To a otra cuenta, sin respaldo ni rotación (si Gmail la frena, los envíos fallan hasta que se libere). Para reconectar: volver a poner esos dos secrets (`correo:apppassword`). Lo de abajo describe cómo funciona cuando están puestos.
- **GMAIL_USE_BACKUP** (hoy DESACTIVADO; se usó el 2026-12-01 mientras Gmail tenía trancada a la oficial por 5.4.5, liberada ~24 h después): con `=1` TODO (TMS y DAT) sale de la de respaldo, los brokers le responden a ella y la oficial va en Cc. Activar: `npx supabase secrets set GMAIL_USE_BACKUP=1 --project-ref tejzatzzwivvaznxyqej`; volver a la oficial: `npx supabase secrets unset GMAIL_USE_BACKUP --project-ref tejzatzzwivvaznxyqej`.
- **Las dos cuentas juntas** (`pairHeaders` en `_shared/smtp.ts`): todo lo que sale de la oficial o de la de respaldo (TMS y DAT) lleva Reply-To a las DOS y la otra en Cc, así la respuesta del broker llega a ambas. Lo que el broker escribe nuevo a la oficial no se puede tocar: para eso, reenvío automático en Gmail.
- La Edge Function `send-meeting-request` usa `GMAIL_USER` + `GMAIL_APP_PASSWORD`
- Si se cambia la contraseña de Gmail, las App Passwords se revocan → hay que generar una nueva y actualizar: `supabase secrets set GMAIL_APP_PASSWORD="nueva" --project-ref tejzatzzwivvaznxyqej`

## Extensiones de Chrome (carpeta `tools/`)

DAT Driver Tabs se instala desde la Chrome Web Store (se actualiza sola). El Asistente RTS se instala "descomprimido" (Modo de desarrollador → Cargar descomprimida) y NO se actualiza solo.

### Publicación y versiones
- `npm run build` corre primero `scripts/build-extensions.mjs`: arma `public/downloads/dat-driver-tabs.zip`, `public/downloads/rts-factoring-assistant.zip` y `public/downloads/extensions.json` (versiones). Vercel lo hace en cada push → el zip del TMS siempre es la última versión.
- **Chrome Web Store** (desde 1.11.1, nombre "Dispatch Up – Dispatcher Tools"): cuenta de desarrollador `fmonsalve.usa@gmail.com`, ítem ID `nojmagccpdlfocnpffbligilglhfdpnk`, publicada el 2026-11-27 con 1.11.1 (quedó "Publicado - público"). 2026-11-30: **aprobada 1.14.0 como No listada** (solo con el enlace); 2026-11-30: aprobada 1.15.1 (botón ⧉ Copiar detalles: LOAD DETAIL From/To/DH-O/Loaded/Total Miles/Rate/$ por milla sobre el total; ⧉ en cada fila y "Copiar" naranja a la derecha de la ciudad de pickup en el detalle, `.route-info .route-origin .city`); 2026-11-30: aprobada 1.15.2; 2026-12-02: aprobada 1.16.1 (plantilla de email por computadora, de la 1.16.0, + "Weight: N lbs" en el texto copiado); 2026-12-02: aprobada 1.17.0 (perfil del driver por pestaña + DH-O real por GPS); 2026-12-08: aprobada 1.17.2 (filas ya no se apagan + chip RTS en ventana angosta); 1.19.0 ya instalada desde la tienda (visto el 2026-12-15); 1.19.2 subida por Fran el 2026-12-16 (falta confirmar aprobación); 1.21.0 (DH-O real por Mapbox) subida por Fran el 2026-12-18 (falta confirmar aprobación). Cada versión nueva pasa por revisión de Google (horas a 1–3 días); cambios en Edge Functions/secrets no la necesitan. Enlace: https://chromewebstore.google.com/detail/nojmagccpdlfocnpffbligilglhfdpnk Paquete: `store/dat-driver-tabs-store-<versión>.zip` (sin `key`), textos en `tools/STORE_LISTING_dat.md`. Versión nueva = subir `version` → build → "Paquete → Subir paquete nuevo" en el panel → enviar a revisión (Chrome la actualiza sola). Chrome no deja automatizar el panel con la extensión de Claude: la subida la hace Fran.
- **Instalación en las computadoras: desde la tienda** (desde 2026-11-30). La versión de Google Drive (`G:\My Drive\EXTENSIONES\dat-driver-tabs`, ID fijo `phgjgncddiblbdimdedfmlglkbbmgjmh` por la `key`) quedó solo para pruebas en UNA computadora: si conviven la de Drive y la de la tienda, se pisan (p. ej. la etiqueta del driver no graba). La versión de la tienda tiene otro ID → su `chrome.storage` es aparte (etiquetas, clave y plantilla se cargan de nuevo una vez por computadora). Con `update_url` (tienda) se saltan el aviso de descarga y la auto-recarga por carpeta (1.10.0, permiso `alarms`).
- **Al cambiar una extensión: subir `version` en su `manifest.json`** (si no, el aviso de actualización no salta). Después correr `node scripts/build-extensions.mjs` y commitear también `public/downloads/`.
- Descarga desde el TMS: Companies → "Extensión DAT" (`src/components/DatExtensionDialog.tsx`) y "Asistente RTS" (`src/components/RtsAssistantDialog.tsx`). Solo admins.
- La extensión de DAT avisa en DAT con una barra cuando `extensions.json` tiene versión más nueva (`update-banner.js`).

### DAT Driver Tabs — `tools/dat-tab-names` (para one.dat.com)
- `content.js`: nombre del driver en cada pestaña de búsqueda + llamadas tel: por Google Voice (`background.js` reusa la pestaña de Voice).
- **Rating de RTS por broker** (`rts-chip.js`): se busca SIEMPRE por MC. En la lista el chip va a la IZQUIERDA del nombre del broker. DAT no muestra el MC en la línea pero lo trae en la respuesta GraphQL de la búsqueda (`freight.api.dat.com/one-web-bff/graphql`, `results[].posterDotIds.brokerMcNumber`); `dat-capture.js` (mundo MAIN) lo captura y lo relaciona con la fila por `assetInfo.postingId` = atributo `posting-id` del DOM. Por nombre solo como respaldo.
  - Ventana angosta (~<1100 px): DAT cambia la fila y el broker va en `.cell-company-small .company-prefer-or-blocked > .company` (sin el enlace `load-company-cell`); desde 1.17.2 el chip sale también ahí.
  - Detalle de carga: chip "RTS" + círculo grande a la derecha de `.company-name`; MC en `.compliance-number`.
  - **Cargas nuevas en vivo (1.20.1):** las que DAT agrega solas a la lista NO vienen en la búsqueda sino por un canal en vivo (`text/event-stream`, evento `LOAD_MATCH_CREATED`, con el MC incluido). Antes no se leía → se buscaban por nombre y salía "RTS: ?" o "sin datos" (y sin 📍). `dat-capture.js` lo lee enganchado en `ReadableStreamDefaultReader.read` (en la respuesta de `fetch` NO sirve: DAT reemplaza el body; y no clonar el canal). Un "RTS: error" se reintenta solo a los 30 s. Unos pocos brokers no traen MC ni en la búsqueda: esos siguen por nombre.
  - Colores: A/B/C verde, D naranja, resto rojo; NO BUY = triángulo negro con "!" blanco. Días de pago solo en tooltip.
- **Sesión de RTS**: `rts-capture.js` (MAIN, en rtspro.com) toma el `Authorization: Bearer` que usa la propia página de RTS (dura ~24 h) y `rts-session.js` lo guarda en `chrome.storage.local`. `background.js` consulta `https://stc-debtor-service.rtspro.com/debtors/search?mcNumber=` (o `?name=`), con caché 24 h (`CACHE_VER`). Campos: `rating`, `averageDaysToPayPast60`, `DebNoBuy`, `IsSuperDebtor`, `mc_number`. Nunca leer/mostrar el token.
- **Mercado de la ciudad destino** (`market-chip.js`, `iq-capture.js`, `iq-session.js`): UNA mano a la IZQUIERDA de la ciudad destino (a la derecha caía bajo el título DH-D: la celda es más ancha que su título) según el MCI de SALIDA de su zona KMA (DAT Market Conditions, -100 … +100), bandas del mapa de DAT y el tono indica la intensidad: 👍 verde claro ≥+10, verde ≥+43, verde oscuro ≥+85 · ✋ azul -15…+10 · 👎 rojo claro ≤-15, rojo ≤-25, rojo oscuro ≤-36. (Se probó 1–3 manos y en la columna DH-D: se descartó porque cortaba/alejaba la ciudad.) **El verde se limita por VOLUMEN** (PocLt: cargas/camiones de salida por zona, `duMarket[eq].OUT.lt`): el MCI satura en +100 en muchas zonas y premia zonas con pocos camiones (Idaho: 724 cargas/23 camiones). Ranking de cargas entre zonas (estricto): top 15 % → hasta verde oscuro, 15–30 % verde, 30–45 % verde claro, el 55 % restante ✋. Frío no se toca. Si la fila no trae equipo, se usa el más común de la búsqueda. Los datos se guardan al abrir Market Conditions en iq.prod.dat.com (MAIN world: respuestas `analyticsfacade/graphql` PocMci + polígonos KMA de la capa `google.maps.Data`) en `chrome.storage.local` (`duMarket`, `duKmaShapes`). La ciudad se ubica por `assetInfo.destination.latitude/longitude` (dat-capture) con punto-en-polígono; si no, promedio del estado. Dato > 24 h = color tenue. No hace consultas propias ni usa tokens de DAT. **Auto-refresco (1.12.0):** con DAT abierto y Flatbed/Van con más de 4 h, `background.js` abre Market Conditions (`FLATBED~KMA~CURRENT~OUT~~~0/VAN~KMA~CURRENT~OUT~~~0`) en una pestaña de fondo, espera a que se guarden índice + volumen + figuras y la cierra (máx. un intento por hora; si DAT iQ pide login, se cierra a los 2 min). Estado en `duMarketAuto`. **Indicador** (1.13.0) a la izquierda de "Configurar email" (`.du-mkt-status`): verde "Mercado hace X ✓" (<5 h), ámbar (5–24 h), rojo "⚠" (>24 h, sin datos o DAT iQ pidió login); clic abre Market Conditions.
- **Perfil del driver + DH-O real** (1.17.0, `driver-fit.js`): en el editor de la etiqueta de la pestaña (`content.js`) se elige el driver (lista del TMS) y su perfil: peso máx. (sugiere `trucks.max_payload_lbs`), mín. $/milla con DH y estados a los que no va. Se guarda en `chrome.storage.sync` (`driverProfiles`, por nombre en minúsculas). En la lista de la pestaña activa: ✕ rojo si no le sirve (tooltip con el motivo; la fila ya NO se apaga desde 1.17.1), ✓ y barra verde si cumple. 📍 en la columna DH-O = millas aprox. por carretera (línea recta × 1.2) desde la última ubicación GPS del driver (`driver_locations`) hasta el pickup (`assetInfo.origin.latitude/longitude`); si la ubicación tiene < 12 h se usa para el $/milla. Datos: Edge Function `dat-driver-info` (verify_jwt false, `x-assistant-key`) → `chrome.storage.local.duDrivers`, se refresca cada 5 min con DAT abierto.
- **Ocultar pestaña del driver que ya tiene carga** (1.18.0, `content.js`; desde 1.18.2 botón "OCULTAR" en vez del ojo tachado) al lado de la etiqueta del driver → la pestaña de DAT se oculta (`labels[key].hidden`, CSS `.du-tab-hidden`; la búsqueda sigue en DAT). Botón "Ocultas (N)" a la izquierda del indicador de mercado → lista con "Mostrar" (la abre) y "Mostrar todas". Si se oculta la pestaña activa, salta a la primera visible. **1.19.1:** con dos páginas de DAT abiertas la pestaña ocultada aparecía y desaparecía sin parar (cada página guardaba la posición de las pestañas en `labels` y pisaba a la otra). Ya NO se guarda posición: cada página recuerda la búsqueda de cada pestaña (`lastKey`) y mueve la etiqueta solo si la vio cambiar. No volver a guardar en `labels` nada que dependa de la página.
- **Next Plan en DAT** (1.19.0, `next-plan.js`): botón "Next Plan (N)" a la izquierda de "Ocultas"/mercado (N = búsquedas abiertas en otra ciudad que la del plan) → lista de drivers con ciudad y fecha en que se liberan. "Nueva" abre una búsqueda y llena origen, fecha, equipo (Hotshot → Flatbed Hotshot, Box Truck → Straight Box Truck), largo y peso (perfil del driver; si no, camión; > 15,000 lbs se ignora por ser GVWR); "Actualizar" cambia solo origen y fecha. **Nunca le da a SEARCH** (lo hace el despachador: no automatizar eso, riesgo de bloqueo de la cuenta DAT). Al buscar, la etiqueta del driver queda en esa pestaña (`duTabs.setPending` en `content.js`). Datos: campo `plan` de `dat-driver-info`, con la misma regla que Tracking.tsx (si cambia una, cambiar la otra): con cargas = última entrega de su cola; vacío = ubicación manual o última entrega. Pausados no salen; "Listo" va al final. El campo Equipment de DAT está escondido hasta hacer clic en `.summary-element`, y hay que esperar ~600 ms a que filtre antes de elegir la opción. **Varios a la vez (1.20.0):** casillas en la lista + "Marcar los que cambiaron (N)" + "Actualizar marcados (N)"; se llenan en fila (`runQueue`): llena uno, espera a que el despachador le dé a SEARCH y pasa solo al siguiente; barra abajo con "2 de 5", "Siguiente" (saltar) y "Terminar".
- **Email al broker** (`broker-email.js`, `email-template.js`, `options.html/js`): botón "✉ Email" a la derecha del email del broker (Contact Information). En la lista, ✉ pequeño en cada fila con email (columna Contact, `connected-email-contact-link[recipient-email]`); "Enviado" se consulta en lote. En el detalle, ✉ al lado de cada email escrito en COMMENTS (`[data-test="comments-container"] .notes-contents`; se parte el nodo de texto y la caja pasa a `display:block`); ese botón envía a ESE email, no al contacto. La configuración se abre con el botón "Configurar email" (a la derecha de los filtros, `.search-filters`) o con el ícono de la extensión.
  - Modo "Enviar directo" (default): Edge Function `dat-broker-email` (verify_jwt false) envía por SMTP desde **58logisticsllc@gmail.com** (un solo correo desde 2026-12-01; 58logistics.loads@gmail.com y demás cuentas solo de respaldo cuando la oficial llega al tope o Gmail la frena; `appGmail()` = primera de `BROKER_GMAIL_ACCOUNTS`; "Enviar desde" ya no cuenta; lista = `BROKER_GMAIL_ACCOUNTS` + `EXTRA_GMAIL_ACCOUNTS`, formato `correo:apppassword,…`; agregar una cuenta = `supabase secrets set EXTRA_GMAIL_ACCOUNTS=…`, sin redesplegar). "Nombre del remitente" opcional (`emailCfg.sendFrom`, `emailCfg.fromName`), envío inmediato con animación en el botón, log en tabla `dat_broker_emails`, marca "✓ Enviado" por `posting_id` (botón verde sólido con texto blanco desde 1.19.2). **Topes por cuenta** (2026-11-30, tras bloqueo "Message blocked/suspicious" de Gmail con 70 envíos en ráfaga): 20/hora y 150/24 h, **subidos el 2026-12-08 a 40/hora y 250/24 h** a pedido de Fran + mínimo 20 s (más 0–8 s al azar) entre envíos de la misma cuenta (`HOUR_MAX`, `DAY_MAX`, `GAP_MS`; la función espera, no rechaza); si Gmail rechazó por límite/spam la cuenta descansa 6 h; si la elegida está al tope rota a otra cuenta configurada con cupo, si no hay responde 429 con el motivo (la extensión lo muestra en el aviso). Solución de fondo pendiente: más cuentas Gmail o dominio propio con Workspace (58 Logistics hoy solo tiene Gmail).
  - Modo "Abrir en Gmail": compose de Gmail con `authuser`.
  - Plantilla en `chrome.storage.local` (`emailCfg`, POR COMPUTADORA desde 1.16.0 para que cada una use su propio texto; si no hay, usa la de `sync` de antes), variables `{broker} {origen} {destino} {dho} {fecha} {millas} {equipo} {peso} {largo} {rate} {referencia} {driver}`.
  - Autenticación: header `x-assistant-key` = clave de `integration_keys` kind `rts_assistant` (la misma del Asistente RTS), guardada en `chrome.storage.sync` (`duKey`).

### RTS Factoring Assistant — `tools/rts-factoring-assistant` (para rtspro.com)
- Llena las facturas en el portal de RTS con las cargas de 58 Logistics entregadas en Factoring "pending" (RC + POD). API: Edge Function `rts-assistant` con la misma clave `x-assistant-key`. Al enviar marca Factoring "ready" (genera pagos).

## Pendientes conocidos

1. **Background GPS** — El plugin `@capgo/background-geolocation` está instalado y el código escrito, pero el foreground service no arranca (la notificación persistente no aparece). El tracking solo funciona con la app abierta. Pendiente: crear ícono de notificación compatible con Android Studio y diagnosticar con logs nativos (logcat).

2. **Fotos en paradas con la misma dirección** — Resuelto el 2026-12-23 (las paradas conservan su `id`).

3. **Fotos desaparecidas en algunas cargas** — Causa encontrada y corregida el 2026-12-23: al editar se recreaban las paradas y algunos `pod_documents` quedaban con el `stop_id` viejo. Se recuperaron 221 archivos en 59 cargas (los que no decían de qué parada eran salen en la primera). Los archivos subidos antes del 2026-04-20 no están en Storage (solo queda el registro en `pod_documents`, ~680): no se pueden mostrar.

4. **Optimización useLoads** — Pendientes técnicos: quitar `route_geometry` del select, optimizar realtime con cache local, `WeeklyRatesChart` cachear 9 semanas previas.

5. **VIN problemáticos** — Unit 222 con 19 caracteres, units 210/224 con VIN duplicado, 7 sin VIN.

## Carta de terminación del driver (2026-12-02)

Botón 📄 "Termination Letter" en Drivers (`src/components/TerminationLetterDialog.tsx`, PDF en `generateTerminationLetterPdf` de `src/lib/onboardingDocPdf.ts`). Genera UN solo PDF con dos cartas:
- Pág. 1: terminación del Leasing Agreement (la de siempre, en inglés, con datos del camión).
- Págs. 2–3: terminación del Service Agreement (`drawServiceTerminationLetter`), español + inglés, la emite siempre 58 Logistics (MC/DOT de `CARRIER_58_LOGISTICS`). Campos: quién termina (empresa / driver / mutuo acuerdo), firma del contrato (default `hire_date`), fecha del aviso, fecha efectiva, deducciones ($100 sin 1 semana de aviso y $300 antes de 3 meses: se marcan solas solo si termina el driver; + deducciones adicionales con monto y motivo, total al final si hay más de una), observaciones. Cláusula 1: el pago de la última carga sale cuando el factoring confirme que no hay chargebacks.
- Firma de la empresa: fija por defecto ("Usar firma guardada"), imagen privada en `driver-documents/_company/signature_francisco_monsalve.jpg` (se pasa a PNG transparente en el navegador). Representante por defecto: Francisco Monsalve.
- Se guarda en `drivers.termination_letter_url` y además crea sola una solicitud de firma en Documents (tabla `documents`, campos firma + fecha del driver en "Recibido por" de las págs. 2 y 3, mismo `groupId` = firma una vez; posiciones calculadas por el PDF con `signSpots`). Vence en 7 días.
- Casilla "Enviar el enlace de firma al grupo de WhatsApp" (default marcada, si el driver tiene `whatsapp_group_id`): lo manda por `whatsapp-groups` action `broadcast`. Ventana final con enlace, Copiar y Enviar/Reenviar al grupo.
- Dirección correcta de 58 Logistics: **1634 N Wind Pl Apt 206, Charlotte, NC 28210** (corregida también en el Service Agreement; antes decía 3416).

## WhatsApp por Kapso (API oficial) + agente de IA (2026-12-07)

El número de la operación **(980) 766-8815** está en **coexistencia**: sigue en la app WhatsApp Business del teléfono (grupos de drivers por **Whapi**, que es un dispositivo vinculado) y además conectado a la **API oficial de Meta por Kapso** para los chats 1 a 1.
- **Meta:** la cuenta vieja "58 Dispatch" quedó deshabilitada (oct-2026, por el asistente que contestaba por Whapi). El número está ahora en la cuenta **"58 Dispatch - Operaciones"**. **Nunca contestar automático por Whapi**: los envíos automáticos a personas van solo por Kapso.
- **Kapso:** proyecto "Dispatch Service" (cuenta 58logisticsllc@gmail.com), `phone_number_id` **1283277564880087**, customer `bd72ae2a-…` (`kapso whatsapp numbers list` SIN `--customer` solo muestra el sandbox). Conectado con setup link de coexistencia (QR, NUNCA código SMS: sacaría el número de la app y rompería los grupos). Al conectar, WhatsApp desvinculó Whapi → hubo que re-vincularlo (el canal quedó días en ERROR/LAUNCH sin QR; reconectado el 2026-12-08). Si se vuelve a caer: botón "Mostrar QR" en la página WhatsApp, o soporte de Whapi.
- **Secrets:** `KAPSO_API_KEY` (lo puso Fran; creada en Kapso → Ctrl K "API keys") y `KAPSO_WEBHOOK_SECRET` (firma HMAC del webhook).
- **Webhook Kapso** `23941166-…` (eventos `whatsapp.message.received` + `whatsapp.message.sent`) → Edge Function **`kapso-inbound`** (verify_jwt false, verifica `X-Webhook-Signature`):
  - Mensaje entrante 1:1 → contacto nuevo en **CRM** (source `whatsapp`, stage `new`) o nota "💬 WhatsApp: …" en el existente + aviso en la campanita (`type: whatsapp_message`, abre /crm; máx. 1 cada 2 h por contacto). Drivers, investors y dispatchers se ignoran.
  - Eco de lo que Fran escribe desde el teléfono (`origin: business_app`) → el agente se calla con esa persona (handoff).
- **Agente de IA** (`whatsapp-agent`, Claude; interruptor `tenants.wa_kapso_agent`, tarjeta "Agente de IA — número de la operación" en WhatsApp → Avisos, usa las preguntas frecuentes de `whatsapp_knowledge`): contesta SOLO a contactos nuevos (creados en el CRM con ese mensaje) o chats que él ya empezó (`whatsapp_leads.source = 'kapso'`). Un chat del agente sin mensajes en 30 días de alguien nuevo en el CRM empieza de cero. Nunca inicia conversaciones, tope 25 respuestas/persona/día. Se presenta como **Arturo, de 58 Logistics LLC** (2026-12-09; no dice por su cuenta que es IA, pero si le preguntan directo si es robot/IA/persona NUNCA lo niega: "Arturo, el asistente virtual"); solo 2 servicios: Dispatch (MC# propio) y Leasing (nuestro MC#). **Idioma:** atendemos en español e inglés; si la persona escribe en inglés todo el flujo va en inglés (botones, "(Eastern Time)", confirmación "MEETING SCHEDULED") y la reunión lleva "Idioma: INGLÉS" en comentarios.
  - Flujo: servicio → tipo de camión (Box Truck/Hotshot; otros = se despide) → ¿agendar reunión? → **día** → **hora** (horarios libres L–V 4:30/5:00/5:30/6:00 PM, Hora del Este) → nombre completo → ciudad y estado → `agendar_reunion` (vía `send-meeting-request`, igual que la web: CRM "Reunión agendada" + grupo REUNIÓN AGENDADA por Whapi). NO pregunta MC#.
  - Opciones como **botones** (≤3) o lista (≤10), en MAYÚSCULAS, máx. 20 caracteres (`buttonTitle`); el id del botón lleva la opción completa (`opt_N::texto`) porque el título llega cortado. El texto suelto del modelo NO se envía cuando hay botones (escribía resúmenes de lo que hacía).
  - Confirmación fija: "REUNIÓN AGENDADA: / Día / Hora (Hora del Este) / Nombre / Teléfono / Tipo de camión / Ciudad".
  - Pasa a persona solo si lo pide, reclama, quiere negociar o ya trabaja con nosotros (elegir "Leasing (nuestro MC#)" NO es ser cliente).
- Estado de Whapi en la página WhatsApp: "conectado" solo si `/health` = AUTH o se pueden leer grupos (≥1). Si está desconectado, botón **"Mostrar QR"** (action `qr` de `whatsapp-groups`).

## Mensaje masivo de WhatsApp: variables (2026-12-12)

Página WhatsApp → pestaña "Mensaje masivo" (`src/components/whatsapp/BroadcastPanel.tsx`): botones de variables debajo del texto (se insertan donde está el cursor); cada grupo recibe los datos de su dueño. Sale por Whapi a grupos (`whatsapp-groups`, action `broadcast`).
- Lista y datos en `src/lib/broadcastVars.ts` (`BROADCAST_VARIABLES`, `fetchBroadcastVars`). **Agregar una variable = ponerla en las dos partes de ese archivo**; no hay que redesplegar la función (recibe `vars` por grupo ya calculadas).
- Persona: `{saludo}` (según hora del Este) `{nombre}` `{driver}` (nombre completo) `{telefono}` `{email}` `{dispatcher}` · Camión: `{camion}` `{tipo_camion}` `{marca}` `{placa}` · Carga actual: `{carga}` `{origen}` `{destino}` `{fecha_entrega}` (si tiene varias activas, la de status más avanzado) · Vencimientos: `{vence_licencia}` `{vence_medical}` `{vence_seguro}` `{vence_registro}` `{vence_inspeccion}`.
- Investors y dispatchers solo tienen las de Persona (sin `{dispatcher}`); el resto es solo para drivers.
- Vista previa con datos reales de un grupo elegido. Si a un grupo le falta un dato usado en el mensaje, o la variable no existe, NO deja enviar (botón "Quitarlos de la selección"). Al enviar se vuelven a leer los datos.
- Son solo del mensaje masivo: las variables de los avisos automáticos están en `supabase/functions/_shared/templateDefaults.ts`.

## Link de tracking para el broker (2026-12-09)

- Botón **"Tracking link"** (`src/components/TrackingLinkButton.tsx`): en el detalle de la carga (al lado de Copy) y en Tracking (tarjeta "Load Details"). Solo con driver asignado y carga activa (dispatched → on_site_delivery). Copia `https://www.dispatch-up.com/track/<token>`; el token (`loads.tracking_token`, aleatorio, único) se crea la primera vez y después es siempre el mismo.
- Página pública **`/track/:token`** (`src/pages/PublicTracking.tsx`, en inglés, sin login, se refresca cada minuto): carga #, carrier + MC#, **driver y teléfono** (Fran lo pidió), status, millas y ETA a la próxima parada, y el **mismo mapa que el detalle de la carga** (P verde / D roja, ruta azul, badge GPS Active/Last Location; popup del camión con GPS Live/Last Known/ELD, driver, millas, ETA on time/late vs. la cita) **sin velocidad**. No muestra rate ni la "E" de millas vacías. Al entregar: "Delivered" y ya no muestra ubicación ni driver.
- Datos por Edge Function **`load-tracking`** (verify_jwt false, `?t=` o body `{t}`; service role). La ruta sale de la tabla **`load_routes`** (`geometry`), NO de `loads` (no existe `loads.route_geometry`: eso rompía el link).

## Historial de recorrido en Tracking (2026-12-15)

Botón **"Historial"** arriba a la izquierda del mapa de Tracking (`src/components/tracking/TrackHistory.tsx`): opcional; se elige driver y lapso (Hoy, Ayer, 7 días, 30 días o "Elegir" con fecha y hora del Este) y se dibuja en morado por dónde pasó; mientras se ve, el mapa muestra solo a ese driver. Mouse encima = hora y mph; punto ámbar = detenido 15+ min; punteado = sin señal de GPS.
- Tabla `driver_location_history`, la llena el trigger `driver_location_log_history` sobre `driver_locations` (app y ELD): mín. 25 s y 150 m desde el punto anterior; parado no guarda. Solo la lee el staff. Se borra a los 30 días (cron `driver-history-cleanup`). No hay datos antes del 2026-12-15.
- También en el mapa del **detalle de la carga** (mismo botón): driver fijo y lapso "Esta carga" por defecto (`loadHistoryRange`: día del pickup → entrega, o ahora si sigue activa).
- Se lee con el RPC `driver_location_trail(p_driver, p_from, p_to)`, que reduce puntos en rangos largos. El link del broker NO muestra el historial.

## Mapbox: tráfico en vivo, "¿Quién llega antes?" y DH-O real (2026-12-18)

- **ETA con tráfico:** `mapboxDrivingEta` (`src/lib/mapConfig.ts`) usa el perfil `driving-traffic` (si falla, `driving`), +12 % por ser camión. Lo usan Tracking, detalle de la carga, Dashboard y el link del broker.
- **"¿Quién llega antes?"** (`src/components/NearestDriversButton.tsx`, al lado de "Driver" en el formulario de carga): ordena a los drivers que se pueden asignar por tiempo de manejo con tráfico desde su última ubicación hasta el primer pickup (`mapboxMatrixToPoint`, Matrix API: con tráfico máx. 10 puntos por consulta → lotes de 9). Libres primero; los que tienen carga activa salen con su carga y su entrega; las ubicaciones de más de 24 h van al final. Clic = asigna (también camión, dispatcher y tipo de servicio).
- **DH-O real en DAT (ext. 1.21.0):** el 📍 ya no es línea recta × 1.2: `background.js` ("road-dh") pide millas y tiempo por carretera a la Matrix API (perfil `driving`, lotes de 24, token público del TMS, sin permiso nuevo). La ubicación se redondea a ~5 mi para reusar la consulta; caché 6 h en `chrome.storage.session`. Mientras llega, o a menos de 5 mi, sale "≈" con el cálculo viejo.

## Permisos, listas completas y fechas (2026-12-23)

- **Permisos:** drivers e investors no pueden escribir en pagos, drivers, camiones, etc. (políticas RESTRICTIVE `staff_only_*` con `is_tenant_staff`). En `loads` el driver solo actualiza SUS cargas y solo `status` (+ `factoring` a pending): trigger `aaa_guard_driver_load_update`. Si la app del driver necesita escribir otro campo de `loads`, agregarlo ahí. Tabla nueva que solo escribe el equipo = ponerle las mismas políticas.
- **Clave inicial de los accesos:** en la tabla `tenant_private_settings` (se lee con el RPC `get_driver_initial_password`, solo el equipo; `getInitialPassword()` en `src/lib/passwordUtils.ts`). Nunca escribirla en el código. Todos los drivers siguen compartiendo la misma: pendiente darle una propia a cada uno.
- **Listas completas:** `fetchAllRows` (`src/lib/fetchAllRows.ts`) trae todo por páginas; lo usan cargas, pagos, ajustes y gastos. No volver a poner `.limit()` en esas listas.
- **"Hoy" = `todayET()`**, nunca `new Date().toISOString()` (de noche da el día siguiente). Excepción: `daily_search_status` en Tracking y `dat-driver-info` usan los dos la fecha UTC; si se cambia uno, cambiar el otro.
- **Semanas:** usar `getISOWeek`, `getISOWeekYear` e `isoWeeksInYear` de `dateUtils` (2026 tiene 53 semanas).

- **Lecturas (2026-12-23):** driver e investor solo leen lo suyo. Lo del equipo (CRM, facturas, brokers, costos, plantillas, etc.) lleva la política RESTRICTIVE `staff_only_select`; `push_tokens`, `driver_investors` y `load_routes` llevan `staff_or_own_select`. Archivos de `driver-documents`: solo los de sus cargas y los que subió (`can_read_own_file`). Tabla nueva solo del equipo = ponerle también `staff_only_select`; si la app del driver necesita leer una de esas tablas, abrir solo sus filas.

## Nombres de brokers (2026-12-23)

- `loads.broker_client` = nombre UNIFICADO (filtros, reportes). `loads.broker_name_rc` = como venía en el RC, si se unió (se usa en la factura y en el Asistente RTS). `loads.broker_mc` = MC# del broker leído del RC por `extract-pdf`.
- Al guardar una carga, el trigger `loads_unify_broker` decide el nombre (`resolve_broker_name`): 1) nombre ya conocido en `broker_aliases`; 2) mismo MC# en otra carga; 3) mismo nombre con o sin LLC/Inc (nunca LLC con Inc). Si no coincide nada, queda como broker nuevo. No unificar en el código de las pantallas.
- El formulario muestra "Se guarda como X · No, es otro broker". Loads → botón "Brokers" une o separa nombres (`merge_brokers`, `split_broker`; unir solo admin y accounting).
- `broker_aliases.broker_name` null = dudoso, no unir solo (Core Logistics y Express Logistics aparecen con dos MC# distintos; Brothers Logistics INC y LLC).
- La regla de comparar nombres está en dos lados: `broker_key` (SQL) y `src/lib/brokerKey.ts`. Si se cambia una, cambiar la otra.

## Menos clics (2026-12-23)

- Loads recuerda pestaña, filtros y orden por usuario en cada navegador (`src/lib/loadFilters.ts`); abrir una carga por enlace no los pisa.
- Invoices es una pestaña de Payments (`/payments?tab=invoices`; `/invoices` redirige). Route History está en Tracking → Historial → "Cargas" (`src/components/tracking/LoadRoutesHistory.tsx`).
- Performance (P&L): el período anterior se calcula con la misma función que el actual (`truckResults`), con costos fijos y factoring.

## Payments: descuentos y "Pagar todo" (2026-12-23)

- **Bank fee $1:** deducción recurrente `per_load` (Payments → Recurring Deductions), una por cada PAGO (3 pagos = $3). La pone el trigger `apply_recurring_deductions_to_payment` al crearse el pago. Activar/desactivar por persona ahí mismo.
- **Seguro semanal:** frecuencia `ask_weekly` ("Semanal: preguntar al pagar"). NUNCA se descuenta solo (decisión de Fran, para no cobrar semanas injustas): al pagar sale un interruptor apagado que dice si trabajó la semana ANTERIOR (la que se cobra) y si ya se le cobró. Si no trabajó, no se puede cobrar.
- **"Pendiente por persona"** (pestaña Pending) → `PayPersonDialog.tsx`: detalle con descuentos, un solo recibo al grupo de WhatsApp. Un dispatcher pregunta antes de enviar.
- **Driver a Inactive** = se apagan solas sus deducciones recurrentes, y las de su investor si ya no le queda ningún driver activo (trigger `trg_deductions_off_on_driver_inactive`). No se borran; al reactivar al driver hay que encenderlas a mano.
- En Recurring Deductions el investor va con el id de `investors` (antes se guardaba el del driver y nunca se aplicaba).

- **Reporte anual (1099):** clic en el ajuste de una persona abre el desglose por concepto; "Exportar CSV" trae una columna por concepto y "Exportar ajustes" un renglón por ajuste. Los conceptos salen de `src/lib/adjustmentBreakdown.ts` (los "Other" se reconocen por su descripción).

## Velocidad: páginas separadas y GPS (2026-12-23)

- **Cada página se descarga al abrirla:** en `src/App.tsx` van con `lazyPage` (`src/lib/lazyPage.ts`), nunca con `import` directo. Página nueva = `lazyPage` + ruta + su línea en `STAFF_PAGES`. Si el archivo ya no existe porque se publicó otra versión, recarga la app una sola vez.
- **La app del driver va en un solo bloque** (`src/pages/driver-app/DriverApp.tsx`, con sus rutas) para que cambiar de pantalla no dependa de la señal. No partirla por pantallas.
- Los PDF (`jspdf`, `pdf-lib`, `pdfjs`) y las gráficas pesan mucho: no importarlos desde `AppLayout`, `App` ni nada que cargue en todas las páginas, ni ponerlos en `manualChunks`.
- **Ubicaciones en vivo:** usar `useDriverLocations` / `useActiveDriverIds` (`src/hooks/useDriverLocations.ts`): cada señal actualiza solo a ese driver. No volver a pedir la tabla completa con cada señal.

## Avisos de GPS y libro electrónico (2026-12-16)

Solo los ve el equipo (popup + campanita); al driver NO se le manda nada automático (decisión de Fran). Al hacer clic se abre `DriverSignalDialog.tsx`: mensaje editable y botón "Avisar al driver" (su grupo de WhatsApp), Llamar o Tracking.
- Los crea `supabase/functions/eld-location/alerts.ts` (cada 2 min), máximo uno de cada tipo por driver al día (`driver_signal_alerts`). El driver va en `notifications.subject_driver_id`, nunca en `driver_id` (con ese la app del driver lo leería).
- `gps_alert`: carga activa y la app sin enviar 1 h con el camión rodando según el libro; o 2 h sin ninguna señal si tiene parada hoy (4 h si no). De 6 AM a 9 PM; no avisa si está en el sitio o si el libro lo ubica en el mismo lugar.
- `eld_alert`: la app lo muestra a más de 5 millas de la última lectura del libro y el libro lleva 45+ min sin reportar.
- `detention_alert` (2026-12-23, `eld-location/detentionAlerts.ts`): driver con 1:30 h en una parada (llegada marcada, sin salida), una sola vez por parada; clic abre la carga. **Los reclamos de detention los hace el equipo a mano** (negocian con el broker): no automatizarlos. Las reglas están copiadas en `_shared/detention.ts` desde `src/lib/detention.ts` y `stopEta.ts`.
- Probar sin crear avisos: body `{"dry_alerts":true}`.
- **Por qué se corta el GPS:** en iPhone, cerrar la app deslizándola detiene la ubicación; en Android sigue aunque la deslicen, salvo que el teléfono la apague por batería o la fuercen a cerrar.

## App móvil (driver e investor) — estilo Material 3 / Google

Hecho el 2026-11-20 (solo diseño, sin tocar lógica de GPS, fotos, escáner ni firmas):
- Colores y botones compartidos: `src/components/driver-app/driverUi.ts` (`CARD`, `BTN_FILLED`, `BTN_TONAL`, `statusMeta`, `cityState`). Usarlos en pantallas nuevas.
- Abrir URLs externas (Maps, PDFs) con `openUrl()` de `src/lib/openUrl.ts` (usa `Browser.open` en la app instalada).
- Barra inferior: Home, Loads, Payments, Profile. El GPS se abre con el chip "GPS" de la barra superior; el avatar abre "Sign out".
- La app está en inglés, salvo la pantalla de GPS (en español). `ExpiryRing` acepta `lang="en"`.

## Comandos frecuentes

```powershell
# Sacar archivo de git (versión real)
git show HEAD:src/ruta/archivo.tsx | Out-File "$env:USERPROFILE\Downloads\archivo.txt" -Encoding utf8

# Verificar antes de commitear
git diff --stat
Select-String -Path "src/ruta/archivo.tsx" -Pattern "texto_a_buscar"

# Commit estándar
git add -A  # o archivos específicos
git commit -m "mensaje"
git push origin main

# Deploy Edge Function
supabase functions deploy nombre-funcion --project-ref tejzatzzwivvaznxyqej

# Actualizar secret de Supabase
supabase secrets set CLAVE="valor" --project-ref tejzatzzwivvaznxyqej

# Bump versiones móvil (PowerShell)
# iOS:
(Get-Content "ios\App\App.xcodeproj\project.pbxproj") -replace 'CURRENT_PROJECT_VERSION = X;', 'CURRENT_PROJECT_VERSION = Y;' -replace 'MARKETING_VERSION = A;', 'MARKETING_VERSION = B;' | Set-Content "ios\App\App.xcodeproj\project.pbxproj"
# Android:
(Get-Content "android\app\build.gradle") -replace 'versionCode X', 'versionCode Y' -replace 'versionName "A"', 'versionName "B"' | Set-Content "android\app\build.gradle"
```
