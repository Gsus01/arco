# AGENTS.md — Guía técnica para agentes y desarrolladores

Arco es un grabador multipista nativo para instrumentos acústicos construido con **Tauri v2** (backend de audio en **Rust** + interfaz en **React 19 / TypeScript / Vite**).

## 1. Arquitectura

### Diagrama de capas y flujo de datos

```mermaid
flowchart TD
    UI["UI React (App, TopBar, TrackList, FxInspector, StatusBar, Modals)"]
    Hooks["Hooks de dominio (useWorkspace, useTelemetry, useTimelineViewport, useUiPreferences, useKeyboardShortcuts)"]
    Platform["Frontera de plataforma (api.ts, platform/tauriBackend, dialogs, capabilities, storage | mockBackend.ts)"]
    Commands["Comandos Tauri (commands/project, tracks, transport, fx, audio, export)"]
    State["Estado y cachés (state/AppState, persistence coalescida, sync + denoise cache)"]
    Project["Proyecto y exportación (project/model, storage WAV/JSON, export)"]
    Engine["Motor RT (audio/engine/mod, transport, capture, renderer, device_thread, telemetry)"]
    DSP["Cadena DSP unificada (audio/fx/chain::MixChain + eq, compressor, reverb)"]
    HW["Hardware audio (WASAPI RAW / cpal) y disco (takes/*.wav, project.json)"]

    UI --> Hooks
    Hooks --> Platform
    Platform -->|IPC invoke / events| Commands
    Commands --> State
    State --> Project
    State --> Engine
    Project --> DSP
    Engine --> DSP
    Engine -->|arco:telemetry 30 fps| Platform
    Project --> HW
    Engine --> HW
```

### Frontend (`src/`)
- `src/App.tsx`: ensamblador ligero del workspace (conecta hooks, paneles, modales y estado de popovers).
- `src/hooks/`: lógica desacoplada por responsabilidad:
  - `useWorkspace.ts`: estado del proyecto, parches optimistas con control de secuencia contra carreras, acciones CRUD/transporte/FX y coordinación de grabación con cámara opcional.
  - `useCamera.ts`: captura opcional de cámara de **solo vídeo (`audio: false`)** con selector de dispositivo/frontal/trasera, modo espejo, streaming de fragmentos a `takes/` vía `begin/append/finish/discard_video_capture` y cálculo del offset frente a `t = 0`.
  - `useTelemetry.ts`: suscripción a `arco:telemetry` (~30 fps) y `arco:fx-processing`, aislando valores transitorios en refs (`telemetryRef`) para evitar recrear listeners y callbacks.
  - `useTimelineViewport.ts`: zoom horizontal anclado al cursor (`Ctrl+Rueda`), scroll lateral (`Shift+Rueda`), `ResizeObserver` y redimensionado de cabeceras.
  - `useUiPreferences.ts`: preferencias persistidas (escala UI, ancho de cabeceras, altura de pistas, modo y geometría de FX).
  - `useKeyboardShortcuts.ts`: listener global único (patrón ref) para atajos de teclado del DAW.
  - `useMediaQuery.ts`: breakpoints en JS alineados con `responsive.css` (≤640 px → cabeceras de pista compactas; ≤899 px → FX en `sheet`).
- `src/platform/` + `src/api.ts` + `src/mockBackend.ts`: frontera única de plataforma:
  - `src/api.ts`: contrato `ArcoApi` y selección automática entre `tauriBackend` y `mockBackend`.
  - `src/platform/`: `tauriBackend.ts` (comandos/eventos IPC), `dialogs.ts` (diálogos de carpetas/WAV, solo escritorio), `capabilities.ts` (capacidades por plataforma detectadas por UA Android: librería de proyectos vs selectores de carpeta, compartir WAV, permiso de micrófono, atajos, escala UI, WASAPI RAW y modo FX por defecto) y `storage.ts` (persistencia segura en `localStorage`).
  - `src/mockBackend.ts`: backend interactivo en memoria para preview web y tests E2E/unitarios.
- `src/types.ts` y `src/utils/format.ts`: tipos compartidos que espejan `#[serde(rename_all = "camelCase")]` de Rust y utilidades puras de formato.
- `src/components/`: `TopBar`, `MetronomePopover`, `AudioSettingsPopover`, `CameraPopover`, `CameraPreviewPip`, `TrackList`, `TrackRow`, `RecordingHud`, `StatusBar`, `WaveformCanvas`, `TimelineRuler`, `useTimelineCanvas`, `NumberStepper`, `PanKnob`, `ExportModal` (pestañas Audio WAV, Montaje MP4 con vista previa `VideoCollagePreview` y Pistas de vídeo individuales sincronizadas; en Android exporta a la caché de la app y ofrece Compartir / Guardar en Descargas), `ProjectManagerModal` (gestor de proyectos integrado: listar, crear, abrir, renombrar, borrar), `CalibrationModal`, `ShortcutsModal`.
- `src/components/fx/`:
  - `FxInspector.tsx` + `fxHelpers.ts`: orquestador y helpers puros de estado FX (global / propio / desactivado).
  - `FxPanelContainer.tsx`: contenedor de presentación (`docked`, `floating` y `sheet`: bottom sheet táctil con pestañas EQ / Compresor / Reverb / Ruido y transporte de escucha) con drag/resize y medidor estéreo de salida.
  - Paneles memoizados independientes: `ReverbPanel`, `DenoisePanel`, `EqPanel`, `CompressorPanel`, más `SoundPresets` (perfiles y comparación A/B), `FxModuleCard`, `FxSlider` y visualizadores (`ReverbDecaySvg`, `NoiseSpectrumCanvas`, `EqCurveSvg`).
- `src/styles/`: hojas modulares importadas en orden determinista desde `src/styles/index.css` (`tokens.css`, `base.css`, `topbar.css`, `timeline.css`, `tracks.css`, `fx-inspector.css`, `modals.css`, `responsive.css`). `responsive.css` va el último: safe areas (`viewport-fit=cover`), objetivos táctiles ≥44 px con `pointer: coarse`, transporte inferior en zona de pulgar (≤899 px o pantallas táctiles bajas) y `touch-action` para los gestos.

### Backend Rust (`src-tauri/src/`)
- `lib.rs`: registro de comandos Tauri, `AppState` creado en `setup` con `projects_root` (`app_data_dir()/ArcoProjects` en móvil, `Documentos/ArcoProjects` en escritorio), ciclo de vida móvil (`WindowEvent::Suspended/Resumed` → liberar/reabrir streams), hilo de telemetría (~30 fps con supresión de duplicados) y sincronización inicial en segundo plano.
- `error.rs`: tipo de error de dominio `AppError` (`thiserror`, serializable para Tauri) y helpers seguros de bloqueo de `Mutex` sin `.unwrap()`.
- `state/`:
  - `mod.rs`: `AppState`, `AppStateInner`, `WorkspaceState`, `AppState::with_projects_root` (costura para almacenamiento móvil) y saneado `project_for_ui`.
  - `persistence.rs`: escritura coalescida y ordenada por secuencia de `project.json`. Los cambios pendientes se guardan antes de cambiar de proyecto. Si falla el autoguardado, `arco:save-error` permite reintentar desde la interfaz con `retry_project_save`.
  - `sync.rs`: caché de buffers raw y denoised con deduplicación en vuelo (`Condvar`), límite de memoria y sincronización con el motor RT.
- `commands/`: handlers `#[tauri::command]` agrupados por dominio (`project.rs` incl. librería de proyectos, `tracks.rs`, `transport.rs`, `fx.rs`, `audio.rs`, `export.rs` incl. `export_video_collage` / `export_video_individual`, `video.rs` para streaming binario de clips a `takes/`, `mobile.rs` = puente Android: permisos de micrófono y cámara, compartir/Descargas WAV+MP4 y render hardware vía `ArcoPlugin`) y DTOs de parche en `mod.rs`.
- `video/`: módulo puro de vídeo multipista (`layout.rs` para geometría par de celdas 1..6+ pistas × `9:16` / `16:9` / `1:1` / `4:5` y cálculo de alineación `compute_video_alignment`; `ffmpeg.rs` para construcción de `filter_complex`, resolución del *sidecar* `ffmpeg` y progreso en vivo `-progress pipe:1`).
- `project/`:
  - `model.rs`: modelos de dominio (`Project`, `Track`, `Take`, `ExportSummary`), `pan_gains`, `effective_denoise`, mapeo a `MixTrack` y clamping compartido.
  - `storage.rs`: persistencia de `project.json`, WAV mono f32 / estéreo 24-bit y cálculo de picos.
  - `export.rs`: mixdown offline consumiendo la misma `MixChain` del motor RT (verificado con tests de paridad sonora).
  - `library.rs`: librería de proyectos (sub-carpetas de `projects_root`), nombres de carpeta portables y validación de rutas antes de renombrar/borrar.
- `metronome.rs`: síntesis *sample-accurate* del click y conversión muestra ↔ compás/pulso.
- `audio/`:
  - `engine/`: motor RT modular (`mod.rs`, `transport.rs`, `capture.rs`, `renderer.rs`, `device_thread.rs`, `telemetry.rs`). `device_thread.rs` reabre los streams cuando cpal reporta `DeviceNotAvailable`/`StreamInvalidated` (auriculares, USB-C, cambio de ruta AAudio) e `input_active` impide grabar sin entrada abierta.
  - `fx/`: `chain.rs` (`MixChain` + `MixTrack` + `MasterFxParams` compartidos entre tiempo real y exportación), `eq.rs`, `compressor.rs`, `mod.rs`.
  - `TrackExchange` prepara estados DSP en el hilo de control y recupera las pistas retiradas. El callback lee `MasterFxParams` con `try_lock` y conserva los parámetros previos si el hilo de control está publicando un cambio. `PeakGuard` limita picos de muestra en estéreo al reproducir y al exportar sin normalización.
  - `win_capture.rs` (WASAPI RAW en Windows), `denoise.rs` (STFT y filtro fijo de 150 Hz para compatibilidad con proyectos anteriores), `reverb.rs`, `calibration.rs` (chirps en cuadratura).

## 2. Comandos de desarrollo y verificación

```bash
npm run dev:web      # Levanta la UI en modo navegador/mock en http://localhost:1420
npm run tauri dev    # Arranca la app nativa completa (Vite + Rust/Tauri)
npm run build        # Typecheck (tsc) + bundle de producción (vite build)
npm run test         # Tests unitarios y de componentes (Vitest + Testing Library)
npm run test:e2e     # Tests E2E en Playwright (desktop + móvil, arranca dev:web si no corre)
npm run check        # Suite completa: tsc, vitest, cargo fmt --check, cargo clippy -D warnings, cargo test
npm run fetch:ffmpeg # Descarga el sidecar estático de FFmpeg para el target de escritorio actual en src-tauri/binaries/ (git-ignored)
npm run tauri:build:desktop # Empaqueta escritorio incluyendo el sidecar FFmpeg (tauri.sidecar.conf.json)
```

En entorno limpio antes del primer `npm run test:e2e`:
```bash
npx playwright install chromium
```

Antes de abrir o actualizar una PR, ejecuta siempre `npm run check`, `npm run build` y `npm run test:e2e`. Si tocas código `cfg(target_os = "android")` / `cfg(mobile)`, ejecuta además `cargo clippy --manifest-path src-tauri/Cargo.toml --target aarch64-linux-android --lib -- -D warnings` (lo hace el job `android` de CI).

## 3. Verificación visual y escenarios por URL

Cuando la app se abre fuera de Tauri (sin `window.__TAURI_INTERNALS__`), o con `?mock=1` / `VITE_MOCK_BACKEND=1` (como en `npm run dev:web`), entra automáticamente en modo mock.

Escenarios reproducibles disponibles sobre `http://localhost:1420`:
- `/?scenario=multitrack` *(por defecto)* — proyecto "Cuarteto en Re menor" con 4 pistas, múltiples tomas, formas de onda realistas, perfil de ruido de 48 bandas y los 3 estados visuales de FX (global violeta, propio cian, desactivado gris).
- `/?scenario=empty` — proyecto nuevo con 4 pistas vacías (`Sin tomas`).
- `/?scenario=recording` — grabación activa en directo con HUD flotante (`GRABANDO`, `Guardar`, `Descartar`) y forma de onda creciente.
- `/?scenario=fx-open` — inspector de FX globales abierto y anclado al lateral derecho (`docked`).
- `/?scenario=fx-floating` — inspector de FX globales abierto en ventana flotante (`floating`).

### Convenciones para automatización y Playwright
- Usa primero locators semánticos (`getByRole`, `getByLabel`, `getByText`) y recurre a los `data-testid` estables ya definidos en transporte (`transport-*`, `studio-lcd`, `lcd-*`), pistas (`track-row`, `track-*-btn`), inspector de FX (`fx-inspector`, `fx-card-*`, `fx-*-btn`), HUD (`rec-hud*`) y modales (`export-modal`, `calibration-modal`, `shortcuts-modal`).
- Verifica siempre **0 errores de consola** y **0 `pageerror`** (`e2e/fixtures.ts` falla automáticamente cualquier test que emita errores).
- Comprueba tanto viewport de escritorio (`1280×800`) como móvil: `e2e/mobile.spec.ts` corre en `Pixel 7`, `Pixel 7 landscape` y `Galaxy Tab S4` (UA Android → capacidades móviles reales: sin desbordamiento horizontal, transporte táctil ≥44 px, FX `sheet`, gestor de proyectos y compartir WAV). Evita assertions de pixel-diff frágiles entre Windows y Linux en CI.
- `preview_resize` solo cambia el tamaño del navegador, no el UA: para el modo Android completo usa Playwright o el APK real.

## 4. Invariantes críticas

1. **Callback de audio RT sin bloqueos ni allocations:** en `src-tauri/src/audio/engine/` (`renderer.rs`, `capture.rs`), `audio/fx/chain.rs` y `win_capture.rs`, los callbacks de entrada/salida de `cpal` / `wasapi` **nunca** deben asignar memoria en heap (`Vec`, `String`, `Box`), hacer I/O ni adquirir `Mutex::lock()` bloqueantes. Usa atómicos, `try_lock()` no bloqueante y el *ring buffer* SPSC (`ringbuf`).
2. **Paridad DSP RT ↔ Exportación sin denormals:** tanto la reproducción en vivo (`audio/engine/renderer.rs`) como el mixdown offline (`project/export.rs`) pasan por `audio/fx/chain.rs::MixChain`. Los procesadores (`reverb.rs`, `fx/eq.rs`, `fx/compressor.rs`) procesan *in-place* sobre estado preasignado y limpian subnormales (`< 1e-20`).
3. **Procesado pesado fuera del hilo UI y fuera de locks:** la decodificación WAV, el denoise espectral STFT (`denoise.rs`), el guardado coalescido de `project.json` (`state/persistence.rs`) y la exportación corren en hilos de fondo (`spawn_blocking` / `thread::scope`) manteniendo `sync_generation` y emitiendo `arco:fx-processing`.
4. **Paridad IPC ↔ Mock:** si añades o cambias un comando Tauri en `src-tauri/src/commands/`, actualiza en la misma PR `src/types.ts`, `src/api.ts`, `src/platform/tauriBackend.ts` y `src/mockBackend.ts` para no romper el preview web ni los tests E2E. Los comandos de `commands/mobile.rs` llaman a `ArcoPlugin.kt` por nombre (`requestPermissions`, `shareFile`, `saveToDownloads`): mantén ambos lados alineados.
5. **Nada de rutas arbitrarias en móvil:** el almacenamiento vive en `app_data_dir()` (scoped storage) y los comandos destructivos de la librería validan con `library_project_dir` que la ruta es un proyecto directo de `projects_root`.

## 5. Android

### Requisitos de entorno
- JDK 17 (`JAVA_HOME`), Android SDK (`ANDROID_HOME`; Gradle descarga la plataforma/build-tools que pida `compileSdk`) y NDK r27 (`NDK_HOME`).
- Targets Rust: `rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android` (`i686-linux-android` solo para emuladores x86).
- **Windows:** activa el *Modo de desarrollador* (o usa una consola de administrador): `tauri android build` enlaza `libarco_lib.so` en `jniLibs/` con un symlink.
- `minSdkVersion` 26 (`src-tauri/tauri.android.conf.json`): AAudio no existe antes de Android 8.0 y `cpal` enlaza `libaaudio`.

### Comandos
```bash
npx tauri android dev                                   # app en dispositivo/emulador con HMR
npx tauri android build --debug --target aarch64 --apk  # APK de desarrollo (app-universal-debug.apk)
npx tauri android build --apk --aab --target aarch64    # APK/AAB release (firmados si existe keystore.properties)
adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
adb logcat | grep -iE "arco|AAudio|AndroidRuntime"
```

### Proyecto Android versionado (`src-tauri/gen/android`)
- Se versiona el proyecto Gradle generado por `tauri android init`: el `.gitignore` raíz ignora `src-tauri/gen/*` salvo `android/`, y el suyo propio excluye `build/`, `jniLibs`, `tauri.properties`, `keystore.properties`… No lo regeneres sin revisar el diff.
- `AndroidManifest.xml`: `RECORD_AUDIO`, `CAMERA`, `MODIFY_AUDIO_SETTINGS`, `uses-feature` de micrófono/cámara/baja latencia y el `FileProvider` (`res/xml/file_paths.xml`, cubre `cacheDir`) que usa Compartir.
- `MainActivity.kt`: edge-to-edge con iconos de sistema claros (la UI es oscura); las safe areas llegan al CSS vía `env(safe-area-inset-*)`.
- `ArcoPlugin.kt` + `VideoExportEngine.kt` (plugin Tauri registrado desde `commands/mobile.rs`): alias de permisos `microphone` → `RECORD_AUDIO` y `camera` → `CAMERA` (comando heredado `requestPermissions`), `shareFile` (`ACTION_SEND` + `FileProvider` para `audio/wav` y `video/mp4`), `saveToDownloads` (`MediaStore` → `Descargas/Arco[/<Proyecto>]`, Android 10+) y `renderVideo` (composición/sincronización hardware nativa con `MediaExtractor` + `MediaCodec` + `EGL14/GLES20` + `MediaMuxer` sin incluir FFmpeg en el APK).
- `app/build.gradle.kts`: firma release opcional leyendo `keystore.properties` (`keyAlias`, `password`, `storeFile`); el job `android` de `release.yml` lo genera desde los secretos `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEY_ALIAS` y `ANDROID_KEY_PASSWORD` (sin ellos, APK/AAB sin firmar como artefactos). Con un tag `v*`, `release.yml` publica una pre-release en borrador con nombres `Arco_<versión>_<Plataforma>[-setup].<ext>` (`Windows-x64`, `Windows-ARM64`, `macOS-AppleSilicon`, `Linux-x64`, `Android-universal.apk`, `Android-PlayStore.aab`).

### Audio y ciclo de vida
- `cpal 0.18` usa AAudio (`ndk 0.9`) con la feature `realtime` solo en Android → `PERFORMANCE_MODE_LOW_LATENCY` y callback de alta prioridad (verificado en Xiaomi Pad 6: salida por la ruta FAST). `cpal` no expone el *input preset*; AAudio usa `VOICE_RECOGNITION`, que el CDD de Android exige sin AGC ni cancelación de eco.
- El permiso se pide al arrancar y antes de grabar o capturar ruido (`api.requestMicrophonePermission`); al concederse se reabren los streams. Si se deniega: aviso en la barra de estado y `start_recording` devuelve error en vez de grabar silencio.
- `onPause` libera micrófono y salida (salvo durante una toma) y `onResume` los reabre.

## 6. Trabajo futuro (Fase 2)

- Backend de audio sintético/null en Rust (`ARCO_AUDIO_BACKEND=mock`) para tests de integración del `AudioEngine` sin hardware físico de entrada/salida.
- Smoke test nativo contra el binario empaquetado de Tauri con `tauri-driver`.
- Android: *foreground service* de tipo `microphone` para no cortar tomas con la pantalla apagada, botón Atrás que cierre sheets/modales antes de salir de la app, `InputPreset::Unprocessed` cuando `cpal` lo exponga y test E2E de pinch-to-zoom (multitouch vía CDP).
