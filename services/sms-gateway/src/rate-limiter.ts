/**
 * Token-bucket TPS rate limiter per authorized SMSC bind.
 */
export class TpsRateLimiter {
  private tokens: number;
  private lastRefillMs: number;
  private readonly capacity: number;
  private readonly refillPerMs: number;

  constructor(maxTps: number, nowMs = Date.now()) {
    const safeTps = Math.max(1, maxTps);
    this.capacity = safeTps;
    this.tokens = safeTps;
    this.refillPerMs = safeTps / 1000;
    this.lastRefillMs = nowMs;
  }

  private refill(nowMs: number): void {
    if (nowMs <= this.lastRefillMs) return;
    const elapsed = nowMs - this.lastRefillMs;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerMs);
    this.lastRefillMs = nowMs;
  }

  tryConsume(nowMs = Date.now()): boolean {
    this.refill(nowMs);
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }

  async waitForSlot(timeoutMs = 5000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.tryConsume(Date.now())) {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return false;
  }
}
