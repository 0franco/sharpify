import { cpSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const projectRoot = dirname(scriptDir);
const runtimeDir = join(projectRoot, "src-tauri", "resources", "runtime");
const nodeTargetDir = join(runtimeDir, "node");

rmSync(runtimeDir, { force: true, recursive: true });
mkdirSync(nodeTargetDir, { recursive: true });

const nodeBinaryName = process.platform === "win32" ? "node.exe" : "node";
const nodeTargetPath = join(nodeTargetDir, nodeBinaryName);

cpSync(process.execPath, nodeTargetPath);

const processorFiles = [
  join(projectRoot, "processor", "dist"),
  join(projectRoot, "processor", "package.json"),
  join(projectRoot, "node_modules")
];

const processorTargetDir = join(runtimeDir, "processor");
mkdirSync(processorTargetDir, { recursive: true });

for (const sourcePath of processorFiles) {
  if (!existsSync(sourcePath)) {
    throw new Error(`Missing processor runtime dependency: ${sourcePath}`);
  }

  cpSync(sourcePath, join(processorTargetDir, basename(sourcePath)), {
    recursive: statSync(sourcePath).isDirectory()
  });
}

// Background removal runs offline with @imgly/background-removal-node, whose wasm
// + onnx model assets live in its dist/ directory. They are copied as part of
// node_modules above, but the package is known to occasionally ship without the
// models (imgly/background-removal-js#105). Fail loudly rather than ship a build
// that silently falls back to the IMG.LY CDN and breaks the offline guarantee.
const imglyDist = join(processorTargetDir, "node_modules", "@imgly", "background-removal-node", "dist");
const imglyManifest = join(imglyDist, "resources.json");
if (!existsSync(imglyManifest)) {
  throw new Error(
    `Background-removal model assets missing from bundle: ${imglyManifest}\n` +
      "Run `npm install`, and if the package shipped without models fetch them from\n" +
      "https://github.com/imgly/background-removal-js/tree/main/bundle/models"
  );
}
