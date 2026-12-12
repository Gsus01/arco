import React, { useCallback, useEffect, useState } from "react";
import { Check, FolderOpen, Library, Pencil, Plus, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { ProjectEntry } from "../types";

interface ProjectManagerModalProps {
  currentDir: string;
  /** Opening/creating is blocked while a take is being recorded. */
  busy: boolean;
  onOpen: (directory: string) => Promise<boolean>;
  onCreate: (name: string) => Promise<boolean>;
  /** The open project is renamed through the regular settings path (keeps UI in sync). */
  onRenameCurrent: (name: string) => void;
  onClose: () => void;
}

function formatModified(secs: number): string {
  if (!secs) return "";
  return new Date(secs * 1000).toLocaleDateString("es-ES", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export const ProjectManagerModal: React.FC<ProjectManagerModalProps> = ({
  currentDir,
  busy,
  onOpen,
  onCreate,
  onRenameCurrent,
  onClose,
}) => {
  const [entries, setEntries] = useState<ProjectEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState<{ directory: string; name: string } | null>(
    null
  );
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const run = useCallback(async (action: () => Promise<void>) => {
    setWorking(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(false);
    }
  }, []);

  useEffect(() => {
    void run(async () => setEntries(await api.listLibraryProjects()));
  }, [run]);

  const disabled = busy || working;

  const handleCreate = () =>
    run(async () => {
      if (await onCreate(newName)) onClose();
    });

  const handleOpen = (directory: string) =>
    run(async () => {
      if (await onOpen(directory)) onClose();
    });

  const commitRename = () => {
    if (!renaming) return;
    const { directory, name } = renaming;
    setRenaming(null);
    if (!name.trim()) return;
    void run(async () => {
      if (directory === currentDir) {
        onRenameCurrent(name.trim());
        setEntries((list) =>
          (list ?? []).map((e) => (e.directory === directory ? { ...e, name: name.trim() } : e))
        );
      } else {
        setEntries(await api.renameLibraryProject(directory, name));
      }
    });
  };

  const handleDelete = (directory: string) => {
    if (confirmDelete !== directory) {
      setConfirmDelete(directory);
      return;
    }
    setConfirmDelete(null);
    void run(async () => setEntries(await api.deleteLibraryProject(directory)));
  };

  return (
    <div className="modal-backdrop" onClick={() => !working && onClose()}>
      <div
        className="modal-card project-manager-card"
        data-testid="project-manager-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Proyectos"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title">
            <Library size={16} />
            <span>Proyectos</span>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Cerrar" title="Cerrar">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <form
            className="project-create-row"
            onSubmit={(e) => {
              e.preventDefault();
              void handleCreate();
            }}
          >
            <input
              className="project-create-input"
              data-testid="project-create-input"
              placeholder="Nombre del nuevo proyecto"
              aria-label="Nombre del nuevo proyecto"
              value={newName}
              maxLength={80}
              onChange={(e) => setNewName(e.target.value)}
              disabled={disabled}
            />
            <button
              type="submit"
              className="btn-accent project-create-btn"
              data-testid="project-create-btn"
              disabled={disabled}
            >
              <Plus size={15} />
              <span>Crear</span>
            </button>
          </form>

          {busy && (
            <div className="popover-hint">Termina la grabación para cambiar de proyecto.</div>
          )}
          {error && <div className="alert-error">{error}</div>}

          <ul className="project-list" aria-label="Proyectos guardados">
            {entries === null && <li className="project-list-empty">Cargando…</li>}
            {entries?.length === 0 && (
              <li className="project-list-empty">Aún no hay proyectos guardados.</li>
            )}
            {entries?.map((entry) => {
              const isCurrent = entry.directory === currentDir;
              const isRenaming = renaming?.directory === entry.directory;
              return (
                <li
                  key={entry.directory}
                  className={`project-entry ${isCurrent ? "current" : ""}`}
                  data-testid="project-entry"
                >
                  <div className="project-entry-info">
                    {isRenaming ? (
                      <input
                        className="project-rename-input"
                        aria-label={`Nuevo nombre de ${entry.name}`}
                        value={renaming.name}
                        maxLength={80}
                        autoFocus
                        onChange={(e) =>
                          setRenaming({ directory: entry.directory, name: e.target.value })
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitRename();
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setRenaming(null);
                          }
                        }}
                      />
                    ) : (
                      <span className="project-entry-name">{entry.name}</span>
                    )}
                    <span className="project-entry-meta">
                      {isCurrent && <span className="project-current-badge">Abierto</span>}
                      {entry.trackCount} {entry.trackCount === 1 ? "pista" : "pistas"} ·{" "}
                      {entry.takeCount} {entry.takeCount === 1 ? "toma" : "tomas"}
                      {entry.modifiedAt ? ` · ${formatModified(entry.modifiedAt)}` : ""}
                    </span>
                  </div>

                  <div className="project-entry-actions">
                    {isRenaming ? (
                      <button
                        className="project-action-btn"
                        onClick={commitRename}
                        aria-label="Guardar nombre"
                        title="Guardar nombre"
                      >
                        <Check size={16} />
                      </button>
                    ) : (
                      <button
                        className="project-action-btn"
                        data-testid="project-rename-btn"
                        onClick={() =>
                          setRenaming({ directory: entry.directory, name: entry.name })
                        }
                        disabled={disabled}
                        aria-label={`Renombrar ${entry.name}`}
                        title="Renombrar"
                      >
                        <Pencil size={15} />
                      </button>
                    )}
                    <button
                      className={`project-action-btn danger ${
                        confirmDelete === entry.directory ? "confirming" : ""
                      }`}
                      data-testid="project-delete-btn"
                      onClick={() => handleDelete(entry.directory)}
                      disabled={disabled || isCurrent}
                      aria-label={
                        confirmDelete === entry.directory
                          ? `Confirmar borrado de ${entry.name}`
                          : `Borrar ${entry.name}`
                      }
                      title={isCurrent ? "No se puede borrar el proyecto abierto" : "Borrar"}
                    >
                      <Trash2 size={15} />
                      {confirmDelete === entry.directory && <span>¿Borrar?</span>}
                    </button>
                    <button
                      className="project-action-btn primary"
                      data-testid="project-open-btn"
                      onClick={() => void handleOpen(entry.directory)}
                      disabled={disabled || isCurrent}
                      aria-label={`Abrir ${entry.name}`}
                      title="Abrir"
                    >
                      <FolderOpen size={15} />
                      <span>Abrir</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
};
