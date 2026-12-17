import type { WebMediaProfile } from "@originator-profile/model";
import type { Certificate } from "@originator-profile/verify";
import { describe, expect, test } from "vitest";
import {
  hasJpExistenceCertificate,
  hasMissingCharacter,
  hasRegistryAccreditation,
  normalizeJpCorporateText,
  orgNameOf,
  profileAnnotatorNameOf,
} from "./org-name";

// NOTE: 実在する法人と重ならないよう、商号に使えない符号 `＃` と実在しない地名を使う

describe("normalizeJpCorporateText", () => {
  test("全角英数記号と全角スペースを半角にする", () => {
    expect(
      normalizeJpCorporateText("株式会社＃ＯＰテスト＆Ｄｅｖ．　１２３"),
    ).toBe("株式会社#OPテスト&Dev. 123");
  });

  test("ハイフンとアポストロフィの変種を半角にする", () => {
    expect(normalizeJpCorporateText("＃Ｋ’ｓ‐Ｌａｂ‘ｓ′")).toBe("#K's-Lab's'");
  });

  test("英数字に挟まれた ― と ─ を - にする", () => {
    expect(
      normalizeJpCorporateText(
        "架空県テスト市１丁目２－３―４０５　＃ＯＰビル２Ｆ",
      ),
    ).toBe("架空県テスト市1丁目2-3-405 #OPビル2F");
    expect(normalizeJpCorporateText("架空県テスト市７番２─７０５号")).toBe(
      "架空県テスト市7番2-705号",
    );
  });

  test("長音の代わりの ― はそのまま", () => {
    expect(normalizeJpCorporateText("＃ダミ―協同組合")).toBe("#ダミ―協同組合");
  });

  test("CJK 互換漢字と和文の符号はそのまま", () => {
    // NOTE: 互換漢字は統合漢字と見分けにくく、エディタの NFC で失われうるため符号位置で書く
    const sha = String.fromCharCode(0xfa4c);
    const kami = String.fromCharCode(0xfa19);
    expect(
      normalizeJpCorporateText(`一般${sha}団法人＃テスト${kami}殿・ワークス`),
    ).toBe(`一般${sha}団法人#テスト${kami}殿・ワークス`);
  });

  test("欠けた文字の印 ＿ はそのまま", () => {
    expect(normalizeJpCorporateText("＃テスト＿商会")).toBe("#テスト＿商会");
  });
});

describe("hasMissingCharacter", () => {
  test("＿ を含めば true", () => {
    expect(hasMissingCharacter("#テスト＿商会")).toBe(true);
  });

  test("半角の _ は欠けた文字ではない", () => {
    expect(hasMissingCharacter("#テスト_商会")).toBe(false);
  });
});

const existence = {
  credentialSubject: { type: "JP-OrganizationExistenceCertificate" },
};
const membership = { credentialSubject: { type: "Membership" } };

describe("hasJpExistenceCertificate", () => {
  test("日本の組織実在証があれば true", () => {
    expect(hasJpExistenceCertificate([null, membership, existence])).toBe(true);
  });

  test("他の種類の PA だけなら false", () => {
    expect(hasJpExistenceCertificate([membership])).toBe(false);
  });

  test("PA がなければ false", () => {
    expect(hasJpExistenceCertificate(undefined)).toBe(false);
  });
});

describe("orgNameOf", () => {
  const wmp = {
    credentialSubject: { name: "株式会社＃ＯＰテスト" },
  } as unknown as WebMediaProfile;

  test("日本の組織実在証を持つ発信者の組織名は正規化する", () => {
    expect(orgNameOf(wmp, [existence])).toBe("株式会社#OPテスト");
  });

  test("日本の組織実在証を持たない発信者の組織名はそのまま", () => {
    expect(orgNameOf(wmp, [membership])).toBe("株式会社＃ＯＰテスト");
    expect(orgNameOf(wmp, undefined)).toBe("株式会社＃ＯＰテスト");
  });
});

const registry = ["dns:registry.example"];
const issued = (type: string, issuer: string) =>
  ({ issuer, credentialSubject: { type } }) as unknown as Certificate;

describe("hasRegistryAccreditation", () => {
  test("レジストリが発行した認定証 PA があれば true", () => {
    expect(
      hasRegistryAccreditation(
        [null, issued("IssuerAccreditation", "dns:registry.example")],
        registry,
      ),
    ).toBe(true);
  });

  test("旧名称の登録証 PA も認定証 PA として扱う", () => {
    expect(
      hasRegistryAccreditation(
        [issued("ProfileAnnotationIssuerRegistration", "dns:registry.example")],
        registry,
      ),
    ).toBe(true);
  });

  test("レジストリ以外が発行した認定証 PA なら false", () => {
    expect(
      hasRegistryAccreditation(
        [issued("IssuerAccreditation", "dns:other.example")],
        registry,
      ),
    ).toBe(false);
  });

  test("レジストリが発行した認定証 PA 以外の PA なら false", () => {
    expect(
      hasRegistryAccreditation(
        [issued("Membership", "dns:registry.example")],
        registry,
      ),
    ).toBe(false);
  });
});

describe("profileAnnotatorNameOf", () => {
  const wmp = {
    credentialSubject: { name: "＃ＯＰ　テスト協会" },
  } as unknown as WebMediaProfile;

  test("レジストリが認定した PA 発行者の組織名は正規化する", () => {
    expect(
      profileAnnotatorNameOf(
        wmp,
        [issued("IssuerAccreditation", "dns:registry.example")],
        registry,
      ),
    ).toBe("#OP テスト協会");
  });

  test("日本の組織実在証を持つ PA 発行者の組織名は正規化する", () => {
    expect(
      profileAnnotatorNameOf(
        wmp,
        [issued("JP-OrganizationExistenceCertificate", "dns:pa.example")],
        registry,
      ),
    ).toBe("#OP テスト協会");
  });

  test("どちらも持たない PA 発行者の組織名はそのまま", () => {
    expect(
      profileAnnotatorNameOf(
        wmp,
        [issued("IssuerAccreditation", "dns:other.example")],
        registry,
      ),
    ).toBe("＃ＯＰ　テスト協会");
  });
});

describe("orgNameOf と認定証 PA", () => {
  test("PA 発行者以外の組織名は、認定証 PA があっても正規化しない", () => {
    const wmp = {
      credentialSubject: { name: "＃ＯＰ　テスト協会" },
    } as unknown as WebMediaProfile;
    expect(
      orgNameOf(wmp, [issued("IssuerAccreditation", "dns:registry.example")]),
    ).toBe("＃ＯＰ　テスト協会");
  });
});
