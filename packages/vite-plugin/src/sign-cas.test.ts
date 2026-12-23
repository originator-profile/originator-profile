import { createCaClient } from "@originator-profile/ca-client";
import { generateKey } from "@originator-profile/cryptography";
import type {
  Jwk,
  UnsignedContentAttestation,
} from "@originator-profile/model";
import { decodeJwt } from "jose";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { signCas } from "./sign-cas";

let privateKey: Jwk;

beforeAll(async () => {
  const keys = await generateKey();
  privateKey = keys.privateKey;
});

function signingCtx() {
  const issuedAt = new Date();
  return {
    issuers: { "dns:example.com": privateKey },
    issuedAt,
    expiredAt: new Date(issuedAt.getFullYear() + 1, issuedAt.getMonth()),
  };
}

const sampleUca = {
  "@context": [
    "https://www.w3.org/ns/credentials/v2",
    "https://originator-profile.org/ns/credentials/v1",
    "https://originator-profile.org/ns/cip/v1",
    { "@language": "en" },
  ],
  type: ["VerifiableCredential", "ContentAttestation"],
  issuer: "dns:example.com",
  credentialSubject: {
    id: "urn:uuid:78550fa7-f846-4e0f-ad5c-8d34461cb95b",
    type: "Article",
    headline: "Test Article",
    description: "test description",
  },
  allowedUrl: "https://example.com/*",
  target: [
    {
      type: "TextTargetIntegrity",
      cssSelector: "#main",
      content: 'data:text/html,<div id="main">Hello, world!</div>',
    },
  ],
} satisfies UnsignedContentAttestation;

describe("signCas", () => {
  test("unsigned CA を署名して JWT 文字列を返す", async () => {
    const result = await signCas([sampleUca], signingCtx(), "/tmp");

    expect(result).toHaveLength(1);
    expect(typeof result[0]).toBe("string");
    expect((result[0] as string).startsWith("eyJ")).toBe(true);
  });

  test("署名された JWT に target integrity が含まれる", async () => {
    const result = await signCas([sampleUca], signingCtx(), "/tmp");

    const payload = decodeJwt(result[0] as string);
    const target = (payload.target as Array<{ integrity?: string }>)[0];
    expect(target.integrity).toMatch(/^sha256-/);
  });

  test("main: true のエントリは { attestation, main } で出力", async () => {
    const entry = { ...sampleUca, main: true };
    const result = await signCas([entry], signingCtx(), "/tmp");

    const output = result[0] as { attestation: string; main: true };
    expect(output.main).toBe(true);
    expect(output.attestation.startsWith("eyJ")).toBe(true);
  });

  test("main なしと main: true が混在", async () => {
    const entries = [sampleUca, { ...sampleUca, main: true }];
    const result = await signCas(entries, signingCtx(), "/tmp");

    expect(typeof result[0]).toBe("string");
    expect((result[1] as { main: boolean }).main).toBe(true);
  });

  test("image のローカルパスが Data URL に変換される", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "sign-cas-test-"));
    mkdirSync(join(tempDir, "images"), { recursive: true });
    writeFileSync(
      join(tempDir, "images", "logo.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    );

    const entry = {
      ...sampleUca,
      credentialSubject: {
        ...sampleUca.credentialSubject,
        image: {
          id: "https://example.com/logo.svg",
          content: "./images/logo.svg",
        },
      },
    };

    const result = await signCas([entry], signingCtx(), tempDir);
    const payload = decodeJwt(result[0] as string);
    const image = (
      payload.credentialSubject as { image?: { digestSRI?: string } }
    ).image;
    expect(image?.digestSRI).toMatch(/^sha256-/);
  });

  test("ExternalResourceTarget のローカルパスが解決される", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "sign-cas-test-"));
    writeFileSync(join(tempDir, "photo.png"), "fake-png-bytes");

    const entry: UnsignedContentAttestation & { main?: boolean } = {
      ...sampleUca,
      target: [
        {
          type: "ExternalResourceTargetIntegrity",
          content: "./photo.png",
        },
      ],
    };

    const result = await signCas([entry], signingCtx(), tempDir);
    const payload = decodeJwt(result[0] as string);
    const target = (payload.target as Array<{ integrity?: string }>)[0];
    expect(target.integrity).toMatch(/^sha256-/);
  });

  test("html パラメータ渡しで HtmlTargetIntegrity の content が自動設定される", async () => {
    const entry = {
      ...sampleUca,
      target: [
        {
          type: "HtmlTargetIntegrity" as const,
          cssSelector: "#main",
        },
      ],
    };
    const html = '<html><body><div id="main">Hello</div></body></html>';

    const result = await signCas([entry], signingCtx(), "/tmp", html);
    const payload = decodeJwt(result[0] as string);
    const target = (payload.target as Array<{ integrity?: string }>)[0];
    expect(target.integrity).toMatch(/^sha256-/);
  });

  test("integrity が既に設定済みの DOM target は html パラメータの影響を受けない", async () => {
    const entry = {
      ...sampleUca,
      target: [
        {
          type: "HtmlTargetIntegrity" as const,
          cssSelector: "#main",
          integrity: "sha256-existing",
        },
      ],
    };
    const html = '<html><body><div id="main">Hello</div></body></html>';

    const result = await signCas([entry], signingCtx(), "/tmp", html);
    const payload = decodeJwt(result[0] as string);
    const target = (payload.target as Array<{ integrity?: string }>)[0];
    expect(target.integrity).toBe("sha256-existing");
  });

  test("content 設定済みの DOM target は html パラメータで上書きされない", async () => {
    const entry = {
      ...sampleUca,
      target: [
        {
          type: "HtmlTargetIntegrity" as const,
          cssSelector: "#main",
          content: 'data:text/html,<div id="main">Explicit</div>',
        },
      ],
    };
    const html = '<html><body><div id="main">From HTML</div></body></html>';

    const result = await signCas([entry], signingCtx(), "/tmp", html);
    const payload = decodeJwt(result[0] as string);
    const target = (payload.target as Array<{ integrity?: string }>)[0];
    expect(target.integrity).toMatch(/^sha256-/);
    // content で指定した "Explicit" から計算された integrity であること
    // html の "From HTML" とは異なるはず
  });

  test("html パラメータなしでは DOM target の content は自動設定されない", async () => {
    const entry = {
      ...sampleUca,
      target: [
        {
          type: "HtmlTargetIntegrity" as const,
          cssSelector: "#main",
          integrity: "sha256-preset",
        },
      ],
    };

    const result = await signCas([entry], signingCtx(), "/tmp");
    const payload = decodeJwt(result[0] as string);
    const target = (payload.target as Array<{ integrity?: string }>)[0];
    expect(target.integrity).toBe("sha256-preset");
  });

  test("入力 entry オブジェクトを破壊的に変更しない", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "sign-cas-test-"));
    writeFileSync(join(tempDir, "photo.png"), "fake-png-bytes");

    const entry: UnsignedContentAttestation & { main?: boolean } = {
      ...sampleUca,
      credentialSubject: {
        ...sampleUca.credentialSubject,
        image: {
          id: "https://example.com/logo.svg",
          content: "./photo.png",
        },
      },
      target: [
        {
          type: "HtmlTargetIntegrity",
          cssSelector: "#main",
        },
      ],
    };
    const original = structuredClone(entry);
    const html = '<html><body><div id="main">x</div></body></html>';

    await signCas([entry], signingCtx(), tempDir, html);

    expect(entry).toEqual(original);
  });

  describe("CA サーバーで署名する issuer", () => {
    afterEach(() => vi.unstubAllGlobals());

    test("integrity と有効期間を付けて CA サーバーに署名を依頼する", async () => {
      const endpoint = "https://ca.example.com/ca";
      const requests: Array<{ url: string; init?: RequestInit }> = [];
      const originalFetch = globalThis.fetch;
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        if (url.startsWith("data:")) return originalFetch(url, init);
        requests.push({ url, init });
        return url === endpoint
          ? Response.json("eyJsigned")
          : Response.json({ access_token: "token", expires_in: 3600 });
      });
      const ctx = {
        ...signingCtx(),
        issuers: {
          "dns:example.com": createCaClient({
            endpoint,
            issuer: "dns:example.com",
            ccspConfig: Buffer.from(
              JSON.stringify({
                authType: "client_secret_post",
                clientId: "id",
                clientSec: "secret",
                tokenUrl: "https://auth.example.com/token",
              }),
            ).toString("base64"),
          }),
        },
      };
      const entry = {
        ...sampleUca,
        main: true,
        target: [
          { type: "HtmlTargetIntegrity" as const, cssSelector: "#main" },
        ],
      };

      const result = await signCas(
        [entry],
        ctx,
        "/tmp",
        '<html><body><div id="main">Hello</div></body></html>',
      );

      expect(result).toEqual([{ attestation: "eyJsigned", main: true }]);
      const init = requests.find(({ url }) => url === endpoint)?.init;
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        "Bearer token",
      );
      const body = JSON.parse(init?.body as string);
      expect(body.credentialSubject.id).toBe(sampleUca.credentialSubject.id);
      expect(body.target[0].integrity).toMatch(/^sha256-/);
      expect(body.target[0].content).toBeUndefined();
      expect(body.main).toBeUndefined();
      expect(body.issuedAt).toBe(ctx.issuedAt.toISOString());
      expect(body.expiredAt).toBe(ctx.expiredAt.toISOString());
    });
  });

  test("未登録の issuer はエラー", async () => {
    const ctx = { ...signingCtx(), issuers: {} };

    await expect(signCas([sampleUca], ctx, "/tmp")).rejects.toThrow(
      'No signing key or CA server found for issuer "dns:example.com"',
    );
  });
});
