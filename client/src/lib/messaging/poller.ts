// One shared flight survives effect restarts: a detached old scope cannot overlap
// a new authorized poll. Timers never run while a previous task is pending.
export class PollFlight {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.catch(() => undefined).then(work);
    this.tail = next;
    return next;
  }
}
export class ScopeEpoch {
  private value = 0;
  capture() {
    return this.value;
  }
  current(value: number) {
    return value === this.value;
  }
  invalidate() {
    return ++this.value;
  }
}
