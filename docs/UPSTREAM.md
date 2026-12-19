# Ink Build and T3 Code

Miracle Works maintains Ink Build as an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). The current upstream baseline is [v0.1.17](https://github.com/pingdotgg/t3code/tree/v0.1.17). See the [MIT License](../LICENSE), [attribution notice](../NOTICE) and [trademark guide](TRADEMARKS.md).

## Updating from upstream

Apply the changes between stable tags and update the baseline above. Squash merges leave an older merge base in Git, and the public source export has its own history.

| Area                  | Sync boundary                                                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hardware and identity | Keep the server and web Ink directories, viewer bundle, Ink assets, desktop identity, profile isolation, installer names and integration hooks. Review generated viewer files separately.                                             |
| Display text          | Apply Ink Build branding to web, desktop, server, shared messages and translations together. Regenerate the English catalog and carry translations to the matching new message keys. Preserve external product names and attribution. |
| Package identity      | Keep @t3tools imports, package names, lockfile entries, patch paths, Vite task names and lint rules in sync with upstream. These identify code and tools.                                                                             |
| Compatibility         | Keep t3code URL schemes, storage keys, policy identifiers, environment variables, headers, MCP server aliases and wire identifiers stable. Changing these can strand sessions and saved settings.                                     |
| External services     | Upstream documentation, provider data and CLI release sources refer to their actual hosts. Check these separately when changing distribution channels. Ink Build issue reports belong in this fork.                                   |
| Evidence              | Preserve licenses, upstream comments about compatibility, recorded provider transcripts, fixtures and vendored patches. Never apply a global identifier rename.                                                                       |

Before landing a sync, review the file diff against the new stable tag, compare the reference inventory, verify translation keys, run the package tests and repeat the clean build. Check the launch screen, pairing, settings and update prompts with a fresh profile.
