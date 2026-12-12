# Arco

Grabador multipista nativo y minimalista para grabar arreglos acústicos a varias voces sin la complejidad de un DAW completo.

Construido con **Tauri v2** (motor de audio en **Rust** + interfaz en **React/TypeScript**), con soporte nativo para **Windows ARM64**, **Windows x64**, **macOS** y **Linux**.

## Características principales

- **Motor de audio nativo en Rust (`cpal` + `wasapi` RAW en Windows):**
  - Reproducción desde RAM con intercambio de pistas sin esperas en el callback y captura por *ring buffer* SPSC.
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
  - **Reducción de ruido espectral** (STFT con protección de notas sostenidas en modo automático) procesada en paralelo en segundo plano, con **espectro visual de 48 bandas**, medición del suelo de ruido en dBFS y captura cancelable de 2 s.
  - **Ecualizador** con corte de graves independiente, cuerpo, presencia y brillo. La banda paramétrica permite contener resonancias de la caja o la sala. El control de aspereza actúa según la energía relativa en la zona elegida.
  - **Compresor** con ganancia de entrada, cantidad, ataque, relajación, salida y medidor de reducción. Una cantidad de 0 % permite ajustar solo el nivel.
  - **Limitador estéreo** de picos de muestra en reproducción y en exportaciones sin normalizar. Si aparece «Lím.» continuamente en la salida, baja el volumen de las pistas.
- **Espacio de trabajo adaptable:**
  - **Regla de compases y tiempo** con zoom horizontal (`Ctrl + Rueda` o pellizco) y desplazamiento lateral (`Shift + Rueda`). Al ampliar, «Seguir cabezal» mantiene la posición de reproducción o grabación a la vista. Desactívalo para inspeccionar otro pasaje.
  - **Protección de tomas.** Arco pide confirmación al borrar una toma o una pista con material y guarda el proyecto antes de retirar los archivos. Si falla el autoguardado, corrige el problema de disco y pulsa «Reintentar» antes de salir.
  - **Altura de pistas ajustable**, divisor arrastrable en las cabeceras de pista y **escala global de interfaz** (`Ctrl + +` / `Ctrl + -` / `Ctrl + 0`).
- **Formato abierto y exportación:**
  - Cada proyecto es una carpeta con `project.json` y tomas WAV sin comprimir en `takes/`.
  - Exportación a **WAV estéreo de 24 bits / 48 kHz** con barra de progreso y normalización opcional a un pico estimado de −1 dBTP por interpolación cúbica 4×. Al normalizar se ajusta toda la mezcla con una ganancia fija para conservar su dinámica.

## Primera toma de violín

1. Con la reproducción parada, abre **Audio → Probar micrófono**. Guarda silencio durante los primeros 2 s y toca tu pasaje más fuerte durante los siguientes 5 s. La prueba estima el fondo y los picos a partir del medidor. No guarda audio ni modifica la ganancia del dispositivo. Repite al mover el micro. En Windows, comprueba si el controlador aceptó la captura RAW.
2. Graba una toma. Abre los **FX de la pista** y elige **Violín · Natural**. Si el micro acentúa demasiado el roce del arco, prueba **Violín · Micro estridente**. Si le falta definición, prueba **Violín · Sonido apagado**. Hay perfiles para viola y chelo, guitarra, piano y conjunto. Los efectos se aplican al reproducir y exportar. El WAV de la toma permanece intacto.
3. Al elegir el primer perfil, Arco recuerda los ajustes anteriores como **A**. También puedes pulsar **Guardar A** antes de mover controles. Alterna **Oír A** y **Oír B** durante la reproducción. Se comparan EQ, compresor y sala, con el mismo tratamiento de ruido. Ajusta la salida para comparar a un volumen parecido. El proyecto conserva la opción que dejes activa. La referencia de comparación se pierde al cerrar o cambiar de panel.
4. Si la toma quedó baja, **Compresor → Ajustar entrada** propone una ganancia basada en el pico de la toma activa y un objetivo de −12 dBFS antes de considerar la EQ. El ajuste pertenece a la pista y afecta a sus otras tomas al seleccionarlas. Si hay saturación en el original, es preferible repetir la toma con menos ganancia.
5. Para un fondo constante, empieza con poca **Reducción de ruido**. En una sala con zumbido, captura 2 s de silencio con el mismo micro y ganancia. En proyectos antiguos con el filtro fijo de 150 Hz activo, puedes quitarlo desde Ruido antes de usar el corte variable del ecualizador.
6. Si el ataque pierde definición con la sala, prueba un **prerretardo** de 20–30 ms o reduce la mezcla de reverb. En Auto, el retardo sigue el tamaño de sala.

Los FX globales procesan juntas las pistas que los heredan. Editar los módulos de una pista crea una cadena propia independiente. **Igualar a global** vuelve a integrarla en la mezcla global. El botón de encendido permite escuchar sin efectos. Los proyectos antiguos mantienen sus parámetros, aunque el nuevo procesamiento puede cambiar el sonido.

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
- `Esc` — Cerrar paneles o cancelar la cuenta atrás. Durante la grabación, pulsa dos veces en cuatro segundos para descartar la toma.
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
