/**
 * ADR 0447 rule 1, ADR 0449 (#2745) — built-ins for the kernel's own records.
 *
 * A record decides who built a holder or who a request comes from. Its answer
 * must not depend on what happens to the runtime after the kernel loaded, so
 * this module takes the built-in functions once, when it loads, before any
 * plugin does. What it creates later uses those and never looks them up again.
 *
 * A control under ADR 0411, not isolation. Not in the package index.
 */

type AnyFunction = (...args: never[]) => unknown;

/** `fn.bind(self)`. */
const bound = Function.prototype.call.bind(Function.prototype.bind) as <F extends AnyFunction>(fn: F, self: unknown) => F;

const { apply } = Reflect;
const { defineProperty, freeze, getOwnPropertyDescriptor, hasOwn } = Object;

export { apply, defineProperty, freeze, getOwnPropertyDescriptor, hasOwn };

const FixedMapBase = Map;
const FixedSetBase = Set;
const FixedWeakMapBase = WeakMap;
const FixedWeakSetBase = WeakSet;
const { get: mapGet, set: mapSet, delete: mapDelete, clear: mapClear } = Map.prototype;
const { has: setHas, add: setAdd } = Set.prototype;
const { get: weakMapGet, set: weakMapSet, delete: weakMapDelete } = WeakMap.prototype;
const { has: weakSetHas, add: weakSetAdd } = WeakSet.prototype;

export interface FixedWeakMap<K, V> {
  readonly get: (key: K) => V | undefined;
  readonly set: (key: K, value: V) => void;
  readonly delete: (key: K) => void;
}

export function fixedWeakMap<K extends object, V>(): FixedWeakMap<K, V> {
  const map = new FixedWeakMapBase<K, V>();
  return freeze({
    get: bound(weakMapGet, map) as (key: K) => V | undefined,
    set: bound(weakMapSet, map) as (key: K, value: V) => void,
    delete: bound(weakMapDelete, map) as (key: K) => void,
  });
}

export interface FixedMap<K, V> extends FixedWeakMap<K, V> {
  readonly clear: () => void;
}

export function fixedMap<K, V>(): FixedMap<K, V> {
  const map = new FixedMapBase<K, V>();
  return freeze({
    get: bound(mapGet, map) as (key: K) => V | undefined,
    set: bound(mapSet, map) as (key: K, value: V) => void,
    delete: bound(mapDelete, map) as (key: K) => void,
    clear: bound(mapClear, map),
  });
}

export interface FixedSet<T> {
  readonly has: (value: T) => boolean;
  readonly add: (value: T) => void;
}

export function fixedWeakSet<T extends object>(): FixedSet<T> {
  const set = new FixedWeakSetBase<T>();
  return freeze({
    has: bound(weakSetHas, set) as (value: T) => boolean,
    add: bound(weakSetAdd, set) as (value: T) => void,
  });
}

export function fixedSet<T>(values: readonly T[] = []): FixedSet<T> {
  const set = new FixedSetBase<T>();
  const add = bound(setAdd, set) as (value: T) => void;
  for (let i = 0; i < values.length; i++) add(values[i] as T);
  return freeze({ has: bound(setHas, set) as (value: T) => boolean, add });
}

/** A frozen copy of the own fields of `value`. A field it lacks is `undefined`, not inherited. */
export function ownFields<T extends object>(value: T): Readonly<T> {
  return freeze({ __proto__: null, ...value } as unknown as T);
}

/** Whether `target` has its own property `name` with exactly this getter, and keeps it. */
export function hasFixedGetter(target: object, name: string, getter: AnyFunction): boolean {
  const descriptor = getOwnPropertyDescriptor(target, name);
  if (descriptor === undefined || descriptor.configurable !== false) return false;
  return hasOwn(descriptor, 'get') && descriptor.get === getter;
}
