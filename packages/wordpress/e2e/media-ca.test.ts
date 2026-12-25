import type { ContentAttestationSet } from "@originator-profile/model";
import {
  CaVerifier,
  CaVerifyFailed,
  verifyIntegrity,
} from "@originator-profile/verify";
import { expect } from "@wordpress/e2e-test-utils-playwright";
import { JSDOM } from "jsdom";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "./local-ca";

/** MP4 のボックス */
const box = (type: string, data: Buffer) => {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(8 + data.length);
  return Buffer.concat([size, Buffer.from(type, "latin1"), data]);
};

/** WordPress が MP4 として受け付ける最小のファイル (再生はできない) */
const mp4 = Buffer.concat([
  box("ftyp", Buffer.from("isom\0\0\u0002\0isommp42", "latin1")),
  box("mdat", randomBytes(1024)),
]);

test("記事の CA に加えて、画像と動画の単体の CA を検証できる", async ({
  page,
  baseURL,
  localCa,
}) => {
  const nonce = await (
    await page.request.get(
      `${baseURL}wp-admin/admin-ajax.php?action=rest-nonce`,
    )
  ).text();
  const create = async <T>(
    route: string,
    options: Parameters<typeof page.request.post>[1],
  ): Promise<T> => {
    const response = await page.request.post(
      `${baseURL}?rest_route=/wp/v2/${route}`,
      {
        ...options,
        headers: { "X-WP-Nonce": nonce, ...options?.headers },
      },
    );
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  };
  const upload = (name: string, type: string, data: Buffer) =>
    create<{ id: number; source_url: string; title: { raw: string } }>(
      "media",
      {
        headers: {
          "Content-Type": type,
          "Content-Disposition": `attachment; filename="${name}"`,
        },
        data,
      },
    );
  const image = await upload(
    "media-ca.webp",
    "image/webp",
    await readFile(
      path.resolve(import.meta.dirname, "../assets/ca-manager.webp"),
    ),
  );
  const video = await upload("media-ca.mp4", "video/mp4", mp4);
  const post = await create<{ link: string }>("posts", {
    data: {
      title: "media CA",
      content:
        `<!-- wp:image {"id":${image.id},"sizeSlug":"full"} --><figure class="wp-block-image size-full"><img src="${image.source_url}" alt="" class="wp-image-${image.id}"/></figure><!-- /wp:image -->` +
        `<!-- wp:video {"id":${video.id}} --><figure class="wp-block-video"><video controls src="${video.source_url}"></video></figure><!-- /wp:video -->`,
      status: "publish",
    },
  });

  await page.goto(post.link);
  const script = await page
    .locator('script[type="application/ca-set+json"]')
    .textContent();
  const cas: ContentAttestationSet = JSON.parse(script ?? "[]");
  expect(cas, localCa.errors.join("; ")).toEqual([
    { main: true, attestation: expect.any(String) },
    expect.any(String),
    expect.any(String),
  ]);

  const verify = (jwt: string, url: string, html: string) => {
    const document = new JSDOM(html, { url }).window.document;
    return CaVerifier(
      jwt,
      localCa.keys,
      localCa.issuer,
      new URL(url),
      (target) => verifyIntegrity(target, document),
    )();
  };
  const html = await page.content();
  const mediaCas = cas.filter((ca) => typeof ca === "string");
  const results = await Promise.all(
    mediaCas.map((jwt) => verify(jwt, page.url(), html)),
  );
  expect(results).toMatchObject([
    { doc: { credentialSubject: { type: "Image", name: image.title.raw } } },
    { doc: { credentialSubject: { type: "Video", name: video.title.raw } } },
  ]);

  // 画像や動画の無いページでは検証に失敗する.
  const withoutMedia = await Promise.all(
    mediaCas.map((jwt) => verify(jwt, page.url(), "<p>No media</p>")),
  );
  for (const result of withoutMedia)
    expect(result).toBeInstanceOf(CaVerifyFailed);
  expect(localCa.errors).toEqual([]);
});
