import React from "react";
import { Keyboard, X } from "lucide-react";

interface ShortcutsModalProps {
  onClose: () => void;
}

const SHORTCUT_GROUPS = [
  {
    title: "Transporte y grabación",
    items: [
      { keys: ["Espacio"], desc: "Reproducir / Parar (o guardar toma)" },
      { keys: ["R"], desc: "Grabar en la pista seleccionada / Parar y guardar" },
      { keys: ["Esc"], desc: "Cerrar paneles / Cancelar cuenta atrás" },
      { keys: ["Esc × 2"], desc: "Descartar la toma en curso (en 4 segundos)" },
      { keys: ["Enter", "0"], desc: "Volver al inicio (Compás 1)" },
      { keys: ["←", "→"], desc: "Retroceder / Avanzar 1 compás (+Shift: 4)" },
    ],
  },
  {
    title: "Metrónomo, pistas y efectos",
    items: [
      { keys: ["K"], desc: "Activar / desactivar metrónomo" },
      { keys: ["↑", "↓"], desc: "Seleccionar pista anterior / siguiente" },
      { keys: ["1 – 9"], desc: "Ir a la pista 1..9" },
      { keys: ["M"], desc: "Silenciar (Mute) la pista seleccionada" },
      { keys: ["S"], desc: "Solo en la pista seleccionada" },
      { keys: ["E"], desc: "Abrir / cerrar ventana de FX" },
      { keys: ["B"], desc: "Activar / desactivar FX globales" },
      { keys: ["N"], desc: "Añadir nueva pista" },
    ],
  },
  {
    title: "Vista y zoom",
    items: [
      { keys: ["Ctrl + Rueda"], desc: "Acercar / alejar la línea de tiempo" },
      { keys: ["Shift + Rueda"], desc: "Desplazar horizontalmente por las pistas" },
      { keys: ["Ctrl + +", "Ctrl + −"], desc: "Aumentar / reducir tamaño de la interfaz" },
      { keys: ["Ctrl + 0"], desc: "Restablecer escala de interfaz (100%)" },
      { keys: ["?"], desc: "Mostrar / ocultar atajos" },
    ],
  },
];

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ onClose }) => {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card shortcuts-card"
        data-testid="shortcuts-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Atajos de teclado"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title">
            <Keyboard size={16} />
            <span>Atajos de teclado</span>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Cerrar" title="Cerrar">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body shortcuts-body">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} className="shortcut-section">
              <div className="shortcut-section-title">{group.title}</div>
              <div className="shortcut-list">
                {group.items.map((item) => (
                  <div key={item.desc} className="shortcut-item">
                    <span className="shortcut-desc">{item.desc}</span>
                    <span className="shortcut-keys">
                      {item.keys.map((k, idx) => (
                        <React.Fragment key={k}>
                          {idx > 0 && <span className="key-or">/</span>}
                          <kbd>{k}</kbd>
                        </React.Fragment>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
