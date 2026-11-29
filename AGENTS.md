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
  - `useWorkspace.ts`: estado del proyecto, parches optimistas con control de secuencia contra carreras, acciones CRUD/transporte/FX.
  - `useTelemetry.ts`: suscripción a `arco:telemetry` (~30 fps) y `arco:fx-processing`, aislando valores transitorios en refs (`telemetryRef`) para evitar recrear listeners y callbacks.
  - `useTimelineViewport.ts`: zoom horizontal anclado al cursor (`Ctrl+Rueda`), scroll lateral (`Shift+Rueda`), `ResizeObserver` y redimensionado de cabeceras.
  - `useUiPreferences.ts`: preferencias persistidas (escala UI, ancho de cabeceras, altura de pistas, modo y geometría de FX).
  - `useKeyboardShortcuts.ts`: listener global único (patrón ref) para atajos de teclado del DAW.
- `src/platform/` + `src/api.ts` + `src/mockBackend.ts`: frontera única de plataforma:
  - `src/api.ts`: contrato `ArcoApi` y selección automática entre `tauriBackend` y `mockBackend`.
  - `src/platform/`: `tauriBackend.ts` (comandos/eventos IPC), `dialogs.ts` (diálogos de carpetas/WAV aislados para futuras plataformas móviles), `capabilities.ts` (capacidades y modo FX por defecto) y `storage.ts` (persistencia segura en `localStorage`).
  - `src/mockBackend.ts`: backend interactivo en memoria para preview web y tests E2E/unitarios.
- `src/types.ts` y `src/utils/format.ts`: tipos compartidos que espejan `#[serde(rename_all = "camelCase")]` de Rust y utilidades puras de formato.
- `src/components/`: `TopBar`, `MetronomePopover`, `AudioSettingsPopover`, `TrackList`, `TrackRow`, `RecordingHud`, `StatusBar`, `WaveformCanvas`, `TimelineRuler`, `useLayeredCanvas`, `NumberStepper`, `PanKnob`, `ExportModal`, `CalibrationModal`, `ShortcutsModal`.
- `src/components/fx/`:
  - `FxInspector.tsx` + `fxHelpers.ts`: orquestador y helpers puros de estado FX (global / propio / desactivado).
  - `FxPanelContainer.tsx`: contenedor de presentación (`docked`, `floating` y costura `sheet` lista para móvil) con drag/resize y medidor estéreo de salida.
  - Paneles memoizados independientes: `ReverbPanel`, `DenoisePanel`, `EqPanel`, `CompressorPanel`, más `FxModuleCard` y visualizadores (`ReverbDecaySvg`, `NoiseSpectrumCanvas`, `EqCurveSvg`).
- `src/styles/`: hojas modulares importadas en orden determinista desde `src/styles/index.css` (`tokens.css`, `base.css`, `topbar.css`, `timeline.css`, `tracks.css`, `fx-inspector.css`, `modals.css`).

### Backend Rust (`src-tauri/src/`)
- `lib.rs`: registro de comandos Tauri, arranque del hilo de telemetría (~30 fps con supresión de duplicados) y sincronización inicial en segundo plano.
- `error.rs`: tipo de error de dominio `AppError` (`thiserror`, serializable para Tauri) y helpers seguros de bloqueo de `Mutex` sin `.unwrap()`.
- `state/`:
  - `mod.rs`: `AppState`, `AppStateInner`, `WorkspaceState`, `AppState::with_projects_root` (costura para almacenamiento móvil) y saneado `project_for_ui`.
  - `persistence.rs`: escritura coalescida y ordenada por secuencia de `project.json`.
  - `sync.rs`: caché de buffers raw y denoised con deduplicación en vuelo (`Condvar`), límite de memoria y sincronización con el motor RT.
- `commands/`: handlers `#[tauri::command]` agrupados por dominio (`project.rs`, `tracks.rs`, `transport.rs`, `fx.rs`, `audio.rs`, `export.rs`) y DTOs de parche en `mod.rs`.
- `project/`:
  - `model.rs`: modelos de dominio (`Project`, `Track`, `Take`, `ExportSummary`), `pan_gains`, `effective_denoise`, mapeo a `MixTrack` y clamping compartido.
  - `storage.rs`: persistencia de `project.json`, WAV mono f32 / estéreo 24-bit y cálculo de picos.
  - `export.rs`: mixdown offline consumiendo la misma `MixChain` del motor RT (verificado con tests de paridad sonora).
- `metronome.rs`: síntesis *sample-accurate* del click y conversión muestra ↔ compás/pulso.
- `audio/`:
  - `engine/`: motor RT modular (`mod.rs`, `transport.rs`, `capture.rs`, `renderer.rs`, `device_thread.rs`, `telemetry.rs`).
  - `fx/`: `chain.rs` (`MixChain` + `MixTrack` + `MasterFxParams` compartidos entre tiempo real y exportación), `eq.rs`, `compressor.rs`, `mod.rs`.
  - `win_capture.rs` (WASAPI RAW en Windows), `denoise.rs` (STFT + filtro pasa-altos 150 Hz), `reverb.rs`, `calibration.rs` (chirps en cuadratura).

## 2. Comandos de desarrollo y verificación

```bash
npm run dev:web      # Levanta la UI en modo navegador/mock en http://localhost:1420
npm run tauri dev    # Arranca la app nativa completa (Vite + Rust/Tauri)
npm run build        # Typecheck (tsc) + bundle de producción (vite build)
npm run test         # Tests unitarios y de componentes (Vitest + Testing Library)
npm run test:e2e     # Tests E2E en Playwright (desktop + móvil, arranca dev:web si no corre)
npm run check        # Suite completa: tsc, vitest, cargo fmt --check, cargo clippy -D warnings, cargo test
```

En entorno limpio antes del primer `npm run test:e2e`:
```bash
npx playwright install chromium
```

Antes de abrir o actualizar una PR, ejecuta siempre `npm run check`, `npm run build` y `npm run test:e2e`.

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
- Comprueba tanto viewport de escritorio (`1280×800`) como móvil (`Pixel 7`). Evita assertions de pixel-diff frágiles entre Windows y Linux en CI.

## 4. Invariantes críticas

1. **Callback de audio RT sin bloqueos ni allocations:** en `src-tauri/src/audio/engine/` (`renderer.rs`, `capture.rs`), `audio/fx/chain.rs` y `win_capture.rs`, los callbacks de entrada/salida de `cpal` / `wasapi` **nunca** deben asignar memoria en heap (`Vec`, `String`, `Box`), hacer I/O ni adquirir `Mutex::lock()` bloqueantes. Usa atómicos, `try_lock()` no bloqueante y el *ring buffer* SPSC (`ringbuf`).
2. **Paridad DSP RT ↔ Exportación sin denormals:** tanto la reproducción en vivo (`audio/engine/renderer.rs`) como el mixdown offline (`project/export.rs`) pasan por `audio/fx/chain.rs::MixChain`. Los procesadores (`reverb.rs`, `fx/eq.rs`, `fx/compressor.rs`) procesan *in-place* sobre estado preasignado y limpian subnormales (`< 1e-20`).
3. **Procesado pesado fuera del hilo UI y fuera de locks:** la decodificación WAV, el denoise espectral STFT (`denoise.rs`), el guardado coalescido de `project.json` (`state/persistence.rs`) y la exportación corren en hilos de fondo (`spawn_blocking` / `thread::scope`) manteniendo `sync_generation` y emitiendo `arco:fx-processing`.
4. **Paridad IPC ↔ Mock:** si añades o cambias un comando Tauri en `src-tauri/src/commands/`, actualiza en la misma PR `src/types.ts`, `src/api.ts`, `src/platform/tauriBackend.ts` y `src/mockBackend.ts` para no romper el preview web ni los tests E2E.

## 5. Trabajo futuro (Fase 2)

- Backend de audio sintético/null en Rust (`ARCO_AUDIO_BACKEND=mock`) para tests de integración del `AudioEngine` sin hardware físico de entrada/salida.
- Smoke test nativo contra el binario empaquetado de Tauri con `tauri-driver`.
- Soporte Android (#5) conectando almacenamiento app-scoped en `AppState::with_projects_root`, diálogos/compartición móvil en `src/platform/` y la presentación `sheet` de `FxPanelContainer`.
