import {
  createLocalJWKSet as LocalKeys,
  createRemoteJWKSet as RemoteKeys,
} from "jose";

/** JWT の検証鍵を選ぶ関数 */
export type Keys = (
  ...args: Parameters<ReturnType<typeof LocalKeys>>
) => ReturnType<ReturnType<typeof LocalKeys>>;

export { LocalKeys, RemoteKeys };
