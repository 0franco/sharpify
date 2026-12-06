import test from "node:test";
import assert from "node:assert/strict";
import { buildOutputPath, isHeicFile, normalizeSuffix, resolveBgSafeFormat, resolveOutputFormat, toSavedPercent } from "./core.js";

test("resolveOutputFormat keeps explicit format", () => {
  assert.equal(resolveOutputFormat("/tmp/example.png", "webp"), "webp");
});

test("resolveOutputFormat infers extension", () => {
  assert.equal(resolveOutputFormat("/tmp/example.avif", "original"), "avif");
  assert.equal(resolveOutputFormat("/tmp/example.bmp", "original"), "jpeg");
  assert.equal(resolveOutputFormat("/tmp/IMG_5876.HEIC", "original"), "jpeg");
  assert.equal(resolveOutputFormat("/tmp/photo.heif", "original"), "jpeg");
});

test("isHeicFile detects HEIC/HEIF extensions case-insensitively", () => {
  assert.equal(isHeicFile("/tmp/IMG_5876.HEIC"), true);
  assert.equal(isHeicFile("/tmp/photo.heic"), true);
  assert.equal(isHeicFile("/tmp/photo.heif"), true);
  assert.equal(isHeicFile("/tmp/camera.HIF"), true);
  assert.equal(isHeicFile("/tmp/photo.avif"), false);
  assert.equal(isHeicFile("/tmp/photo.jpg"), false);
});

test("resolveBgSafeFormat forces png for jpeg when removing background", () => {
  assert.equal(resolveBgSafeFormat("jpeg", true), "png");
});

test("resolveBgSafeFormat leaves alpha-capable formats unchanged", () => {
  assert.equal(resolveBgSafeFormat("png", true), "png");
  assert.equal(resolveBgSafeFormat("webp", true), "webp");
  assert.equal(resolveBgSafeFormat("avif", true), "avif");
});

test("resolveBgSafeFormat is a no-op when not removing background", () => {
  assert.equal(resolveBgSafeFormat("jpeg", false), "jpeg");
  assert.equal(resolveBgSafeFormat("png", false), "png");
});

test("normalizeSuffix falls back when blank", () => {
  assert.equal(normalizeSuffix(""), "-compressed");
  assert.equal(normalizeSuffix("  web  "), "web");
});

test("buildOutputPath increments duplicate names", () => {
  const existing = new Set<string>();
  const first = buildOutputPath("/tmp/photo.png", "/output", "-compressed", "png", existing);
  const second = buildOutputPath("/tmp/photo.png", "/output", "-compressed", "png", existing);

  assert.equal(first, "/output/photo-compressed.png");
  assert.equal(second, "/output/photo-compressed-2.png");
});

test("toSavedPercent returns reduction percentage", () => {
  assert.equal(toSavedPercent(1000, 750), 25);
  assert.equal(toSavedPercent(0, 300), 0);
});
