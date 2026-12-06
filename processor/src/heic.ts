import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

export type DecodedHeic =
  | {
      kind: "encoded";
      buffer: Buffer;
      mimeType: "image/png";
    }
  | {
      kind: "raw";
      buffer: Buffer;
      width: number;
      height: number;
      channels: 4;
    };

interface HeifImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

interface HeifImageHandle {
  get_width(): number;
  get_height(): number;
  is_primary(): boolean;
  display(imageData: HeifImageData, callback: (displayData: HeifImageData | null) => void): void;
  free(): void;
}

interface HeifDecoderInstance {
  decoder: number | null;
  decode(buffer: Uint8Array): HeifImageHandle[];
}

interface LibheifModule {
  HeifDecoder: new () => HeifDecoderInstance;
  heif_context_free?: (ctx: number) => void;
}

type LibheifFactory = (options?: {
  print?: (text: string) => void;
  printErr?: (text: string) => void;
}) => LibheifModule;

let cachedLibheif: LibheifModule | null = null;

function getLibheif(): LibheifModule {
  if (!cachedLibheif) {
    // Load the self-contained WASM bundle factory directly instead of
    // `libheif-js/wasm` (which reads `./libheif-wasm/libheif.wasm` relative to
    // `process.cwd()` and breaks under Tauri), and redirect Emscripten `print`
    // to stderr so nothing ever pollutes the NDJSON stdout protocol.
    const initLibheif = require("libheif-js/libheif-wasm/libheif-bundle.js") as LibheifFactory;
    cachedLibheif = initLibheif({
      print: (text: string) => {
        process.stderr.write(`${text}\n`);
      },
      printErr: (text: string) => {
        process.stderr.write(`${text}\n`);
      }
    });
  }
  return cachedLibheif;
}

// `libheif-js`'s JS wrapper logs parse/decode errors directly via `console.log`,
// which writes to stdout and breaks Sharpify's NDJSON protocol. Intercept those
// calls (with refcounting for concurrent callers) and surface them in thrown errors.
let originalConsoleLog: typeof console.log | null = null;
const activeLogBuckets = new Set<string[]>();

async function withCapturedConsoleLog<T>(fn: (logs: string[]) => Promise<T>): Promise<T> {
  const bucket: string[] = [];
  if (activeLogBuckets.size === 0) {
    originalConsoleLog = console.log;
    console.log = (...args: unknown[]) => {
      const line = args.map((arg) => (typeof arg === "string" ? arg : String(arg))).join(" ");
      for (const target of activeLogBuckets) {
        target.push(line);
      }
    };
  }
  activeLogBuckets.add(bucket);

  try {
    return await fn(bucket);
  } finally {
    activeLogBuckets.delete(bucket);
    if (activeLogBuckets.size === 0 && originalConsoleLog) {
      console.log = originalConsoleLog;
      originalConsoleLog = null;
    }
  }
}

/**
 * Decodes a HEIC/HEIF file using macOS's native ImageIO-backed `sips` tool.
 * Exporting to PNG preserves EXIF (including orientation) and ICC profiles
 * losslessly; callers must run `.rotate()` in sharp to apply EXIF orientation.
 */
export async function decodeHeicWithSips(filePath: string): Promise<DecodedHeic> {
  const workDir = await mkdtemp(join(tmpdir(), "sharpify-heic-"));
  const outputPngPath = join(workDir, "decoded.png");
  const absoluteInputPath = resolve(filePath);

  try {
    await execFileAsync("/usr/bin/sips", ["-s", "format", "png", absoluteInputPath, "--out", outputPngPath]);
    const buffer = await readFile(outputPngPath);
    return {
      kind: "encoded",
      buffer,
      mimeType: "image/png"
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/**
 * Decodes a HEIC/HEIF file into raw RGBA pixels via `libheif-js` (WASM).
 * Cross-platform and 100% offline; `libheif` applies HEIF rotation (`irot`)
 * automatically during decode.
 */
export async function decodeHeicWithWasm(filePath: string): Promise<DecodedHeic> {
  const fileBuffer = await readFile(filePath);
  const libheif = getLibheif();

  return withCapturedConsoleLog(async (logs) => {
    const decoder = new libheif.HeifDecoder();
    let images: HeifImageHandle[] = [];

    try {
      images = decoder.decode(fileBuffer);

      if (!images || images.length === 0) {
        const detail = logs.length > 0 ? ` (${logs.join("; ")})` : "";
        throw new Error(`No decodable image found in HEIC file: ${filePath}${detail}`);
      }

      const primaryImage = images.find((img) => img.is_primary()) ?? images[0];
      const width = primaryImage.get_width();
      const height = primaryImage.get_height();

      if (width <= 0 || height <= 0) {
        throw new Error(`Invalid HEIC dimensions (${width}x${height}) for: ${filePath}`);
      }

      const rgba = new Uint8ClampedArray(width * height * 4);
      await new Promise<void>((resolveDisplay, rejectDisplay) => {
        primaryImage.display({ data: rgba, width, height }, (displayData) => {
          if (!displayData) {
            const detail = logs.length > 0 ? ` (${logs.join("; ")})` : "";
            rejectDisplay(new Error(`HEIF pixel decode failed for: ${filePath}${detail}`));
            return;
          }
          resolveDisplay();
        });
      });

      return {
        kind: "raw",
        buffer: Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength),
        width,
        height,
        channels: 4
      };
    } finally {
      for (const img of images) {
        img.free();
      }
      // `HeifDecoder` does not expose a `.free()` method and only releases its
      // native `heif_context` on a subsequent `decode()` call on the same
      // instance. Free it explicitly here to prevent WASM heap leaks across batches.
      if (decoder.decoder && typeof libheif.heif_context_free === "function") {
        libheif.heif_context_free(decoder.decoder);
        decoder.decoder = null;
      }
    }
  });
}

/**
 * Decodes a HEIC/HEIF file using native macOS `sips` when available, falling
 * back to `libheif-js` WASM on Linux/Windows (or if `sips` fails).
 */
export async function decodeHeic(
  filePath: string,
  platform: NodeJS.Platform = process.platform
): Promise<DecodedHeic> {
  if (platform === "darwin") {
    try {
      return await decodeHeicWithSips(filePath);
    } catch {
      return decodeHeicWithWasm(filePath);
    }
  }

  return decodeHeicWithWasm(filePath);
}
