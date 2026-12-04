export class ReadBatch {
  private through = 0;
  private pending = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private busy = false;
  private stopped = false;
  constructor(
    private send: (through: number) => Promise<unknown>,
    private allowed: () => boolean,
    private delay = 350
  ) {}
  observe(through: number) {
    if (this.stopped || !this.allowed() || through <= this.through) return;
    this.pending = Math.max(this.pending, through);
    if (!this.timer && !this.busy)
      this.timer = setTimeout(() => void this.flush(), this.delay);
  }
  async flush() {
    this.timer = undefined;
    if (
      this.stopped ||
      !this.allowed() ||
      this.busy ||
      this.pending <= this.through
    )
      return;
    this.busy = true;
    const next = this.pending;
    try {
      await this.send(next);
      if (!this.stopped) this.through = Math.max(this.through, next);
    } catch {
      /* No offline replay; the next visible observation may retry. */
    } finally {
      this.busy = false;
      if (!this.stopped && this.allowed() && this.pending > next)
        this.timer = setTimeout(() => void this.flush(), this.delay);
    }
  }
  start() {
    this.stopped = false;
  }
  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.pending = 0;
  }
}
