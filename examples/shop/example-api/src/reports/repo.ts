// Example only: read, never run.
import { db } from '../db';

export class ReportRepo {
  find() {
    return db.query('SELECT * FROM daily_reports');
  }
}
