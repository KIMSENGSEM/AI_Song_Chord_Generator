/**
 * Worker preload (node --import): lets the worker import modules guarded by `import "server-only"`
 * (e.g. @/lib/db, @/lib/env). Outside React Server Components that package throws on purpose; here we
 * resolve it to its own empty module, exactly what Next does under the "react-server" condition.
 * Only this process is affected — the guard stays intact inside Next.
 */
import { registerHooks } from "node:module";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const emptyModule = pathToFileURL(path.join(path.dirname(require.resolve("server-only")), "empty.js")).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: emptyModule, format: "commonjs", shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
