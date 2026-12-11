// A minimal hook runtime standing in for React in node unit tests, so a hook's
// effects and their cleanups (unmount) can be exercised without jsdom or
// @testing-library. Implements only the hooks useRecorder uses: useState,
// useRef, useEffect, useCallback and useSyncExternalStore, with React's
// semantics for deps, effect order (all cleanups, then all setups, in
// declaration order) and re-render on state or store change.
type Deps = readonly unknown[] | undefined;

interface EffectSlot {
  kind: 'effect';
  deps: Deps;
  cleanup: (() => void) | void;
}
interface StoreSlot {
  kind: 'store';
  subscribe: ((cb: () => void) => () => void) | null;
  unsubscribe: (() => void) | null;
}

class Host<P, R> {
  slots: unknown[] = [];
  index = 0;
  pending: Array<() => void> = [];
  rendering = false;
  dirty = false;
  unmounted = false;
  result!: R;
  renders = 0;
  constructor(
    private readonly hook: (props: P) => R,
    public props: P
  ) {}

  render(): void {
    let guard = 0;
    do {
      this.dirty = false;
      this.rendering = true;
      this.index = 0;
      this.pending = [];
      current = this as unknown as Host<unknown, unknown>;
      try {
        this.result = this.hook(this.props);
      } finally {
        current = null;
      }
      this.renders += 1;
      const effects = this.pending;
      this.pending = [];
      for (const run of effects) run();
      this.rendering = false;
      guard += 1;
      if (guard > 50) throw new Error('fakeReact: render loop did not settle');
    } while (this.dirty && !this.unmounted);
  }

  schedule(): void {
    if (this.unmounted) return;
    if (this.rendering) {
      this.dirty = true;
      return;
    }
    this.render();
  }

  unmount(): void {
    this.unmounted = true;
    for (const slot of this.slots) {
      const s = slot as EffectSlot | StoreSlot | undefined;
      if (s && typeof s === 'object' && 'kind' in s) {
        if (s.kind === 'effect' && typeof s.cleanup === 'function') s.cleanup();
        if (s.kind === 'store' && s.unsubscribe) s.unsubscribe();
      }
    }
  }
}

let current: Host<unknown, unknown> | null = null;

function host(): Host<unknown, unknown> {
  if (!current) throw new Error('fakeReact: hook called outside render');
  return current;
}

function depsChanged(prev: Deps, next: Deps): boolean {
  if (prev === undefined || next === undefined) return true;
  if (prev.length !== next.length) return true;
  return prev.some((v, i) => !Object.is(v, next[i]));
}

export function useState<T>(initial: T | (() => T)): [T, (value: T | ((prev: T) => T)) => void] {
  const h = host();
  const i = h.index++;
  if (h.slots[i] === undefined) {
    const value = typeof initial === 'function' ? (initial as () => T)() : initial;
    const slot = { value, set: (_: T | ((prev: T) => T)) => undefined as void };
    slot.set = (next) => {
      const value2 = typeof next === 'function' ? (next as (prev: T) => T)(slot.value) : next;
      if (Object.is(value2, slot.value)) return;
      slot.value = value2;
      h.schedule();
    };
    h.slots[i] = slot;
  }
  const slot = h.slots[i] as { value: T; set: (value: T | ((prev: T) => T)) => void };
  return [slot.value, slot.set];
}

export function useRef<T>(initial: T): { current: T } {
  const h = host();
  const i = h.index++;
  if (h.slots[i] === undefined) h.slots[i] = { current: initial };
  return h.slots[i] as { current: T };
}

export function useCallback<F>(fn: F, deps: Deps): F {
  const h = host();
  const i = h.index++;
  const slot = h.slots[i] as { fn: F; deps: Deps } | undefined;
  if (!slot || depsChanged(slot.deps, deps)) {
    h.slots[i] = { fn, deps };
    return fn;
  }
  return slot.fn;
}

export function useEffect(effect: () => (() => void) | void, deps?: Deps): void {
  const h = host();
  const i = h.index++;
  let slot = h.slots[i] as EffectSlot | undefined;
  if (!slot) {
    slot = { kind: 'effect', deps: undefined, cleanup: undefined };
    h.slots[i] = slot;
    const s = slot;
    h.pending.push(() => {
      s.cleanup = effect();
      s.deps = deps;
    });
    return;
  }
  if (!depsChanged(slot.deps, deps)) return;
  const s = slot;
  h.pending.push(() => {
    if (typeof s.cleanup === 'function') s.cleanup();
    s.cleanup = effect();
    s.deps = deps;
  });
}

export function useSyncExternalStore<T>(subscribe: (cb: () => void) => () => void, getSnapshot: () => T): T {
  const h = host();
  const i = h.index++;
  let slot = h.slots[i] as StoreSlot | undefined;
  if (!slot) {
    slot = { kind: 'store', subscribe: null, unsubscribe: null };
    h.slots[i] = slot;
  }
  if (slot.subscribe !== subscribe) {
    const s = slot;
    s.subscribe = subscribe;
    h.pending.push(() => {
      if (s.unsubscribe) s.unsubscribe();
      s.unsubscribe = subscribe(() => h.schedule());
    });
  }
  return getSnapshot();
}

export function renderHook<P, R>(hook: (props: P) => R, props: P) {
  const h = new Host(hook, props);
  h.render();
  return {
    get result(): R {
      return h.result;
    },
    rerender(next: P): void {
      h.props = next;
      h.render();
    },
    unmount(): void {
      h.unmount();
    },
  };
}

export default { useState, useRef, useCallback, useEffect, useSyncExternalStore };
