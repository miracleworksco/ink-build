# Syncing Ink Build with T3 Code

This unofficial fork is based on [T3 Code](https://github.com/pingdotgg/t3code). Its source matches stable tag [v0.1.16](https://github.com/pingdotgg/t3code/tree/v0.1.16) plus Ink Build's changes. Syncs land as squash merges, so Git still reports [7d112263](https://github.com/pingdotgg/t3code/commit/7d1122630c5b51c93545e9148fba67d10a8d4769) (after v0.1.14) as the merge base. Do not merge upstream directly against that stale base. Apply the changes between stable tags, then update this baseline. Keep the MIT grant, [upstream trademark policy](TRADEMARK.md) and [Ink brand policy](TRADEMARKS.md) together.

| Area                  | Sync boundary                                                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hardware and identity | Keep the server and web Ink directories, viewer bundle, Ink assets, desktop identity, profile isolation, installer names and integration hooks. Review generated viewer files separately.                                             |
| Display text          | Apply Ink Build branding to web, desktop, server, shared messages and translations together. Regenerate the English catalog and carry translations to the matching new message keys. Preserve external product names and attribution. |
| Package identity      | Keep @t3tools imports, package names, lockfile entries, patch paths, Vite task names and lint rules in sync with upstream. These identify code and tools.                                                                             |
| Compatibility         | Keep t3code URL schemes, storage keys, policy identifiers, environment variables, headers, MCP server aliases and wire identifiers stable. Changing these can strand sessions and saved settings.                                     |
| External services     | Upstream documentation, provider data and CLI release sources refer to their actual hosts. Check these separately when changing distribution channels. Ink Build issue reports belong in this fork.                                   |
| Evidence              | Preserve licenses, upstream comments about compatibility, recorded provider transcripts, fixtures and vendored patches. Never apply a global identifier rename.                                                                       |

Before landing a sync, review the file diff against the new stable tag, compare the reference inventory, verify translation keys, run the package tests and repeat the clean build. Check the launch screen, pairing, settings and update prompts with a fresh profile.

## Audit snapshot

The source export contains 13,988 case-insensitive matches across 4,259 files. Of those, 9,727 are package scope references and 4,001 are compact identifiers or repository references. The 260 spaced names comprise 122 comments, 112 recorded or patch references, 17 attribution mentions, seven compatibility test inputs, one legacy text replacement input and the registered GitHub sign-in app name. None labels this fork as the upstream product.

Compared with v0.1.16, 5,680 exported paths are unchanged, 809 are modified and 387 are new. Another 28,745 upstream paths are outside the export, including the upstream marketing and documentation sites, which this fork does not carry. [ink.build](https://ink.build) is the Ink Build website. Recompute these numbers after each sync.
