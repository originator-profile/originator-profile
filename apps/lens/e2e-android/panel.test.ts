import { expect } from "@playwright/test";
import { adb, screenshot, tap, waitFor } from "./adb";
import { test } from "./firefox";

test("OPLENS の画面と、閉じた後の強調", async ({ goto }) => {
  await goto("http://localhost:8080/examples/mixed");

  await tap(/^More options$/);
  await tap(/^Extensions$/);
  await tap(/OPLENS/);
  await waitFor(/^提供者：/);
  expect.soft(await screenshot()).toMatchSnapshot("panel.png");

  await tap(/^提供者：/);
  await waitFor(/^公式サイト/);
  adb("shell", "input", "keyevent", "KEYCODE_BACK");
  await waitFor(/^これは広告コンテンツです/);
  expect.soft(await screenshot()).toMatchSnapshot("highlight.png");
});
