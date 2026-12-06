import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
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

// The Linux AppImage bundler (linuxdeploy) recursively runs `ldd` on every ELF
// in the bundle and crashes on foreign-platform/arch binaries. @imgly's
// dependency tree ships native binaries for ALL platforms (bare-os/bare-fs/
// bare-url prebuilds, onnxruntime-node per-OS libs), so strip everything that is
// not the build host's platform+arch. This is host-correct on every build OS
// (a macOS build keeps darwin, a Linux build keeps linux) and trims dead weight.
const hostPrefix = `${process.platform}-${process.arch}`;

function pruneForeignNatives(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }

    const childPath = join(dir, entry.name);

    if (entry.name === "prebuilds") {
      // prebuildify layout: prebuilds/<platform>-<arch>/
      for (const platformDir of readdirSync(childPath, { withFileTypes: true })) {
        if (platformDir.isDirectory() && !platformDir.name.startsWith(hostPrefix)) {
          rmSync(join(childPath, platformDir.name), { force: true, recursive: true });
        }
      }
      continue;
    }

    // onnxruntime-node layout: bin/napi-vN/<os>/<arch>/
    if (/^napi-v\d+$/.test(entry.name)) {
      for (const osDir of readdirSync(childPath, { withFileTypes: true })) {
        if (!osDir.isDirectory()) {
          continue;
        }
        const osPath = join(childPath, osDir.name);
        if (osDir.name !== process.platform) {
          rmSync(osPath, { force: true, recursive: true });
          continue;
        }
        for (const archDir of readdirSync(osPath, { withFileTypes: true })) {
          if (!archDir.isDirectory()) {
            continue;
          }
          const archPath = join(osPath, archDir.name);
          if (archDir.name !== process.arch) {
            rmSync(archPath, { force: true, recursive: true });
            continue;
          }
          // GPU execution providers (CUDA/TensorRT) link against CUDA runtime
          // libs that aren't present and that linuxdeploy can't resolve
          // (e.g. libcublasLt.so.11). This is a CPU-only offline app, so drop
          // them — the default CPU provider remains.
          for (const file of readdirSync(archPath, { withFileTypes: true })) {
            if (file.isFile() && /_providers_(cuda|tensorrt)/.test(file.name)) {
              rmSync(join(archPath, file.name), { force: true });
            }
          }
        }
      }
      continue;
    }

    pruneForeignNatives(childPath);
  }
}

pruneForeignNatives(join(processorTargetDir, "node_modules"));

// TypeScript 7 ships a ~25MB native compiler binary under @typescript/ that is
// a dev-only tool (never used at runtime) and adds an extra native executable
// to the app bundle and Linux AppImage ldd scan. Strip it from the runtime copy.
for (const devPkg of ["@typescript", "typescript"]) {
  rmSync(join(processorTargetDir, "node_modules", devPkg), { force: true, recursive: true });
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
