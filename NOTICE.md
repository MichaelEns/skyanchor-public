# Third-party notices

## SkyAnchor fork

Based on Bluesky Social PBC's MIT-licensed app source at official release1.139.1,
commit `6be560e5e06ca9b89956ecd438615ad5c1ee4400`. The upstream copyright
and MIT license remain in `LICENSE`.
Retained standalone link, Open Graph, Go web and embed services are not upgraded
or distributed by this app release; they remain at the previously retained
baseline. Their existing notices and asset restrictions remain in place.

SkyAnchor's geometric anchor logo, icons, and ocean/sky landing composition are
original fork artwork, provided under the repository's MIT license. They are not
Bluesky marks or commissioned upstream illustrations.

UI glyph replacements derive from Lucide 0.468.0, ISC licensed:
Copyright (c) 2022, Lucide Contributors. The complete ISC notice is copied from
the pinned installed Lucide package into the source notice
`licenses/lucide-ISC.txt`, also copied into every production export.
Semantic mappings are recorded in `scripts/skyanchor/asset-mappings.json`.
The post-image screen reuses owned background artwork and the existing Lucide
download/image symbols, not the upstream Story clouds or Instagram bitmap.
The new active-recommendation sparkle export deliberately aliases the permitted
Lucide outline; its selected color still indicates state without copying a
Central filled glyph.
The edit announcement reuses SkyAnchor's owned ocean composition, and its
timeout notice uses the existing permitted clock glyph instead of upstream
illustration or hourglass paths.
This covers the bounded Expo web export, not the undistributed upstream embed,
Go services, or native bundles. Their asset restrictions remain in `ASSETS.md`.

The native `assets/nano-icons/nanoicons/` fonts are rebuilt exclusively from
SkyAnchor's permitted SVG replacements in `assets/icons/`, not upstream glyph
outlines. `pnpm icons:generate --fonts-only` rebuilds these fonts without
rewriting the customized SVG components; `pnpm icons:check --fonts-only`
compares their maps and binary bytes against a fresh build.

React Native's Meta MIT notice and Expo's 650 Industries MIT notice are retained
in `licenses/react-native-MIT.txt` and `licenses/expo-MIT.txt` and shipped with
the export. The Bluesky SDK's original dual MIT/Apache-2.0 declaration is retained
in `licenses/bsky-sdk-license.txt`; SkyAnchor selects its MIT option.

The published ALF package declares MIT but supplies no separate license file.
Its original package metadata, including the supplier's author attribution and
SPDX license declaration, is retained intact in `licenses/alf-package.json`
and shipped with the export. This is the supplied declaration, not a fabricated
copyright notice or a claim that the linked supplier repository is available.
Release checks bind every notice and this declaration to the installed supplier.
Only JSON formatting may differ in the retained declaration; every metadata
field must match. The export carries the supplier's original manifest bytes.

The same complete declaration retention applies to Sift and Tapper, whose
published archives declare MIT and their author but contain no standalone
license file. Their supplied manifests are retained in
`licenses/sift-package.json` and `licenses/tapper-package.json`; this does not
invent a copyright notice or claim the supplier repository is accessible.
UITextView's supplied Bluesky PBC MIT notice is retained in
`licenses/uitextview-MIT.txt`.

Mediabunny 1.66.5 is MPL-2.0, not covered by this repository's MIT license.
Its complete supplied license and package declaration are retained in
`licenses/mediabunny-MPL-2.0.txt` and `licenses/mediabunny-package.json` and
copied into the export. Corresponding unmodified supplier source is available
in the [exact published source archive](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.5.tgz).
SkyAnchor does not modify Mediabunny's supplied source files.

The build-only cross-spawn 7.1.0 supplier retains its original MIT notice and
identity. SkyAnchor backports the three runtime files from upstream commit
`d0ead352a7380492cbb0f6548fa86f19448323c9`, retaining all other supplier files.
Exact original-archive integrity, patch and installed-file hashes are recorded
in `patches/cross-spawn-security.json`. This is not the published 7.1.1 package
or a general waiver of supplier advisories.

The test-only Miniflare 4.20251105.0 supplier retains its original MIT notice,
manifest and identity. The maintained patch disables connection reuse in its
two local proxy pools to survive a stalled disposable runtime's keep-alive
deadline, without replaying an uncertain request. This is not a vendor-fixed
release or a fix for its unused image dependency. Its other 69 supplier files
and image paths are unchanged; Miniflare is not shipped in the web/Worker export.

The static-web export does not distribute Expo Updates' native bzip2/bspatch
source or binaries, or the development debugger frontend. Their original
supplier packages retain their component-specific permissive notices; a native
or debugger distribution requires a separate complete notice inventory.

React Navigation's bundled navigation/search/clear icons are MIT licensed,
Copyright (c) 2017 React Navigation Contributors. The complete notice is copied
to `licenses/react-navigation-MIT.txt`. These are not Central UI glyphs.

The production custom composer uses Tiptap 3.33.0, MIT licensed,
Copyright (c) 2025, Tiptap GmbH. Its complete notice ships as
`licenses/tiptap-MIT.txt`.

Zod retains its original identity `zod@3.25.76`, MIT licensed,
Copyright (c) 2025 Colin McDonnell. SkyAnchor applies a maintained parser
resource-budget backport, not a vendor-fixed version. The original notice ships
as `licenses/zod-MIT.txt`; exact patch provenance, hashes, limits and intentional
behavior changes are maintained in `patches/zod-security.json` (copied to the
production export's Zod backport receipt). Raw supplier advisory visibility is preserved.

This file collects the attribution and license notices that third-party components in this repository require us to carry. It is separate from [`ASSETS.md`](./ASSETS.md), which describes which assets our [MIT license](./LICENSE) does and does not cover.

If you distribute this software or a fork of it, these notices need to travel with it.

---

## Material Icons

**Path:** `bskyweb/static/media/MaterialIcons.*.ttf`
**License:** Apache License, Version 2.0 — full text at [`licenses/APACHE-2.0.txt`](./licenses/APACHE-2.0.txt)

```
Copyright 2018 Google, Inc. All Rights Reserved.
```

Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.

*This font is emitted into the web build by `@expo/vector-icons`, which the Expo toolchain pulls in transitively. It is a distributed artifact rather than a source asset, which is why the notice lives here rather than beside the file.*

## Inter

**Paths:** `assets/fonts/inter/`, `bskyogcard/src/assets/fonts/Inter-*.ttf`, and compiled copies under `bskyweb/static/media/`
**License:** SIL Open Font License, Version 1.1 — full text at [`assets/fonts/inter/OFL.txt`](./assets/fonts/inter/OFL.txt)

```
Copyright (c) 2016 The Inter Project Authors (https://github.com/rsms/inter)
```

Inter is licensed under the SIL Open Font License, Version 1.1. The bundled license does not designate a Reserved Font Name.

## Noto Sans

**Generated by:** `bskyogcard/scripts/install-fonts.ts`, into `bskyogcard/src/assets/fonts/` and the OG card build output
**License:** SIL Open Font License, Version 1.1 — full text at [`bskyogcard/src/assets/fonts/OFL-NOTO.txt`](./bskyogcard/src/assets/fonts/OFL-NOTO.txt)

```
(c) 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'.
Copyright 2015-2020 Google LLC. All Rights Reserved.
Copyright 2024 The Noto Project Authors (https://github.com/notofonts/hebrew)
Copyright 2022 The Noto Project Authors (https://github.com/notofonts/thai)
```

The OG card build downloads Noto Sans Arabic, Hebrew, HK, JP, KR, SC, TC, and Thai from Fontsource. All are licensed under OFL 1.1. The CJK families reserve the name "Source."

## country-flag-icons

**Path:** `assets/icons/flags/`
**License:** MIT — full text at [`assets/icons/flags/LICENSE`](./assets/icons/flags/LICENSE)

```
Copyright (c) 2020 @catamphetamine <purecatamphetamine@gmail.com>
```

---

For the licensing position of assets that are **not** covered by our MIT license — commissioned artwork, the licensed icon system, Bluesky trademarks, third-party marks, and the product imagery in `assets/images/` — see [`ASSETS.md`](./ASSETS.md), which names known rights holders and identifies the product imagery whose provenance is still being documented.
