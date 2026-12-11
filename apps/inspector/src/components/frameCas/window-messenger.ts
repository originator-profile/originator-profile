import {
  defineFrameCasWindowMessaging,
  extensionBaseUrl,
} from "@originator-profile/extension-common";

export const frameCasWindowMessenger =
  defineFrameCasWindowMessaging(extensionBaseUrl());
