export function electronEnvironment(source = process.env) {
  // Windows treats an empty ELECTRON_RUN_AS_NODE as enabled; omit every casing of the key.
  return Object.fromEntries(Object.entries(source).filter(([key]) => key.toUpperCase() !== 'ELECTRON_RUN_AS_NODE'))
}
