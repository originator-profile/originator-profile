import { expect, test } from "vitest";
import { logoSizeOf } from "./logo-data";

test.each([
  ["横長", [1280, 640], [128, 64]],
  ["縦長", [100, 1000], [13, 128]],
  ["上限より小さければ拡大しない", [60, 40], [60, 40]],
  ["大きさの指定がない SVG", [0, 0], [128, 128]],
  ["極端に細長くても 0 にならない", [10000, 1], [128, 1]],
] as const)("%s", (_, [w, h], [width, height]) => {
  expect(logoSizeOf(w, h)).toEqual({ width, height });
});
