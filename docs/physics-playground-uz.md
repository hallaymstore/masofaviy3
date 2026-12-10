# O‘zbekcha virtual fizika laboratoriyasi

V3 menyusidagi **Virtual laboratoriya** bo‘limi ma’ruzadan mustaqil. LAB qidiruvi va umumiy qidiruv alohida tajriba manzilini beradi. Fizika, kimyo, geometriya va boshqa yo‘nalishlar avvalgidek filtrlanadi. Fizika maydonida 7 yo‘nalish, 53 erkin sahna va 27 o‘lchovli topshiriq bor. Sahna 2D va pauzada ochiladi. Mos tizimlarda 3D tugmasi mavjud. Ilg‘or tahlil panelining ayrim ichki matnlari hali inglizcha.

Physics Playground v2.30.0 by Dennis Smaltz (digiSpace Studio), Apache-2.0; upstream revision `d8e974b8b2e17f2d9041d847eea051a56a1c4d82`. Original engine and visual layout adapted by HALLAYM EDU: Uzbek names, instructions and primary controls; direct launch and virtual-lab catalog; no persistent vault, remote fonts, CDNs or data flows. Three.js MIT, KaTeX MIT, Material Symbols Apache-2.0. License files are distributed with the respective assets. The bundled version does not import ScienceLab 3D, and HALLAYM's existing chemistry and geometry simulations remain native.

The authenticated frame is sandboxed both by the embedding element and its own response CSP. Only bundled static assets can load; no networking, account access, storage or parent navigation. The frame receives the verified group, scene and guided task only. No third-party page is loaded within V3. The simulator records no grade or activity in the LMS.

## Rebuild localization assets

Use a clean checkout at the pinned revision from https://github.com/dnoice/physics-playground. Use a disposable dependency directory with Three.js 0.187.0 and material-symbols (its license), and the exact Material Symbols Rounded WOFF2 subset defined by the upstream index's icon-font URL. Install V3 dependencies, then run:

```sh
node scripts/physics-uz/build.mjs /path/to/physics-playground /path/to/deps/node_modules /path/to/material-subset.woff2
npm run build && npm test
```

`scenes.json`, `guided.json`, and `labels.txt` are the localization inputs. The generator validates all preset IDs, exercise IDs, target scenes, and localized instruction step counts against the pinned upstream source. Both frame and metadata are generated TypeScript, while isolated JavaScript, CSS and fonts are committed under `public/lab-physics`. Runtime builds need no external downloads for these assets. Do not serve a raw upstream HTML file from the public static directory.

Yangilanish: 7 yo‘nalishning formulalar bo‘limidagi 78 izoh va jonli formulalar yonidagi 108 xabar o‘zbekchalashtirildi. 27 mashqning natija xabarlari o‘lchov qiymatlari va shartlarini saqlagan holda tarjima qilindi. Tahlil hikoyasining ayrim batafsil hodisa matnlari va yordam yozuvlari inglizcha qolishi mumkin. Video/CSV va saqlangan holatlar studiyasi hanuz alohida.
