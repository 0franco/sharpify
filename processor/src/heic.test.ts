import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { decodeHeic, decodeHeicWithSips, decodeHeicWithWasm } from "./heic.js";

// Real 1267-byte Apple ImageIO HEVC .heic fixture:
// 32x16 physical pixels (red left, blue right) with irot + EXIF orientation 6
// (so upright dimensions are 16x32: red top half, blue bottom half) and EXIF
// Make="Apple", Model="TestHEIC".
const SAMPLE_HEIC_BASE64 =
  "AAAAJGZ0eXBoZWljAAAAAG1pZjFNaVBybWlhZk1pSEJoZWljAAADnG1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAADnBpdG0AAAAAAAEAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABodmMxAAAAABVpbmZlAgAAAQACAABFeGlmAAAAABppcmVmAAAAAAAAAA5jZHNjAAIAAQABAAACv2lwcnAAAAKeaXBjbwAAAexjb2xycHJvZgAAAeBsY21zBCAAAG1udHJSR0IgWFlaIAfiAAMAFAAJAA4AHWFjc3BNU0ZUAAAAAHNhd3NjdHJsAAAAAAAAAAAAAAAAAAD21gABAAAAANMtaGFuZHnpv1ZaPgG2gyOFVUb3T6oAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACmRlc2MAAAD8AAAAJGNwcnQAAAEgAAAAInd0cHQAAAFEAAAAFGNoYWQAAAFYAAAALHJYWVoAAAGEAAAAFGdYWVoAAAGYAAAAFGJYWVoAAAGsAAAAFHJUUkMAAAHAAAAAIGdUUkMAAAHAAAAAIGJUUkMAAAHAAAAAIG1sdWMAAAAAAAAAAQAAAAxlblVTAAAACAAAABwAcwBSAEcAQm1sdWMAAAAAAAAAAQAAAAxlblVTAAAABgAAABwAQwBDADAAAFhZWiAAAAAAAAD21gABAAAAANMtc2YzMgAAAAAAAQw/AAAF3f//8yYAAAeQAAD9kv//+6H///2iAAAD3AAAwHFYWVogAAAAAAAAb6AAADjyAAADj1hZWiAAAAAAAABilgAAt4kAABjaWFlaIAAAAAAAACSgAAAPhQAAtsRwYXJhAAAAAAADAAAAAmZpAADypwAADVkAABPQAAAKWwAAAAxjbGxpAMsAQAAAABRpc3BlAAAAAAAAACAAAAAQAAAACWlyb3QDAAAAEHBpeGkAAAAAAwgICAAAAHFodmNDAQNwAAAAsAAAAAAAHvAA/P34+AAACwOgAAEAF0ABDAH//wNwAAADALAAAAMAAAMAHnAkoQABACNCAQEDcAAAAwCwAAADAAADAB6gFCBBwIMM4h7kWVTcCAgYAqIAAQAJRAHAYXLIRFNkAAAAGWlwbWEAAAAAAAAAAQABBoECAwWGhAAAACxpbG9jAAAAAEQAAAIAAQAAAAEAAASqAAAASQACAAAAAQAAA9AAAADaAAAAAW1kYXQAAAAAAAABMwAAAAZFeGlmAABNTQAqAAAACAAHAQ8AAgAAAAYAAABiARAAAgAAAAkAAABoARIAAwAAAAEABgAAARoABQAAAAEAAAByARsABQAAAAEAAAB6ASgAAwAAAAEAAgAAh2kABAAAAAEAAACCAAAAAEFwcGxlAFRlc3RIRUlDAAAAAAB/AAAABQAAAH8AAAAFAAaQAAAHAAAABDAyMTCRAQAHAAAABAECAwCgAAAHAAAABDAxMDCgAQADAAAAAf//AACgAgAEAAAAAQAAACCgAwAEAAAAAQAAABAAAAAAAAAARSgBr6NzKrT/+6G//ss7LtpOV/pz33kW3/yQKzr/9mJD+ySX91fnZ3/f98syqX/Ut9fviy+9jF9B6RQ6kfYX8DNJGLRrKA==";

async function withSampleHeic<T>(fn: (heicPath: string, workDir: string) => Promise<T>): Promise<T> {
  const workDir = await mkdtemp(join(tmpdir(), "sharpify-heic-unit-"));
  const heicPath = join(workDir, "IMG_5876.HEIC");
  await writeFile(heicPath, Buffer.from(SAMPLE_HEIC_BASE64, "base64"));

  try {
    return await fn(heicPath, workDir);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

interface CliProgressEvent {
  filePath: string;
  status: string;
  error?: string;
  result?: {
    outputPath: string;
    width: number;
    height: number;
  };
}

async function runCliBatch(request: object, cwd?: string): Promise<CliProgressEvent[]> {
  const distDir = dirname(fileURLToPath(import.meta.url));
  const cliPath = join(distDir, "cli.js");

  const stdout = await new Promise<string>((resolveOut, rejectOut) => {
    const child = spawn(process.execPath, [cliPath], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"]
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      err += chunk.toString();
    });
    child.on("error", rejectOut);
    child.on("close", (code) => {
      if (code !== 0) {
        rejectOut(new Error(`CLI exited with ${code}: ${err}`));
        return;
      }
      resolveOut(out);
    });
    child.stdin.end(JSON.stringify(request));
  });

  // Every single stdout line must be valid NDJSON (no stray library logs).
  return stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as CliProgressEvent);
}

test("decodeHeicWithWasm decodes real HEIC to upright RGBA pixels", async () => {
  await withSampleHeic(async (heicPath) => {
    const decoded = await decodeHeicWithWasm(heicPath);
    assert.equal(decoded.kind, "raw");
    assert.equal(decoded.width, 16);
    assert.equal(decoded.height, 32);
    assert.equal(decoded.channels, 4);
    assert.equal(decoded.buffer.length, 16 * 32 * 4);

    // Top-left pixel should be red-ish (rotated 90deg CW from left half)
    assert.ok(decoded.buffer[0] > 180, `Expected red channel > 180, got ${decoded.buffer[0]}`);
    assert.ok(decoded.buffer[2] < 80, `Expected blue channel < 80, got ${decoded.buffer[2]}`);

    // Bottom-right pixel should be blue-ish (rotated 90deg CW from right half)
    const lastOffset = (16 * 32 - 1) * 4;
    assert.ok(decoded.buffer[lastOffset] < 80, `Expected red channel < 80, got ${decoded.buffer[lastOffset]}`);
    assert.ok(decoded.buffer[lastOffset + 2] > 180, `Expected blue channel > 180, got ${decoded.buffer[lastOffset + 2]}`);

    // Verify raw RGBA output encodes cleanly to JPEG, PNG, and WebP via sharp.
    const rawOptions = { width: decoded.width, height: decoded.height, channels: decoded.channels } as const;
    for (const format of ["jpeg", "png", "webp"] as const) {
      const encoded: Buffer = await sharp(decoded.buffer, { raw: rawOptions }).toFormat(format).toBuffer();
      const meta = await sharp(encoded).metadata();
      assert.equal(meta.width, 16);
      assert.equal(meta.height, 32);
    }
  });
});

test("decodeHeic uses WASM path when platform is linux", async () => {
  await withSampleHeic(async (heicPath) => {
    const decoded = await decodeHeic(heicPath, "linux");
    assert.equal(decoded.kind, "raw");
    assert.equal(decoded.width, 16);
    assert.equal(decoded.height, 32);
  });
});

test("decodeHeicWithSips decodes HEIC on macOS with orientation & EXIF preserved", { skip: process.platform !== "darwin" }, async () => {
  await withSampleHeic(async (heicPath) => {
    const decoded = await decodeHeicWithSips(heicPath);
    assert.equal(decoded.kind, "encoded");

    const rotatedJpeg = await sharp(decoded.buffer).rotate().withMetadata().jpeg().toBuffer();
    const meta = await sharp(rotatedJpeg).metadata();
    assert.equal(meta.width, 16);
    assert.equal(meta.height, 32);
    assert.ok(meta.exif && meta.exif.toString("latin1").includes("Apple"), "Expected EXIF Make=Apple to be preserved");
  });
});

test("decodeHeicWithWasm rejects invalid HEIC files cleanly without writing to stdout", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "sharpify-heic-bad-"));
  const badPath = join(workDir, "corrupt.heic");
  await writeFile(badPath, Buffer.from("not a real heic file"));

  const stdoutChunks: string[] = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;

  try {
    await assert.rejects(() => decodeHeicWithWasm(badPath), /No decodable image found.*Could not parse HEIF/i);
  } finally {
    process.stdout.write = origWrite;
    await rm(workDir, { recursive: true, force: true });
  }

  assert.equal(stdoutChunks.length, 0, `Expected zero stdout writes, got: ${JSON.stringify(stdoutChunks)}`);
});

test("CLI end-to-end converts .HEIC to JPEG and WebP with upright dimensions", async () => {
  await withSampleHeic(async (heicPath, workDir) => {
    const jpegEvents = await runCliBatch(
      {
        jobId: "test-heic-jpeg",
        files: [heicPath],
        options: {
          outputFormat: "original",
          quality: 82,
          metadata: "keep",
          filenameSuffix: "-compressed",
          outputDirectory: join(workDir, "out-jpeg"),
          removeBackground: false
        }
      },
      tmpdir()
    );

    const jpegDone = jpegEvents.find((e) => e.status === "done");
    assert.ok(jpegDone?.result, `Expected done event, got: ${JSON.stringify(jpegEvents)}`);
    assert.ok(jpegDone.result.outputPath.endsWith("IMG_5876-compressed.jpg"));
    assert.equal(jpegDone.result.width, 16);
    assert.equal(jpegDone.result.height, 32);

    const jpegMeta = await sharp(jpegDone.result.outputPath).metadata();
    assert.equal(jpegMeta.format, "jpeg");
    assert.equal(jpegMeta.width, 16);
    assert.equal(jpegMeta.height, 32);

    const webpEvents = await runCliBatch(
      {
        jobId: "test-heic-webp",
        files: [heicPath],
        options: {
          outputFormat: "webp",
          quality: 80,
          metadata: "strip",
          filenameSuffix: "-web",
          outputDirectory: join(workDir, "out-webp"),
          removeBackground: false
        }
      },
      tmpdir()
    );

    const webpDone = webpEvents.find((e) => e.status === "done");
    assert.ok(webpDone?.result);
    assert.ok(webpDone.result.outputPath.endsWith("IMG_5876-web.webp"));
    const webpMeta = await sharp(webpDone.result.outputPath).metadata();
    assert.equal(webpMeta.format, "webp");
    assert.equal(webpMeta.width, 16);
    assert.equal(webpMeta.height, 32);
  });
});

test("CLI keeps NDJSON stdout clean when a corrupt .HEIC precedes a valid .HEIC", async () => {
  await withSampleHeic(async (validHeicPath, workDir) => {
    const corruptHeicPath = join(workDir, "broken.heic");
    await writeFile(corruptHeicPath, Buffer.from("not valid heic bytes"));

    const events = await runCliBatch(
      {
        jobId: "test-mixed-batch",
        files: [corruptHeicPath, validHeicPath],
        options: {
          outputFormat: "jpeg",
          quality: 82,
          metadata: "strip",
          filenameSuffix: "-compressed",
          outputDirectory: join(workDir, "out-mixed"),
          removeBackground: false
        }
      },
      tmpdir()
    );

    const failed = events.find((e) => e.filePath === corruptHeicPath && e.status === "failed");
    const done = events.find((e) => e.filePath === validHeicPath && e.status === "done");
    assert.ok(failed?.error, `Expected failed event for corrupt HEIC, got: ${JSON.stringify(events)}`);
    assert.ok(done?.result, `Expected valid HEIC to still succeed, got: ${JSON.stringify(events)}`);
    assert.equal(done.result.width, 16);
    assert.equal(done.result.height, 32);
  });
});
