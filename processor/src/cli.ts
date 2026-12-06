import { mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import process from "node:process";
import sharp, { type Sharp } from "sharp";
import { buildOutputPath, isHeicFile, resolveBgSafeFormat, resolveOutputFormat, toSavedPercent, type BatchOptions } from "./core.js";
import { decodeHeic, type DecodedHeic } from "./heic.js";
import { imglyPublicPath } from "./imgly.js";

interface BatchJobRequest {
  jobId: string;
  files: string[];
  options: BatchOptions;
}

interface ProgressEvent {
  jobId: string;
  filePath: string;
  status: "queued" | "processing" | "done" | "failed" | "cancelled";
  progressIndex: number;
  totalFiles: number;
  result?: {
    inputPath: string;
    outputPath: string;
    originalBytes: number;
    outputBytes: number;
    savedBytes: number;
    savedPercent: number;
    durationMs: number;
    width?: number;
    height?: number;
  };
  error?: string;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function emit(event: ProgressEvent) {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

// `stdout` is strictly reserved for NDJSON progress events parsed by the Rust
// shell (`parse_stdout`). Route any accidental `console.log` from dependencies
// to `stderr` so stray output can never abort a batch.
console.log = (...args: unknown[]) => {
  console.error(...args);
};

async function removeImageBackground(source: string | Blob): Promise<Buffer> {
  const { removeBackground } = await import("@imgly/background-removal-node");
  const blob = await removeBackground(source, { publicPath: imglyPublicPath() });
  return Buffer.from(await blob.arrayBuffer());
}

function sharpFromDecodedHeic(decoded: DecodedHeic): Sharp {
  if (decoded.kind === "raw") {
    return sharp(decoded.buffer, {
      raw: {
        width: decoded.width,
        height: decoded.height,
        channels: decoded.channels
      }
    });
  }

  return sharp(decoded.buffer, { animated: false, failOn: "warning" }).rotate();
}

async function createInitialPipeline(filePath: string, removeBg: boolean): Promise<Sharp> {
  if (isHeicFile(filePath)) {
    const decoded = await decodeHeic(filePath);
    if (removeBg) {
      // Background removal expects an upright encoded image (PNG/JPEG/WebP).
      const orientedPng = await sharpFromDecodedHeic(decoded).png().toBuffer();
      const bgRemoved = await removeImageBackground(
        new Blob([new Uint8Array(orientedPng)], { type: "image/png" })
      );
      return sharp(bgRemoved, { animated: false, failOn: "warning" });
    }
    return sharpFromDecodedHeic(decoded);
  }

  // Background removal runs first and yields a PNG buffer with alpha; the rest of
  // the pipeline (resize/metadata/format/quality) operates on that buffer.
  const pipelineSource: string | Buffer = removeBg ? await removeImageBackground(filePath) : filePath;
  return sharp(pipelineSource, { animated: false, failOn: "warning" });
}

async function processFile(filePath: string, options: BatchOptions, existingOutputs: Set<string>) {
  const removeBg = options.removeBackground === true;
  const format = resolveBgSafeFormat(resolveOutputFormat(filePath, options.outputFormat), removeBg);
  const outputPath = buildOutputPath(filePath, options.outputDirectory, options.filenameSuffix, format, existingOutputs);

  await mkdir(dirname(outputPath), { recursive: true });

  const inputStat = await stat(filePath);
  const startedAt = Date.now();

  let pipeline = await createInitialPipeline(filePath, removeBg);

  if (options.resize?.width || options.resize?.height) {
    pipeline = pipeline.resize({
      width: options.resize.width,
      height: options.resize.height,
      fit: options.resize.fit,
      withoutEnlargement: true
    });
  }

  if (options.metadata === "keep") {
    pipeline = pipeline.withMetadata();
  }

  switch (format) {
    case "jpeg":
      pipeline = pipeline.jpeg({
        quality: options.quality ?? 82,
        mozjpeg: true
      });
      break;
    case "png":
      pipeline = pipeline.png({
        compressionLevel: options.pngCompressionLevel ?? 9,
        effort: 8
      });
      break;
    case "webp":
      pipeline = pipeline.webp({
        quality: options.quality ?? 82,
        effort: 5
      });
      break;
    case "avif":
      pipeline = pipeline.avif({
        quality: options.quality ?? 62,
        effort: 5
      });
      break;
  }

  const info = await pipeline.toFile(outputPath);
  const outputStat = await stat(outputPath);

  return {
    inputPath: filePath,
    outputPath,
    originalBytes: inputStat.size,
    outputBytes: outputStat.size,
    savedBytes: Math.max(0, inputStat.size - outputStat.size),
    savedPercent: toSavedPercent(inputStat.size, outputStat.size),
    durationMs: Date.now() - startedAt,
    width: info.width,
    height: info.height
  };
}

async function main() {
  const raw = await readStdin();
  const request = JSON.parse(raw) as BatchJobRequest;
  const existingOutputs = new Set<string>();

  for (const [index, filePath] of request.files.entries()) {
    emit({
      jobId: request.jobId,
      filePath,
      status: "processing",
      progressIndex: index,
      totalFiles: request.files.length
    });

    try {
      const result = await processFile(filePath, request.options, existingOutputs);
      emit({
        jobId: request.jobId,
        filePath,
        status: "done",
        progressIndex: index,
        totalFiles: request.files.length,
        result
      });
    } catch (error) {
      emit({
        jobId: request.jobId,
        filePath,
        status: "failed",
        progressIndex: index,
        totalFiles: request.files.length,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
}

void main().catch((error) => {
  process.stderr.write(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
