export type PendingIntent<I> = Readonly<{
  input: I;
  key: string;
  identity: number;
}>;
export class IntentSlot<I> {
  private intent: PendingIntent<I> | null = null;
  private nextIdentity = 0;
  begin(input: I, key: string): PendingIntent<I> | null {
    if (this.intent) return null;
    // Snapshot the JSON-shaped router input once; caller draft changes cannot
    // change a timeout replay. No persistence or offline background execution.
    this.intent = {
      input: structuredClone(input),
      key,
      identity: ++this.nextIdentity,
    };
    return this.intent;
  }
  current() {
    return this.intent;
  }
  owns(intent: PendingIntent<I>) {
    return this.intent?.identity === intent.identity;
  }
  clear(intent?: PendingIntent<I>) {
    if (!intent || this.owns(intent)) this.intent = null;
  }
}
