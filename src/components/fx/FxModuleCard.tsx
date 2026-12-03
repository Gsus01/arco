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
  testId?: string;
  footer?: React.ReactNode;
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
  testId,
  footer,
  children,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const bodyLocked = bypassed || !enabled;

  return (
    <section
      className={`fx-card ${enabled && !bypassed ? "active" : ""} ${
        bypassed ? "bypassed" : ""
      }`}
      data-testid={testId}
      aria-label={title}
    >
      <div className="fx-card-header" onClick={() => setOpen((v) => !v)}>
        <div className="fx-card-left">
          {onToggleEnabled ? (
            <button
              type="button"
              className={`fx-power-btn ${enabled && !bypassed ? "on" : ""}`}
              data-testid={testId ? `${testId}-power` : undefined}
              aria-label={
                enabled ? `Desactivar ${title}` : `Activar ${title}`
              }
              aria-pressed={enabled && !bypassed}
              disabled={bypassed}
              onClick={(e) => {
                e.stopPropagation();
                if (!bypassed) onToggleEnabled();
              }}
              title={
                bypassed
                  ? "Activa los FX primero"
                  : enabled
                  ? "Desactivar módulo"
                  : "Activar módulo"
              }
            >
              <Power size={11} />
            </button>
          ) : (
            <span className={`fx-led-dot ${enabled && !bypassed ? "on" : ""}`} />
          )}
          <span className="fx-card-title">{title}</span>
          {loading && !bypassed ? (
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

      {open && (
        <>
          <fieldset className={`fx-card-body ${bodyLocked ? "locked" : ""}`} disabled={bodyLocked}>
            {children}
          </fieldset>
          {footer && (
            <fieldset
              className={`fx-card-footer ${bypassed ? "locked" : ""}`}
              disabled={bypassed}
            >
              {footer}
            </fieldset>
          )}
        </>
      )}
    </section>
  );
};
