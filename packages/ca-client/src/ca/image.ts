import { Image, RawImage } from "@originator-profile/model";

export type SubjectImage = Image & Partial<Pick<RawImage, "content">>;

const isSubjectImage = (value: unknown): value is SubjectImage =>
  Image.safeParse(value).success || RawImage.safeParse(value).success;

export const imageOf = (
  subject: Record<string, unknown>,
): SubjectImage | undefined => {
  const value = subject.image;
  return isSubjectImage(value) ? value : undefined;
};
