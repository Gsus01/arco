# Arco

Grabador multipista nativo y minimalista para grabar arreglos acústicos a varias voces sin la complejidad de un DAW completo.

Construido con **Tauri v2** (motor de audio en **Rust** + interfaz en **React/TypeScript**), con soporte nativo para **Windows ARM64**, **Windows x64**, **macOS** y **Linux**.

## Características principales

- **Motor de audio nativo en Rust (`cpal` + `wasapi` RAW en Windows):**
  - Reproducción *lock-free* desde RAM y captura por *ring buffer* SPSC.
  - Captura **WASAPI RAW** (`AUDCLNT_STREAMOPTIONS_RAW`) para evitar procesado de voz automático del sistema sobre instrumentos acústicos.
  - Dispositivos de entrada y salida independientes con remuestreo automático a 48 kHz y selector de canal (`Canal 1 Mono`, `Canal 2 Mono`, `Estéreo → Mono`).
  - Metrónomo sintetizado *sample-accurate* dentro del callback de audio, con **prueba de pulso** y **Tap tempo**.
- **Flujo pensado para grabación acústica:**
  - Espera previa configurable (0–5 s) + cuenta atrás musical (0–2 compases) con HUD flotante sin saltos de diseño y **forma de onda en tiempo real**.
  - Múltiples tomas por pista, controles de volumen (dB), paneo rotatorio, Mute, Solo y ajuste fino de desfase (`ms`).
  - **Calibración automática de latencia** mediante 4 *chirps* en cuadratura invariantes a fase.
- **Rack modular de efectos no destructivos (Mezcla global y por pista):**
  - **Panel lateral de Efectos (`E`)** con **Bypass global A/B (`B`)** y vúmetro de salida estéreo en directo.
  - **Reverb de sala** compartida (Estudio / Cámara / Auditorio) con gráfica de decaimiento y **envío independiente por pista** (`0%` seco a `150%` fondo).
  - **Reducción de ruido espectral** (STFT + paso alto 150 Hz) con **espectro visual de 48 bandas** y medición real del suelo de ruido en dBFS, heredable desde global o personalizable por pista.
  - **Ecualizador de 3 bandas** (Cuerpo / Presencia / Brillo) con curva de respuesta en tiempo real y presets acústicos.
  - **Compresor musical** (*soft-knee*) con medidor de reducción de ganancia (`GR`) en directo.
- **Formato abierto y exportación:**
  - Cada proyecto es una carpeta con `project.json` y tomas WAV sin comprimir en `takes/`.
  - Exportación a **WAV estéreo de 24 bits / 48 kHz** con barra de progreso y normalización opcional a `-1 dBFS`.

## Desarrollo y compilación

Requisitos: [Rust](https://rustup.rs/), [Node.js](https://nodejs.org/) y, en Windows, Visual Studio Build Tools + WebView2.

```bash
npm install
npm run tauri dev
```

Compilar binario de producción:

```bash
npm run tauri build
```

Ejecutar tests del motor de audio:

```bash
cd src-tauri
cargo test
```

## Atajos de teclado

- `Espacio` — Reproducir / Parar (o guardar toma si grabas)
- `R` — Grabar en la pista seleccionada / Parar y guardar
- `Esc` — Descartar toma en curso / cerrar paneles
- `Enter` o `0` (o `Inicio`) — Volver al compás 1
- `←` / `→` (o `,` / `.`) — Retroceder / avanzar 1 compás (`+Shift`: 4 compases)
- `↑` / `↓` o `1`–`9` — Seleccionar pista
- `K` — Activar / desactivar metrónomo
- `M` / `S` — *Mute* / *Solo* de la pista seleccionada
- `E` — Abrir / cerrar el panel de Efectos
- `B` — Bypass global de efectos (comparación A/B)
- `N` — Añadir nueva pista
- `?` — Mostrar / ocultar atajos
