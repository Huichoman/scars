// Calls accepted per sliding minute, per server process (docs/specification.md §4.3).
const WINDOW_MS = 60_000;

export class RateLimiter {
  private readonly calls: number[] = [];

  constructor(private readonly perMinute: number, private readonly now: () => number = Date.now) {}

  take(): boolean {
    const t = this.now();
    while (this.calls.length > 0 && t - (this.calls[0] ?? t) >= WINDOW_MS) this.calls.shift();
    if (this.calls.length >= this.perMinute) return false;
    this.calls.push(t);
    return true;
  }
}
