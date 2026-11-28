import React, { useState } from "react";
import { ChevronDown, ChevronRight, Loader2, Power } from "lucide-react";

interface FxModuleCardProps {
  title: string;
  enabled: boolean;
  onToggleEnabled?: () => void;
  badge?: string | null;
  loading?: boolean;
  defaultOpen?: boolean;
  bypassed?: boolean;
  children: React.ReactNode;
}

export const FxModuleCard: React.FC<FxModuleCardProps> = ({
  title,
  enabled,
  onToggleEnabled,
  badge,
  loading = false,
  defaultOpen = true,
  bypassed = false,
  children,
}) => {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section
      className={`fx-card ${enabled && !bypassed ? "active" : ""} ${
        bypassed ? "bypassed" : ""
      }`}
    >
      <div className="fx-card-header" onClick={() => setOpen((v) => !v)}>
        <div className="fx-card-left">
          {onToggleEnabled ? (
            <button
              type="button"
              className={`fx-power-btn ${enabled ? "on" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleEnabled();
              }}
              title={enabled ? "Desactivar efecto" : "Activar efecto"}
            >
              <Power size={11} />
            </button>
          ) : (
            <span className={`fx-led-dot ${enabled ? "on" : ""}`} />
          )}
          <span className="fx-card-title">{title}</span>
          {loading ? (
            <span className="fx-card-badge loading">
              <Loader2 size={10} className="spin" />
              <span>Procesando...</span>
            </span>
          ) : (
            badge && <span className="fx-card-badge">{badge}</span>
          )}
        </div>
        <span className="fx-card-chevron">
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </span>
      </div>

      {open && <div className="fx-card-body">{children}</div>}
    </section>
  );
};
