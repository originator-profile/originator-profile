# @originator-profile/vite-plugin

[![npm version](https://img.shields.io/npm/v/@originator-profile/vite-plugin)](https://www.npmjs.com/package/@originator-profile/vite-plugin) [![jsDocs.io](https://img.shields.io/badge/jsDocs.io-reference-blue)](https://www.jsdocs.io/package/@originator-profile/vite-plugin)

Vite plugin that signs [Website Profiles](https://docs.originator-profile.org/en/opb/site-profile/) (WSP) and [Content Attestations](https://docs.originator-profile.org/en/opb/content-attestation/) (CA) at build time.

```js
// vite.config.js
import { defineConfig } from "vite";
import { originatorProfile } from "@originator-profile/vite-plugin";

export default defineConfig({
  plugins: [
    originatorProfile({
      issuers: {
        "dns:example.com": import.meta.env.SIGNING_KEY,
      },
    }),
  ],
});
```

## Install

```bash
npm install -D @originator-profile/vite-plugin
```

## Options

### `issuers`

**Required.** A mapping of [OP ID](https://docs.originator-profile.org/en/opb/dns-uri-op-id/) to signing key or CA server. Each key must be the private key paired with the public key in the issuer's [Core Profile](https://docs.originator-profile.org/en/opb/cp/).

Signing keys can be a JWK object or a JSON string (parsed internally).

```js
originatorProfile({
  issuers: {
    "dns:example.com": import.meta.env.SIGNING_KEY_PROD,
    "dns:localhost": import.meta.env.SIGNING_KEY_LOCAL,
  },
});
```

The plugin looks up the signing key or CA server for each WSP and CA by matching its `issuer` field against this mapping.

To sign CAs on a CA server instead of managing a private key, pass `endpoint` and `ccspConfig`. See [CA Client](../ca-client/README.md) for the format of `ccspConfig`.

```js
originatorProfile({
  issuers: {
    "dns:example.com": {
      endpoint: process.env.CA_SERVER_ENDPOINT,
      ccspConfig: process.env.CCSP_CONFIG,
    },
  },
});
```

Every build sends a signing request for each CA, and the dev server does so on every page load. Use a local signing key during development. Set `credentialSubject.id` so that the CA server updates the existing CA instead of registering a new one.

WSPs cannot be signed on the CA server through this plugin. Put the WSP issued by the CA server (JWT) in `sites` of the [Site Profile input](#wsp-signing).

### `expiresIn`

Duration until signed credentials expire, relative to build time. Defaults to `"1y"`.

Accepts any string supported by [`ms`](https://github.com/vercel/ms), such as `"1y"` (1 year), `"30d"` (30 days), `"12h"` (12 hours), or `"6m"` (6 minutes — note that `m` is minutes, not months).

### `wsp.input`

Path to the unsigned Site Profile input file, relative to the Vite project root. Defaults to `"./sp.json"`.

## WSP Signing

Place an unsigned [Site Profile](https://docs.originator-profile.org/en/opb/site-profile/) at `<root>/sp.json`. During build, the plugin signs each WSP in the `sites` array and emits the result to `/.well-known/sp.json`.

The `originators` array and already signed WSPs (JWT strings) in `sites` are passed through as-is. See the [`UnsignedWebsiteProfile` model](https://github.com/originator-profile/originator-profile/blob/main/packages/model/src/unsigned-website-profile.ts) for the schema of each entry in `sites`.

**Input** (`sp.json`):

```json
{
  "originators": [
    {
      "core": "eyJ...",
      "annotations": ["eyJ..."],
      "media": ["eyJ..."]
    }
  ],
  "sites": [
    {
      "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://originator-profile.org/ns/credentials/v1",
        "https://originator-profile.org/ns/cip/v1",
        { "@language": "en" }
      ],
      "type": ["VerifiableCredential", "WebsiteProfile"],
      "issuer": "dns:example.com",
      "credentialSubject": {
        "id": "https://example.com",
        "type": "WebSite",
        "name": "Example Site",
        "description": "An example website",
        "image": {
          "id": "https://example.com/logo.png"
        },
        "allowedOrigin": ["https://example.com"]
      }
    }
  ]
}
```

**Output** (`/.well-known/sp.json`):

```json
{
  "originators": [
    {
      "core": "eyJ...",
      "annotations": ["eyJ..."],
      "media": ["eyJ..."]
    }
  ],
  "sites": ["eyJ...signed"]
}
```

## CA Signing

Embed unsigned Content Attestations in your HTML as a `<script>` element with type `application/prs.originator-profile.unsigned-ca-set+json`. During build, the plugin signs each CA and replaces the script with a [Content Attestation Set](https://docs.originator-profile.org/en/opb/content-attestation-set/) using the standard `application/ca-set+json` type, matching the [embedded method](https://docs.originator-profile.org/en/opb/link-to-html/#embedded-method) in the spec. Any pre-signed `application/ca-set+json` script in the page is passed through unchanged.

The former input type `application/prs.originator-profile.unsigned-cas+json` is deprecated but still accepted until 2027-11-01, aligned with the [deprecated media types](https://docs.originator-profile.org/en/opb/media-types/#deprecated) in the spec.

See the [`UnsignedContentAttestation` model](https://github.com/originator-profile/originator-profile/blob/main/packages/model/src/content-attestation/unsigned-content-attestation.ts) for the schema of each entry. The `main` property can be set on any entry to mark it as the main content attestation.

**Input** (HTML):

```html
<script type="application/prs.originator-profile.unsigned-ca-set+json">
  [
    {
      "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://originator-profile.org/ns/credentials/v1",
        "https://originator-profile.org/ns/cip/v1",
        { "@language": "en" }
      ],
      "type": ["VerifiableCredential", "ContentAttestation"],
      "issuer": "dns:example.com",
      "credentialSubject": {
        "id": "urn:uuid:78550fa7-f846-4e0f-ad5c-8d34461cb95b",
        "type": "Article",
        "headline": "Article Title",
        "image": {
          "id": "https://example.com/image.png"
        },
        "description": "Article description",
        "author": ["Jane Smith"],
        "datePublished": "2025-01-01T00:00:00Z"
      },
      "allowedUrl": ["https://example.com/articles/1"],
      "target": [
        {
          "type": "TextTargetIntegrity",
          "cssSelector": "#article",
          "content": "data:text/html,<article id=\"article\">...</article>"
        }
      ],
      "main": true
    }
  ]
</script>
```

**Output** (HTML):

```html
<script type="application/ca-set+json">
  [{ "attestation": "eyJ...signed", "main": true }]
</script>
```

Entries without `main: true` are serialized as bare JWT strings. Entries with `main: true` are serialized as `{ "attestation": "eyJ...", "main": true }`.

## Limitations

### `ExternalResourceTargetIntegrity` requires `cssSelector` or a manual `integrity` attribute

When using [`ExternalResourceTargetIntegrity`](https://docs.originator-profile.org/en/opb/content-integrity-descriptor/external-resource/), verifiers [locate target elements by the `cssSelector` property, and fall back to matching the `integrity` HTML attribute when it is absent](https://docs.originator-profile.org/en/opb/content-integrity-descriptor/external-resource/#how-to-identify-element-location). This plugin computes the `integrity` value and includes it in the signed CA, but **does not** automatically add the `integrity` attribute to the corresponding HTML elements.

Set `cssSelector` on the target so that it matches the resource element. Every element it matches must reference a resource matching the signed `integrity`, otherwise verification fails.

```json
{
  "type": "ExternalResourceTargetIntegrity",
  "cssSelector": "#hero-image",
  "content": "https://example.com/image.png"
}
```

Without `cssSelector`, you must manually set the `integrity` attribute on each `<img>`, `<source>`, or other resource element to match the signed value:

```html
<img src="https://example.com/image.png" integrity="sha256-..." />
```

### `VisibleTextTargetIntegrity` may not match browser verification (deprecated)

[`VisibleTextTargetIntegrity` ⚠](https://docs.originator-profile.org/en/opb/content-integrity-descriptor/visible-text/) computes integrity from the "as rendered" visible text (`element.innerText`), which depends on browser layout and CSS. This plugin computes integrity at build time using a DOM parser without rendering, so the result may differ from what the browser extension calculates. Use `TextTargetIntegrity` or `HtmlTargetIntegrity` for reliable build-time integrity computation.

### DOM target integrity is computed against the pre-transform HTML

When a DOM target (`HtmlTargetIntegrity`, `TextTargetIntegrity`, `VisibleTextTargetIntegrity`) is used without an explicit `content` field, this plugin uses the HTML page **before** the unsigned CA script is replaced with the signed `application/ca-set+json` Set. As a result, CSS selectors that match elements outside of the unsigned CA script tag are safe, but selectors that target the script's own content (e.g., `script[type="application/ca-set+json"]`) will not match the served HTML after build.

## License

Apache-2.0
