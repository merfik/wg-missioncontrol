// Centralized adaptive polling loop.
// Views subscribe with a key + callback + interval; the loop ticks once per
// second, fires due subscriptions, skips work while the tab is hidden,
// deduplicates in-flight requests, and backs off exponentially on errors.
// The most recent successful value per key is available via get(key).

const TICK_MS = 1000;
const MIN_INTERVAL_MS = 1000;
const MAX_BACKOFF_MS = 120000;

export class Poller {
  constructor() {
    this.state = Object.create(null);
    this.subscribers = new Map(); // key -> { callback, intervalMs, failures, nextAt }
    this.inflight = new Map();     // key -> Promise
    this.timer = null;
    this._onVisibility = () => {
      if (document.hidden) this.pause();
      else this.resume();
    };
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  get(key) {
    return this.state[key];
  }

  set(key, value) {
    this.state[key] = value;
    return value;
  }

  /** Subscribe (immediate fetch, then every intervalMs while visible).
   *  Returns an unsubscribe function. */
  subscribe(key, callback, intervalMs = 15000) {
    if (typeof key !== 'string' || !key) throw new Error('poller.subscribe requires a key');
    if (typeof callback !== 'function') throw new Error('poller.subscribe requires a callback');

    this.unsubscribe(key);
    const interval = Math.max(MIN_INTERVAL_MS, Number(intervalMs) || 15000);
    this.subscribers.set(key, { key, callback, intervalMs: interval, failures: 0, nextAt: 0 });
    this.run(key);
    this.resume();
    return () => this.unsubscribe(key);
  }

  unsubscribe(key) {
    this.subscribers.delete(key);
    this.inflight.delete(key);
    return true;
  }

  clear() {
    this.subscribers.clear();
    this.inflight.clear();
    this.pause();
  }

  pause() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  resume() {
    if (this.timer || document.hidden) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  tick() {
    if (document.hidden) return;
    const now = Date.now();
    for (const entry of this.subscribers.values()) {
      if (now >= entry.nextAt) this.run(entry.key);
    }
  }

  run(key) {
    const inFlight = this.inflight.get(key);
    if (inFlight) return inFlight;

    const entry = this.subscribers.get(key);
    if (!entry) return Promise.resolve();

    const promise = Promise.resolve()
      .then(() => entry.callback())
      .then((value) => {
        if (value !== undefined) this.set(key, value);
        entry.failures = 0;
        entry.nextAt = Date.now() + entry.intervalMs;
      })
      .catch(() => {
        entry.failures += 1;
        const delay = Math.min(
          MAX_BACKOFF_MS,
          entry.intervalMs * Math.pow(2, Math.min(entry.failures, 5))
        );
        entry.nextAt = Date.now() + delay;
      })
      .finally(() => this.inflight.delete(key));

    this.inflight.set(key, promise);
    return promise;
  }
}

export const poller = new Poller();