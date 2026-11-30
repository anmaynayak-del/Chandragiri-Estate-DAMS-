type RuntimeValues = Record<string, unknown>;

// Node reads from process.env. Cloudflare Workers provide bindings to fetch(),
// so the worker installs them here before Express handles an API request.
let workerValues: RuntimeValues | undefined;

export function configureRuntime(values: RuntimeValues) {
  workerValues = values;
}

export function runtimeBinding(name: string): unknown {
  return workerValues?.[name] ?? process.env[name];
}

export function runtimeValue(name: string): string | undefined {
  const value = runtimeBinding(name);
  return typeof value === 'string' ? value : undefined;
}
