import { expect, test } from "vitest";
import { imageOf } from "./image.ts";

test("imageOf: id だけの画像を、同じ参照のまま返す", () => {
  const image = { id: "https://example.com/og.png" };
  expect(imageOf({ image })).toBe(image);
});

test("imageOf: content 付きの RawImage を、同じ参照のまま返す", () => {
  const image = { id: "https://example.com/og.png", content: "dist/og.png" };
  expect(imageOf({ image })).toBe(image);
});

test("imageOf: image が無い、id が URL でない、または文字列なら undefined", () => {
  expect(imageOf({})).toBeUndefined();
  expect(imageOf({ image: { id: "not a url" } })).toBeUndefined();
  expect(imageOf({ image: "https://example.com/og.png" })).toBeUndefined();
});
