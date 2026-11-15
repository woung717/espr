# Device artwork provenance

These unmodified PNGs are bundled locally so the equipment UI works offline.

| Asset | Original application | Original resource |
| --- | --- | --- |
| `happygo-pcm03.png` | HappyGo 1.0.6 (`bins/HappyGo_1.0.6.xapk`) | `assets/flutter_assets/assets/images/pcm03.png` |
| `blackmirror-dot.png` | Blackmirror 2.6.0 build 132 | `drawable/ic_dot`, `res/lC.png` |
| `blackmirror-double.png` | Blackmirror 2.6.0 build 132 | `drawable/ic_double`, `res/7_.png` |
| `blackmirror-basic3.png` | Blackmirror 2.6.0 build 132 | `drawable/ic_brew_basic3_standard`, `res/3t.png` |
| `blackmirror-espro.png` | Blackmirror 2.6.0 build 132 | `drawable/ic_brew_espro`, `res/Fh.png` |

Blackmirror source archive: `bins/blackmirror_2.6.0_build132_release_20261022.apk`. Resource names are resolved using its Android resource table. Model selection follows `DeviceDetailsActivity` in the original application.

HappyGo uses `pcm03.png` as the common PCM product-family image in `DeviceTypeUtil.deviceImageByProductId`; this is family artwork, not a separate photograph of every S/Pro/Max variant. The unrelated `pcm04.png` is intentionally excluded.

Original artwork and trademarks remain the property of their respective owners. Extraction does not grant an independent license to these assets.
