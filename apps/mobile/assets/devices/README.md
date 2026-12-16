# Device artwork provenance

These PNGs are bundled locally so the equipment UI works offline.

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

## Manufacturer product artwork

The following product images were added for BOOKOO and Felicita scales. Final assets are transparent RGBA PNGs with the product centered on a 24 px transparent padding; dimensions and product bounding boxes are in source pixels.

BOOKOO images are from the official BOOKOO product pages and CDN. For Felicita, the official site (`http://www.felicitacoffee.com`) was consulted, but its image CDN (`omo-oss-image.thefastimg.com`) returned HTTP 403/567 in this environment, so manufacturer product renders hosted by the retailer `sensorial.coffee` were used instead.

| Asset | Source | Processing and final framing |
| --- | --- | --- |
| `bookoo-themis-ultra.png` | [BOOKOO Themis Ultra](https://bookoocoffee.com/products/bookoo-themis-ultra-coffee-scale) — [white top-down product image](https://cdn.shopify.com/s/files/1/0876/5744/7608/files/20260708-182221.png?v=1791476477) | White studio background removed to transparency; trimmed; product scaled to 720x643; 24 px transparent padding. Final 768x691, product bbox (24, 24, 720, 643). |
| `bookoo-themis-mini.png` | [BOOKOO Themis Mini](https://bookoocoffee.com/products/bookoo-themis-mini-coffee-scale) — [top-down product image](https://cdn.shopify.com/s/files/1/0876/5744/7608/files/bookoo-themis-mini-coffee-scale-product-image-new.png?v=1791476487) | White studio background removed to transparency; trimmed; product scaled to 640x640; 24 px transparent padding. Final 688x688, product bbox (24, 24, 640, 640). |
| `felicita-arc.png` | [Felicita Arc at Sensorial](https://sensorial.coffee/en/products/felicita-arc) — [product image](https://cdn.shopify.com/s/files/1/1056/7119/7006/files/felicita-arc-negro-1.webp?v=1795933086) | Existing transparent RGBA render (PNG content despite `.webp` URL); transparent margins trimmed; product scaled to 720x390; 24 px transparent padding. Final 768x438, product bbox (24, 24, 720, 390). |
| `felicita-incline.png` | [Felicita Incline at Sensorial](https://sensorial.coffee/en/products/felicita-incline) — [product image](https://cdn.shopify.com/s/files/1/1056/7119/7006/files/Felicita_Incline_Black_1.png?v=1789578218) | Existing transparent RGBA render; transparent margins trimmed; product scaled to 720x377; 24 px transparent padding. Final 768x425, product bbox (24, 24, 720, 377). |
| `felicita-parallel.png` | [Felicita Parallel at Sensorial](https://sensorial.coffee/en/products/felicita-parallel) — [product image](https://cdn.shopify.com/s/files/1/1056/7119/7006/files/Felicita-Parallel-Black.webp?v=1789580498) | Existing transparent RGBA render (PNG content despite `.webp` URL); transparent margins trimmed; product scaled to 720x367; 24 px transparent padding. Final 768x415, product bbox (24, 24, 720, 367). |

The added BOOKOO and Felicita artwork and trademarks remain the property of their respective owners.
