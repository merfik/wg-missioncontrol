// Minimal reactive store for app-level state (session, public config).
// Views keep their own local state; anything two shells share lives here.

export class Store {
  constructor(initial = {}) {
    this._state = { ...initial };
    this._subscribers = new Map(); // key -> Set<callback>
    this._global = new Set();      // callbacks fired on any change
  }

  get(key) {
    return this._state[key];
  }

  set(key, value) {
    const old = this._state[key];
    if (old === value) return;
    this._state[key] = value;
    this._notify(key, value, old);
  }

  getState() {
    return { ...this._state };
  }

  /** Subscribe to one key. Fires immediately with the current value.
   *  Returns an unsubscribe function. */
  subscribe(key, callback) {
    if (!this._subscribers.has(key)) this._subscribers.set(key, new Set());
    this._subscribers.get(key).add(callback);
    callback(this._state[key]);
    return () => this.unsubscribe(key, callback);
  }

  /** Subscribe to every change; receives a full snapshot. */
  subscribeGlobal(callback) {
    this._global.add(callback);
    callback(this.getState());
    return () => this._global.delete(callback);
  }

  unsubscribe(key, callback) {
    const set = this._subscribers.get(key);
    if (set) {
      set.delete(callback);
      if (set.size === 0) this._subscribers.delete(key);
    }
  }

  _notify(key, value, old) {
    const set = this._subscribers.get(key);
    if (set) {
      for (const callback of set) callback(value, old);
    }
    const snapshot = this.getState();
    for (const callback of this._global) callback(snapshot);
  }
}

// Shared app state: 'session' (auth payload) and 'config' (public config).
export const store = new Store({ session: null, config: null });