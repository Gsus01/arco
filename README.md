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
- **Rack modular de FX no destructivos (Global y por pista):**
  - **Ventana flotante o panel lateral anclable de FX (`E`)** redimensionable (con vista automática a 2 columnas al ensanchar), idéntica tanto para FX globales como para los FX propios de cada pista (con botón **Igualar a global** y vúmetro de salida estéreo en directo).
  - **Botón `FX` con 3 estados por color en cada pista:** gris (desactivados), violeta (globales) y azul cian (propios de esa pista), con interruptor `⏻` directo en la pista y bloqueo automático de controles cuando están apagados.
  - **Reverb de sala** (Estudio / Cámara / Auditorio) con gráfica de decaimiento, independiente para global o por pista.
  - **Reducción de ruido espectral** (STFT + filtro graves 150 Hz) procesada en paralelo en segundo plano, con **espectro visual de 48 bandas**, medición del suelo de ruido en dBFS y captura cancelable de 2 s.
  - **Ecualizador de 3 bandas** (Cuerpo / Presencia / Brillo) con curva de respuesta en tiempo real y presets acústicos.
  - **Compresor musical** (*soft-knee*) con medidor de reducción en directo.
- **Espacio de trabajo adaptable:**
  - **Zoom horizontal** de la línea de tiempo (`Ctrl + Rueda` anclado al cursor) y desplazamiento horizontal (`Shift + Rueda`) con cabeceras de pista fijas.
  - **Altura de pistas ajustable**, divisor arrastrable en las cabeceras de pista y **escala global de interfaz** (`Ctrl + +` / `Ctrl + -` / `Ctrl + 0`).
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
- `E` — Abrir / cerrar la ventana de Efectos
- `B` — Desactivar / reactivar todos los efectos (escuchar audio original)
- `Ctrl + Rueda` / `Shift + Rueda` — Zoom horizontal / desplazamiento por las pistas
- `Ctrl + +` / `Ctrl + -` / `Ctrl + 0` — Aumentar / reducir / restablecer tamaño de la interfaz
- `N` — Añadir nueva pista
- `?` — Mostrar / ocultar atajos
