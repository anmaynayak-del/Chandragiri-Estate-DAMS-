export type AttendanceSaveState = {
  records: Record<string, string>;
  dirty: boolean;
  saving: boolean;
  error: string;
  conflict: boolean;
};
type Save = (records: Record<string, string>, expected: Record<string, string | null>) => Promise<{ versions: Record<string, string | null> }>;

// Serialize writes so rapid edits to one worker use the version returned by the
// previous save. Other rows remain editable, and only changed rows are written.
export class AttendanceAutosave {
  private desired: Record<string, string>;
  private saved: Record<string, string>;
  private versions: Record<string, string | null>;
  private saving = false;
  private stopped = false;
  private error = '';
  private conflict = false;
  private scheduled = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private scheduleId = 0;

  constructor(records: Record<string, string>, versions: Record<string, string | null>, private save: Save, private changed: (state: AttendanceSaveState) => void) {
    this.desired = { ...records }; this.saved = { ...records }; this.versions = { ...versions };
  }

  private pending() {
    return Object.fromEntries(Object.entries(this.desired).filter(([id, value]) => value !== this.saved[id]));
  }

  private emit() {
    if (!this.stopped) this.changed({ records: { ...this.desired }, dirty: this.saving || Object.keys(this.pending()).length > 0, saving: this.saving || this.scheduled, error: this.error, conflict: this.conflict });
  }

  set(id: string, value: string, delayMs = 0) {
    if (this.stopped || this.conflict) return;
    this.desired[id] = value;
    if (!this.error) {
      if (this.timer) clearTimeout(this.timer);
      const scheduleId = ++this.scheduleId;
      this.scheduled = true;
      const run = () => { if (scheduleId !== this.scheduleId) return; this.scheduled = false; this.timer = undefined; void this.flush(); };
      if (delayMs) this.timer = setTimeout(run, delayMs);
      else queueMicrotask(run);
    }
    this.emit();
  }

  retry() {
    if (this.conflict || this.stopped) return;
    this.error = ''; void this.flush();
  }

  async flush() {
    if (this.saving || this.stopped || this.error || this.conflict) return;
    const records = this.pending();
    if (!Object.keys(records).length) { this.emit(); return; }
    this.saving = true; this.emit();
    try {
      const result = await this.save(records, Object.fromEntries(Object.keys(records).map((id) => [id, this.versions[id] ?? null])));
      this.saved = { ...this.saved, ...records };
      this.versions = { ...this.versions, ...result.versions };
    } catch (error) {
      this.conflict = error instanceof Error && 'status' in error && [409, 428].includes(Number(error.status));
      this.error = error instanceof Error ? error.message : 'Attendance could not be saved. Check your connection and retry.';
    } finally {
      this.saving = false; this.emit();
    }
    if (!this.stopped && !this.error && !this.scheduled && Object.keys(this.pending()).length) await this.flush();
  }

  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); }
}
