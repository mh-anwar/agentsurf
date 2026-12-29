import vm from 'node:vm';

/** Capture the page's Error constructor before page scripts can replace it. */
export function pageErrorBridge(context: object): (value: unknown) => unknown {
  const make = vm.compileFunction(
    `const PageError = Error, define = Object.defineProperty;
    return (name, message) => {
      const error = new PageError(message);
      define(error, 'name', { value: name, writable: true, configurable: true });
      return error;
    };`,
    [], { parsingContext: context },
  )();
  const { isPrototypeOf } = Object.prototype;
  const pagePrototype = vm.runInContext('Object.prototype', context);
  return (value) => {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
    try {
      if (Reflect.apply(isPrototypeOf, pagePrototype, [value])) return value;
      const e = value as { name?: unknown; message?: unknown };
      const { name, message } = e;
      return make(typeof name === 'string' ? name.slice(0, 80) : 'Error',
        typeof message === 'string' ? message.slice(0, 400) : 'Page operation failed');
    } catch {
      return make('Error', 'Page operation failed');
    }
  };
}
