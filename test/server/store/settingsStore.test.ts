import { describe, it, expect, afterEach } from "vitest";
import { join } from "node:path";
import { scratch } from "../../helpers/scratch";
import { openDatabase, migrate } from "../../../src/server/store/db";
import { getModelSetting, setModelSetting } from "../../../src/server/store/settingsStore";

const s = scratch();
afterEach(() => s.cleanup());
const fresh = () => {
  const db = s.db(openDatabase(join(s.dir("cfv-set-"), "cfv.db")));
  migrate(db);
  return db;
};

describe("settingsStore", () => {
  it("R213: no setting reads null, a saved model reads back, and null deletes the row", () => {
    const db = fresh();
    expect(getModelSetting(db)).toBeNull();
    setModelSetting(db, "opus");
    expect(getModelSetting(db)).toBe("opus");
    setModelSetting(db, "sonnet");
    expect(getModelSetting(db)).toBe("sonnet");
    expect(db.prepare("SELECT COUNT(*) AS n FROM settings").get()).toEqual({ n: 1 });
    setModelSetting(db, null);
    expect(getModelSetting(db)).toBeNull();
    expect(db.prepare("SELECT COUNT(*) AS n FROM settings").get()).toEqual({ n: 0 });
  });
});
