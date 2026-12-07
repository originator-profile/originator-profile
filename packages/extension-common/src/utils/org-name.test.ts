import type { WebMediaProfile } from "@originator-profile/model";
import { describe, expect, test } from "vitest";
import { orgNameOf } from "./org-name";

const wmp = (name: string) =>
  ({ credentialSubject: { name } }) as unknown as WebMediaProfile;

describe("orgNameOf", () => {
  test("全角英数記号を半角にする", () => {
    expect(orgNameOf(wmp("株式会社ＡＢＣ＆ＤＥＦ１２３"))).toBe(
      "株式会社ABC&DEF123",
    );
  });

  test("全角スペースを半角にする", () => {
    expect(orgNameOf(wmp("ＡＢＣ　Ｊａｐａｎ株式会社"))).toBe(
      "ABC Japan株式会社",
    );
  });

  test("和文はそのまま", () => {
    expect(orgNameOf(wmp("株式会社サンプル・メディアー"))).toBe(
      "株式会社サンプル・メディアー",
    );
  });
});
