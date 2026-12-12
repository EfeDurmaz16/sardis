// structuredClone silently drops accessors, changes Buffer semantics and can share memory.
// Accept application data and bigint amounts, never executable or platform objects.
function inspect(value: unknown, seen: WeakSet<object>): void {
  if (value === null || typeof value !== 'object' || seen.has(value)) return
  seen.add(value)
  const array = Array.isArray(value)
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) {
    throw new TypeError('Expected plain data')
  }
  for (const key of Reflect.ownKeys(value)) {
    if (array && key === 'length') continue
    const field = Object.getOwnPropertyDescriptor(value, key)
    if (typeof key !== 'string' || !field?.enumerable || !('value' in field)) {
      throw new TypeError('Expected enumerable data fields')
    }
    inspect(field.value, seen)
  }
}

export function snapshot<T>(value: T): T {
  inspect(value, new WeakSet())
  return structuredClone(value)
}
