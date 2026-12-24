# Dropkiln icons

The K03 mark shows a tilted sheet entering the kiln. The orange corner repeats the flame color. Use the same artwork on light and dark surfaces. The transparent file has a fine edge so it stays visible on white.

The upstream masters live in `../../../brand/icons/dropkiln/`. Make changes there first and copy the exports here. The product serves selected assets from `public/`.

## Choose a master

| Master | Use |
| --- | --- |
| `dropkiln-square-light.svg` and `-dark.svg` | K03B. The blue app tile has 12% side padding. Use this when the platform or CSS rounds the corners. |
| `dropkiln-icon-light.svg` and `-dark.svg` | K03B with a rounded plate for surfaces without a mask. |
| `dropkiln-icon-theme.svg` | Rounded K03B. Inline SVG can set `--dropkiln-plate`, `--dropkiln-page`, `--dropkiln-fold`, `--dropkiln-hole`, `--dropkiln-file`, `--dropkiln-file-fold`, `--dropkiln-flame` and `--dropkiln-core`. |
| `dropkiln-glyph-light.svg` and `-dark.svg` | K03A. Transparent favicon and standalone file. |
| `dropkiln-full.svg` | K03F. Full-bleed paper for iOS and the Apple touch icon. |
| `dropkiln-android.svg` | K03D. Flat preview with 16% side padding. |
| `dropkiln-android-foreground.svg` and `dropkiln-android-background.svg` | K03D adaptive layers. Both include the extra area outside the resting mask. |
| `dropkiln-maskable.svg` | Web app icon. The file takes up 60% of the width so its corners stay inside the central 80% circle. |

## Exports

Open `preview.html` to inspect the masters and raster sizes. Each light and dark folder pair has identical exports.

| Folder | Assets |
| --- | --- |
| `favicon-*` | K03A SVG, ICO and tab PNGs. The Apple touch icon uses K03F. The larger app tiles use K03B. |
| `pwa-*` | K03B app tiles, maskable web tiles, Apple touch icons, K03A favicons and a manifest. |
| `icons-*` | Square blue SVG and PNGs, rounded ICO and ICNS. |
| `android-*` | Copy the resource folders under one tone into Android res. The v26 launcher XML uses separate foreground and background images. Five densities cover older launchers. Use the Play Store image outside res. |
| `ios-*` | Opaque K03F PNGs and the Xcode asset catalog. |
| `macos-*` | Rounded K03B PNGs, ICNS and the Xcode asset catalog. |
| `windows-*` | K03B app tiles and a rounded ICO. |

Chromium rasterized the SVG masters. Pillow resampled the PNGs with Lanczos and wrote the ICO and ICNS files. Use the original SVG for each format. A direct crop of the blue app tile cuts off the paper on circular launchers.

## Colors

| Part | Colors in order |
| --- | --- |
| Blue tile | `#543AFF`, `#3118DF`, `#220DBD` |
| Page | `#FFFFFF`, `#F6F6FC`, `#DAD9EC` |
| Fold | `#ACA9D5`, `#D7D6EE`, `#FFFFFF` |
| Slot and firebox | `#100D1E` |
| Insert, outline and corner | `#FAF9FA`, `#7A75AF`, `#FF8A19` |
| Flame | `#FFAE25`, `#FF6412`, `#FF3918` |
| Flame core | `#FFFDCE`, `#FFD133` |
| File edge, fold shadow and tile shadow | `#77748F`, `#251768`, `#13076F` |
| Paper backing in K03F | `#8985AC` |
