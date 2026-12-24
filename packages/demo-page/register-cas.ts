/**
 * HTML に埋め込んだ未署名 CA を CA サーバーに登録し、採番された CA ID を書き込む
 *
 * CA サーバーは未登録の CA ID を受け付けないため、CA を追加したときや、発行者や
 * CA サーバーを替えたときに 1 回だけ実行する。登録する画像と検証対象のハッシュ値は
 * 仮の値で、次のビルドで正しい値に更新される。
 *
 * 使い方: CA_SERVER_ENDPOINT=... CCSP_CONFIG=... node register-cas.ts <HTML ファイル>...
 */
import { createCaClient } from "@originator-profile/ca-client";
import { readFileSync, writeFileSync } from "node:fs";

const issuer = "dns:techdev.originator-profile.org";
/** 空のデータのハッシュ値 */
const emptyIntegrity = "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=";
const unsignedCas =
  /<script type="application\/prs\.originator-profile\.unsigned-ca-set\+json">([\s\S]*?)<\/script>/g;

type UnsignedCa = Parameters<ReturnType<typeof createCaClient>["sign"]>[0];

const client = createCaClient({
  issuer,
  endpoint: process.env.CA_SERVER_ENDPOINT ?? "",
  ccspConfig: process.env.CCSP_CONFIG ?? "",
});

async function register(source: UnsignedCa): Promise<string> {
  const {
    id: _,
    image,
    ...subject
  } = source.credentialSubject as {
    type: string;
    id?: string;
    image?: { id: string };
  };
  const jwt = await client.sign({
    ...source,
    issuer,
    credentialSubject: {
      ...subject,
      ...(image ? { image: { id: image.id, digestSRI: emptyIntegrity } } : {}),
    },
    target: [
      { type: "ExternalResourceTargetIntegrity", integrity: emptyIntegrity },
    ],
  } as UnsignedCa);
  const payload = Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString();
  return (JSON.parse(payload) as { sub: string }).sub;
}

const pages = process.argv.slice(2).map((path) => {
  const html = readFileSync(path, "utf8");
  const cas = [...html.matchAll(unsignedCas)].flatMap(
    ([, json]) => JSON.parse(json ?? "[]") as UnsignedCa[],
  );
  return { path, html, cas };
});

// NOTE: 同じ CA を複数のページに埋め込んでいるため、CA ID ごとに 1 回だけ登録する
const sources = new Map(
  pages
    .flatMap(({ cas }) => cas)
    .map((ca) => [ca.credentialSubject.id ?? "", ca]),
);
if (sources.has("")) throw new Error("credentialSubject.id is required.");

// NOTE: 一部の登録に失敗しても、登録済みの CA ID を失わないように書き込む
const errors: unknown[] = [];
const registered = await Promise.all(
  [...sources].map(async ([id, ca]) => {
    try {
      return [id, await register(ca)] as const;
    } catch (error) {
      errors.push(new Error(`Failed to register ${id}`, { cause: error }));
      return [id, id] as const;
    }
  }),
);

for (const { path, html } of pages) {
  writeFileSync(
    path,
    registered.reduce((s, [id, newId]) => s.replaceAll(id, newId), html),
  );
}
console.log(registered.map(([id, newId]) => `${id} -> ${newId}`).join("\n"));
if (errors.length > 0) {
  throw new AggregateError(errors, "Failed to register some CAs.");
}
