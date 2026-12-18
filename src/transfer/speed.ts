/**
 * Transfer speed over a sliding window. The estimate is only reported once
 * enough time has passed for it to mean something, so the UI never shows a
 * wild first-second guess as the ETA.
 */
export class SpeedMeter {
  private samples: { time: number; bytes: number }[] = [];

  constructor(
    private readonly windowMs = 4000,
    private readonly minSpanMs = 1000,
  ) {}

  record(totalBytes: number, now = performance.now()): void {
    this.samples.push({ time: now, bytes: totalBytes });
    const cutoff = now - this.windowMs;
    while (this.samples.length > 2 && this.samples[0]!.time < cutoff) this.samples.shift();
  }

  /** Bytes per second, or null while there is not enough data. */
  rate(): number | null {
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    if (!first || !last) return null;
    const span = last.time - first.time;
    if (span < this.minSpanMs) return null;
    return ((last.bytes - first.bytes) * 1000) / span;
  }

  /** Seconds remaining, or null when it cannot be estimated reliably. */
  eta(totalBytes: number, doneBytes: number): number | null {
    const rate = this.rate();
    if (rate === null || rate <= 0) return null;
    return (totalBytes - doneBytes) / rate;
  }
}
