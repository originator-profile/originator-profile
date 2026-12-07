import { mergeTests } from "@playwright/test";
import privateKey from "../account-key.example.priv.json" with { type: "json" };
import publicKey from "../account-key.example.pub.json" with { type: "json" };
import { test as base, expect, sidepanel } from "../fixtures";
import { test as siteProfileTest } from "../site-profile-fixtures";
import { test as staticHtmlTest } from "../static-html-fixtures";

const test = mergeTests(base, siteProfileTest, staticHtmlTest);

test("The Website Profile in the user's language is presented", async ({
  context,
  page,
  multiLocaleSiteProfile,
  credentialsMissingPage,
}) => {
  await multiLocaleSiteProfile(
    { privateKey, publicKey },
    credentialsMissingPage.issuer,
    credentialsMissingPage.holder,
  );
  await page.goto(credentialsMissingPage.endpoint);
  const ext = await sidepanel(context);

  await expect(
    ext
      .getByTestId("site-header")
      .getByRole("heading", { name: "Site Profile Verification" }),
  ).toBeVisible();
});
