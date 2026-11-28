import React, { useState } from "react";
import { ChevronDown, ChevronRight, Power } from "lucide-react";

interface FxModuleCardProps {
  title: string;
  enabled: boolean;
  onToggleEnabled?: () => void;
  badge?: string | null;
  defaultOpen?: boolean;
  bypassed?: boolean;
  children: React.ReactNode;
}

export const FxModuleCard: React.FC<FxModuleCardProps> = ({
  title,
  enabled,
  onToggleEnabled,
  badge,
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
              title={enabled ? "Desactivar módulo" : "Activar módulo"}
            >
              <Power size={11} />
            </button>
          ) : (
            <span className={`fx-led-dot ${enabled ? "on" : ""}`} />
          )}
          <span className="fx-card-title">{title}</span>
          {badge && <span className="fx-card-badge">{badge}</span>}
        </div>
        <span className="fx-card-chevron">
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </span>
      </div>

      {open && <div className="fx-card-body">{children}</div>}
    </section>
  );
};
