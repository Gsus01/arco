# AGENTS.md — Guía técnica para agentes y desarrolladores

Arco es un grabador multipista nativo para instrumentos acústicos construido con **Tauri v2** (backend de audio en **Rust** + interfaz en **React 19 / TypeScript / Vite**).

## 1. Arquitectura

### Frontend (`src/`)
- `src/App.tsx`: shell principal (barra de transporte, LCD musical, popovers de metrónomo y audio, timeline con zoom/scroll, HUD de grabación y estado global).
- `src/api.ts`: capa única de IPC + diálogos (`@tauri-apps/api`, `@tauri-apps/plugin-dialog`). Selecciona automáticamente el backend nativo de Tauri o el backend mock en navegador.
- `src/mockBackend.ts`: backend interactivo en memoria para preview web y tests (telemetría periódica `arco:telemetry`, CRUD de proyecto/pistas/tomas, FX global y por pista, captura de ruido cancelable, calibración y exportación con `arco:export-progress` / `arco:fx-processing`).
- `src/types.ts`: tipos compartidos que espejan las estructuras `#[serde(rename_all = "camelCase")]` de Rust.
- `src/components/`: `TrackRow`, `WaveformCanvas`, `TimelineRuler`, `useLayeredCanvas`, `NumberStepper`, `PanKnob`, `ExportModal`, `CalibrationModal`, `ShortcutsModal`.
- `src/components/fx/`: `FxInspector` (modos `docked` y `floating`), `FxModuleCard`, `ReverbDecaySvg`, `NoiseSpectrumCanvas`, `EqCurveSvg`.

### Backend Rust (`src-tauri/src/`)
- `lib.rs`: registro de comandos Tauri, arranque del hilo de telemetría (~30 fps con supresión de duplicados) y sincronización inicial de tomas en segundo plano.
- `commands.rs`: estado `AppState`, caché de buffers raw/denoised, escritura coalescida de `project.json` y comandos IPC.
- `project.rs`: modelo de proyecto/pistas/tomas (`48 kHz` mono f32 en `takes/`), cálculo de picos y mixdown WAV estéreo 24-bit.
- `metronome.rs`: síntesis *sample-accurate* del click y conversión muestra ↔ compás/pulso.
- `audio/`: `engine.rs` (motor RT `cpal`), `win_capture.rs` (captura WASAPI RAW en Windows), `denoise.rs` (STFT + filtro pasa-altos 150 Hz), `reverb.rs`, `calibration.rs` (chirps en cuadratura), `fx/eq.rs`, `fx/compressor.rs`, `fx/mod.rs`.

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

1. **Callback de audio RT sin bloqueos ni allocations:** en `src-tauri/src/audio/engine.rs` y `win_capture.rs`, los callbacks de entrada/salida de `cpal` / `wasapi` **nunca** deben asignar memoria en heap (`Vec`, `String`, `Box`), hacer I/O ni adquirir `Mutex::lock()` bloqueantes. Usa atómicos, `try_lock()` no bloqueante y el *ring buffer* SPSC (`ringbuf`).
2. **DSP en vivo determinista y sin denormals:** los procesadores en tiempo real (`reverb.rs`, `fx/eq.rs`, `fx/compressor.rs`) procesan *in-place* sobre estado preasignado y limpian valores subnormales (`< 1e-20`).
3. **Procesado pesado fuera del hilo UI y fuera de locks:** la decodificación WAV, el denoise espectral STFT (`denoise.rs`), el guardado de `project.json` y la exportación corren en hilos de fondo (`spawn_blocking` / `thread::scope`) manteniendo `sync_generation` y emitiendo `arco:fx-processing`.
4. **Paridad IPC ↔ Mock:** si añades o cambias un comando Tauri en `src-tauri/src/commands.rs`, actualiza en la misma PR `src/types.ts`, `src/api.ts` y `src/mockBackend.ts` para no romper el preview web ni los tests E2E.

## 5. Trabajo futuro (Fase 2)

- Backend de audio sintético/null en Rust (`ARCO_AUDIO_BACKEND=mock`) para tests de integración del `AudioEngine` sin hardware físico de entrada/salida.
- Smoke test nativo contra el binario empaquetado de Tauri con `tauri-driver`.
