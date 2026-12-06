import { basename, extname, join, parse } from "node:path";

export type OutputFormat = "original" | "jpeg" | "png" | "webp" | "avif";

export interface BatchOptions {
  outputFormat: OutputFormat;
  quality?: number;
  pngCompressionLevel?: number;
  resize?: {
    width?: number;
    height?: number;
    fit: "inside" | "cover" | "contain";
  };
  metadata: "keep" | "strip";
  filenameSuffix: string;
  outputDirectory: string;
  removeBackground?: boolean;
}

const EXTENSION_TO_FORMAT: Record<string, Exclude<OutputFormat, "original">> = {
  ".avif": "avif",
  ".jpeg": "jpeg",
  ".jpg": "jpeg",
  ".png": "png",
  ".webp": "webp"
};

const HEIC_EXTENSIONS = new Set([".heic", ".heif", ".hif"]);

export function isHeicFile(inputPath: string): boolean {
  return HEIC_EXTENSIONS.has(extname(inputPath).toLowerCase());
}

export function resolveOutputFormat(inputPath: string, requested: OutputFormat): Exclude<OutputFormat, "original"> {
  if (requested !== "original") {
    return requested;
  }

  const extension = extname(inputPath).toLowerCase();
  return EXTENSION_TO_FORMAT[extension] ?? "jpeg";
}

// Background removal produces an alpha channel. JPEG cannot store alpha, so
// transparency would be flattened to a solid fill. When removal is on, force a
// transparency-capable format. This is the processor-side backstop for the UI
// auto-force behavior.
export function resolveBgSafeFormat(
  format: Exclude<OutputFormat, "original">,
  removeBackground: boolean
): Exclude<OutputFormat, "original"> {
  if (removeBackground && format === "jpeg") {
    return "png";
  }

  return format;
}

export function normalizeSuffix(suffix: string): string {
  const trimmed = suffix.trim();
  return trimmed.length === 0 ? "-compressed" : trimmed;
}

export function buildOutputPath(inputPath: string, outputDirectory: string, suffix: string, format: Exclude<OutputFormat, "original">, existingPaths: Set<string>): string {
  const parsed = parse(inputPath);
  const baseName = `${parsed.name}${normalizeSuffix(suffix)}`;
  const extension = format === "jpeg" ? ".jpg" : `.${format}`;

  let attempt = join(outputDirectory, `${baseName}${extension}`);
  let iteration = 2;

  while (existingPaths.has(attempt)) {
    attempt = join(outputDirectory, `${baseName}-${iteration}${extension}`);
    iteration += 1;
  }

  existingPaths.add(attempt);
  return attempt;
}

export function toSavedPercent(originalBytes: number, outputBytes: number): number {
  if (originalBytes <= 0) {
    return 0;
  }

  return ((originalBytes - outputBytes) / originalBytes) * 100;
}

export function displayName(inputPath: string): string {
  return basename(inputPath);
}
