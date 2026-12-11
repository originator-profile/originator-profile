import { ContentAttestation } from "@originator-profile/model";
import { MediaObjectLike } from "./types";

export function isMediaObject<CA extends ContentAttestation>(
  sub: CA["credentialSubject"],
): sub is MediaObjectLike {
  return ["Image", "Video", "Audio", "Document"].includes(sub.type);
}
