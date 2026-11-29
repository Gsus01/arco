import { open, save } from "@tauri-apps/plugin-dialog";

export async function pickProjectDirectory(title: string): Promise<string | null> {
  const chosen = await open({ directory: true, multiple: false, title });
  return typeof chosen === "string" ? chosen : null;
}

export async function pickExportWavPath(defaultName: string): Promise<string | null> {
  const dest = await save({
    title: "Exportar mezcla estéreo",
    defaultPath: defaultName,
    filters: [{ name: "WAV", extensions: ["wav"] }],
  });
  return typeof dest === "string" ? dest : null;
}
