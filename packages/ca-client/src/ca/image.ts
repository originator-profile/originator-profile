import { Image, RawImage } from "@originator-profile/model";

export type SubjectImage = Image & Partial<Pick<RawImage, "content">>;

export const imageOf = (
  subject: Record<string, unknown>,
): SubjectImage | undefined => {
  const value = subject.image;
  return Image.safeParse(value).success || RawImage.safeParse(value).success
    ? (value as SubjectImage)
    : undefined;
};
