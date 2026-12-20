# Brand icons

For channel banners, profile pictures and design studies, see the [Ink Build brand guide](../docs/brand/README.md).

Ink Build uses waving Nib for desktop, installer, touch and installed web app icons.
Browser favicons use the Full Lip inkwell (60% fill, 1× wave). Keep favicons out of the
web app manifest so installed apps show Nib even at small sizes.

Run `vp run icons:export` on any OS to regenerate the assets from `scripts/export-ink-icons.ts`
and `vp run icons:check` to confirm they match.

- `prod/` ships with release builds: paper in Light mode and black in Dark mode on modern Macs, black elsewhere.
- `nightly/` ships with nightly builds: indigo tile.
- `dev/` marks development builds: blueprint tile. Its web exports are also copied to
  `apps/web/public` for the favicon, web app manifest icons, and splash screen.

Each variant has a 1024px macOS icon (an 824px body inset 100px, with its drop shadow), a
multi-size `.icns` for release builds, full-bleed iOS and universal PNGs, web favicons and touch
icons, and Windows `.ico` files. `prod/logo.svg` is the production tile as a vector.

Do not edit the generated PNG, ICO, or ICNS files directly.

The Icon Composer projects (`*/app-icon.icon`) supply iOS and modern macOS icons.
The exporter writes their transparent Waving Nib layers. Xcode compiles the selected
project as AppIcon for macOS, with the separately drawn ICNS retained for older systems.

## Android launcher artwork

Android masks the central 72dp of a 108dp adaptive canvas, so the Icon Composer exports cannot be
used directly: their rounded-square silhouette gets framed again and the wordmark is cropped. The
Android artwork is instead rendered from the development and nightly background layers and a separate mobile wordmark by
`vp run icons:export:android`:

- `apps/mobile/assets/android-icon-foreground.png` and `android-icon-mark.png`: the shared
  transparent `apps/mobile/assets/android-wordmark.svg`, sized to stay inside the safe zone for both the adaptive foreground and
  Android's monochrome themed icon
- `apps/mobile/assets/android-icon-background-dev.png` and `-nightly.png`: full-bleed variant
  artwork (blueprint grid and annotations; night sky and clouds). Production uses a solid color.

Rerun the export after changing a layer SVG.
