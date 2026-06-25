import { createRequire } from "node:module";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);

/**
 * Resolves the `file://` URL that `@imgly/background-removal-node` should use to
 * load its wasm + onnx model assets.
 *
 * The library's default `publicPath` is resolved against `process.cwd()`, which
 * breaks once Node is spawned from the Tauri shell with an arbitrary working
 * directory. We instead resolve the package's own `dist/` directory from the
 * module graph (works in dev and in the bundled runtime, where `node_modules` is
 * copied alongside the processor). `IMGLY_PUBLIC_PATH` overrides everything for
 * manual testing.
 */
export function imglyPublicPath(): string {
  const override = process.env.IMGLY_PUBLIC_PATH;
  if (override && override.length > 0) {
    return override;
  }

  // The package only exports ".", so resolve its entry point (dist/index.cjs)
  // and use its directory as the asset root.
  const entryPath = require.resolve("@imgly/background-removal-node");
  const distDir = dirname(entryPath);

  // imgly requires a trailing slash on the public path.
  return `${pathToFileURL(distDir).href}/`;
}
