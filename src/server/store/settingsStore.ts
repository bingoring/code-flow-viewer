import type { DatabaseSync } from "node:sqlite";

/** R213: the stored analysis model, or null when none is set. */
export function getModelSetting(db: DatabaseSync): string | null {
  const r = db.prepare("SELECT value FROM settings WHERE key = 'model'").get() as { value: string } | undefined;
  return r ? r.value : null;
}

/** R213: null deletes the row. */
export function setModelSetting(db: DatabaseSync, model: string | null): void {
  if (model === null) db.prepare("DELETE FROM settings WHERE key = 'model'").run();
  else db.prepare("INSERT INTO settings (key, value) VALUES ('model', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(model);
}
