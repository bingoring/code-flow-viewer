export interface Migration {
  version: number;
  name: string;
  sql: string;
}

// SQL lives in TypeScript strings so the server bundles into one file.
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "session_start_events",
    sql: `CREATE TABLE session_start_events (
  session_id  TEXT PRIMARY KEY,
  workspace   TEXT NOT NULL,
  cwd         TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  repos_json  TEXT NOT NULL
) STRICT`,
  },
];
