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

/** 登録済みの CA ID。同じ CA を複数のページに埋め込んでいるため、使い回す */
const registered = new Map<string, string>();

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

for (const path of process.argv.slice(2)) {
  let html = readFileSync(path, "utf8");
  const cas = [...html.matchAll(unsignedCas)].flatMap(
    ([, json]) => JSON.parse(json ?? "[]") as UnsignedCa[],
  );
  for (const ca of cas) {
    const { id } = ca.credentialSubject;
    if (!id) throw new Error(`${path}: credentialSubject.id is required.`);
    const newId = registered.get(id) ?? (await register(ca));
    registered.set(id, newId);
    html = html.replaceAll(id, newId);
    // NOTE: 途中で失敗しても、登録済みの CA ID を失わないようにする
    writeFileSync(path, html);
    console.log(`${path}: ${id} -> ${newId}`);
  }
}
