import { describe, expect, test } from "vitest";
import { detailOf } from "./annotations";
import { organizationOf } from "./organization";
import { existencePa, membershipPa, originator } from "./test-fixtures";

const id = "dns:publisher.example";

const accreditation = {
  "@context": ["https://www.w3.org/ns/credentials/v2"],
  type: ["VerifiableCredential", "ProfileAnnotation"],
  issuer: "dns:registry.example",
  credentialSubject: {
    id,
    type: "IssuerAccreditation",
    annotation: { id: "urn:uuid:accreditation", name: "認定証" },
  },
};

const registry = ["dns:registry.example"];

const detail = (
  annotations: unknown[],
  { issuerName = "association", issuerAnnotations = [] as unknown[] } = {},
) => {
  const originators = [
    originator(id, { name: "publisher", annotations }),
    originator("dns:association.example", {
      name: issuerName,
      annotations: issuerAnnotations,
    }),
  ];
  const organization = organizationOf(id, originators);
  if (!organization) throw new Error("organization not found");
  return detailOf(organization, originators, registry);
};

describe("detailOf", () => {
  test("PA を発行者ごとにまとめ、OP に含まれる順序を保つ", () => {
    const { groups } = detail([
      membershipPa(id, "urn:uuid:first"),
      existencePa(id, "JP"),
      membershipPa(id, "urn:uuid:second"),
    ]);
    expect(
      groups.map(({ issuer, annotations }) => [
        issuer.id,
        annotations.map(({ type }) => type),
      ]),
    ).toEqual([["dns:association.example", ["Membership", "Membership"]]]);
  });

  test("PA 発行者の名前をその組織の WMP から得る", () => {
    const { groups } = detail([membershipPa(id, "urn:uuid:policy")]);
    expect(groups[0]?.issuer).toMatchObject({ name: "association" });
  });

  describe("PA 発行者の名前の正規化", () => {
    const issuerName = "＃ＯＰ　テスト協会";
    const issuerNameOf = (issuerAnnotations: unknown[]) =>
      detail([membershipPa(id, "urn:uuid:policy")], {
        issuerName,
        issuerAnnotations,
      }).groups[0]?.issuer.name;
    const accreditationOf = (issuer: string) => ({
      ...accreditation,
      issuer,
      credentialSubject: {
        ...accreditation.credentialSubject,
        id: "dns:association.example",
      },
    });

    test("レジストリが発行した認定証 PA を持つ発行者の名前は正規化する", () => {
      expect(issuerNameOf([accreditationOf("dns:registry.example")])).toBe(
        "#OP テスト協会",
      );
    });

    test("組織実在証 PA を持つ発行者の名前は正規化する", () => {
      expect(issuerNameOf([existencePa("dns:association.example", "JP")])).toBe(
        "#OP テスト協会",
      );
    });

    test("レジストリ以外が発行した認定証 PA では正規化しない", () => {
      expect(issuerNameOf([accreditationOf("dns:other.example")])).toBe(
        issuerName,
      );
    });
  });

  test("組織実在証 PA は含めない", () => {
    expect(detail([existencePa(id, "JP")]).groups).toEqual([]);
  });

  test("認定証 PA は含めない", () => {
    expect(detail([accreditation]).groups).toEqual([]);
  });

  describe("説明", () => {
    const describedPa = ({
      subject,
      policy,
    }: {
      subject?: string;
      policy?: string;
    }) => {
      const pa = membershipPa(id, "urn:uuid:policy");
      return {
        ...pa,
        credentialSubject: {
          ...pa.credentialSubject,
          ...(subject && { description: subject }),
          annotation: {
            ...pa.credentialSubject.annotation,
            ...(policy && { description: policy }),
          },
        },
      };
    };
    const descriptionOf = (pa: unknown) =>
      detail([pa]).groups[0]?.annotations[0]?.description;

    test("PA に説明がなければポリシーの説明を用いる", () => {
      expect(descriptionOf(describedPa({ policy: "ポリシーの説明" }))).toBe(
        "ポリシーの説明",
      );
    });

    test("PA の説明をポリシーの説明より優先する", () => {
      expect(
        descriptionOf(
          describedPa({ subject: "個別の説明", policy: "ポリシーの説明" }),
        ),
      ).toBe("個別の説明");
    });

    test("どちらにも説明がなければ説明はない", () => {
      expect(descriptionOf(describedPa({}))).toBeUndefined();
    });
  });
});
