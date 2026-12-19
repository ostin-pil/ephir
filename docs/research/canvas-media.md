# Pictures and models on the canvas

Pictures and 3D models can live on ephir's canvas inside the WebGL layer, not as DOM images over it, and a spike in session 2 shows it costs almost nothing per frame. Every thumbnail sits in a layer of a texture array with its own mip levels, so all of them draw in one instanced call per array. Pictures are decoded and shrunk in the page, and models are drawn to stills by one shared three.js renderer. The model under the pointer turns live, copied into a texture of its own each frame. On the 10,000-entry scale demo, panning while 109 thumbnails and 10 model stills loaded kept every frame under 17 ms. The open choices are where thumbnails are made and kept (the page, or the server with a disk cache), and how big the always-resident tier should be.

## What the spike built

`web/gl.ts` gained a picture layer: instanced rounded quads that sample `sampler2DArray` and crop the picture to the card's aspect. `PictureArrays` holds 128 px square layers in chunks of 256, created only when a slot in them is first used, with five mip levels written by hand. A thumbnail fades out below 20 px of on-screen card width, so far out a card is still a block of its kind's colour.

`web/media.ts` decides what to load. When the camera settles it asks for the cards on screen plus half a screen round them, nearest the centre first, six at a time. Pictures go through an `<img>` and `createImageBitmap` with a resize, once per mip level. Models go through `web/model-still.ts`, which keeps one three.js renderer off the page and draws each model at a three-quarter angle. Uploads run inside a 4 ms budget per frame. When the 1,024 slots are full, the thumbnail seen least recently that is not wanted now gives up its slot. The DOM overlay keeps only titles at the middle zoom, and at the closest zoom it still lays the original picture over the thumbnail for full resolution.

The scale demo (`scripts/demo-large.ts`) now gives every tenth plate a model, built by `scripts/moth-glb.ts` (the demo moth, recoloured and with a different wing span), and half of those plates are models alone.

## Measurements

Measured in headless Chromium on the owner's laptop (one fast GPU), on the scale demo: 9,864 cards, 398 pictures, 40 models.

| What | Result |
|---|---|
| Thumbnail made from an SVG plate, fetch to mip levels, six at once | p50 18 ms, p90 40 ms, max 79 ms |
| Upload of one thumbnail, all mip levels | p50 0.1 ms, max 0.6 ms |
| Model load (GLB fetch and parse) | 13 to 36 ms |
| Model still drawn and captured | 2.7 to 7.8 ms; the first one 219 ms, while three.js compiles its shaders |
| Live model, 512 px, drawn, copied into the canvas's texture, mipmapped | p50 4.3 ms, p99 7.4 ms of main-thread time per frame |
| Pan down the asset frame at 30% zoom while 109 thumbnails and 10 models loaded | frame interval p50 3.4 ms, p99 16.8 ms, none over 20 ms |
| GPU memory, one 256-layer chunk at 128 px with mips | 21.3 MiB, plus 1.3 MiB while a model turns |

Main bundle: 60.7 kB to 63.7 kB gzipped. three.js still loads only when a model is on screen.

The live model is the expensive part. Four milliseconds a frame for one model is affordable while it is hovered, and would not be for several at once.

## What the sources say

Hardware limits allow this design almost everywhere. Every Windows, Mac and iOS device in web3dsurvey's data reports at least 2,048 array layers, and 95% of Android devices at least 512 ([web3dsurvey](https://web3dsurvey.com/webgl2/parameters/MAX_ARRAY_TEXTURE_LAYERS)). Memory is the real limit: 128 px layers for 10,000 cards would be 625 MiB before mips, 64 px layers 156 MiB, 32 px layers 39 MiB.

tldraw picks each image's resolution from its on-screen scale times device pixel ratio and debounces the swap while zooming, because swapping mid-gesture "creates jank" ([tldraw: assets](https://tldraw.dev/sdk-features/assets)). deck.gl's IconLayer uses an atlas with linear mipmapped filtering ([deck.gl](https://deck.gl/docs/api-reference/layers/icon-layer)). Figma loads high quality only for images in the viewport ([Figma forum](https://forum.figma.com/t/how-are-images-actually-downsampled/348/2)).

`createImageBitmap` works in workers, but browsers reject SVG blobs there, and an SVG with no intrinsic size throws ([Chromium review](https://codereview.chromium.org/1890613002)). That is why the spike decodes through an `<img>` on the main thread. On the server, sharp (Apache-2.0, with libvips under LGPL-3.0) reads JPEG, PNG, WebP, GIF (first frame), AVIF, TIFF and SVG, at about 16 to 20 MB installed per platform ([sharp](https://sharp.pixelplumbing.com/install)). It has `limitInputPixels` and `failOn` for untrusted input.

Nothing on the server can draw a model without a GPU short of a headless browser. Chromium's software fallback now needs explicit flags and is off on Arm Macs ([Chromium](https://chromium.googlesource.com/chromium/src/+/da170c2267b2201954efe1c8fa5d2d89ab09f7bf/docs/gpu/swiftshader.md)). So the page has to draw model stills, as the spike does. Chrome keeps about 16 live WebGL contexts and drops the oldest past that ([Chromium review](https://codereview.chromium.org/14217005/)), which rules out a context per model card. Sharing ephir's own context with three.js works with `renderer.resetState()`, but one context loss then takes down both ([three.js forum](https://discourse.threejs.org/t/share-context-with-webglrenderer/12088)).

Other boards show a still for every media type and keep motion for the item in focus. Milanote and Heptabase have video, audio and PDF cards, Eagle previews GLB, FBX, OBJ, STL and PLY, and Miro has no 3D at all, which its users have asked for ([Miro idea](https://community.miro.com/ideas/109), [Eagle](https://docs-en.eagle.cool/article/184-what-file-formats-does-eagle-support)).

An SVG loaded as an image runs no script and fetches nothing ([W3C](https://www.w3.org/wiki/SVG_Security)). The sandbox CSP ephir sends with media protects only a file opened directly, which is still worth keeping. Drawing only bitmaps on the canvas keeps project SVG out of the page's DOM.

## Recommendation

Keep the spike's shape and change three things before it ships.

1. **Make thumbnails once and keep them.** Every page load now decodes every picture it shows again. The server should make picture thumbnails with sharp and keep them in ephir's store, keyed by content hash and served as immutable, so the browser's own cache does the rest. Model stills, video posters, PDF first pages and waveforms can only be made in a page. The page draws them on first need and posts them to the store, which is the store's first write. That ties this work to step 3.
2. **Two tiers, not one.** A 64 px tier for every card with media (about 21 MiB per 1,000 thumbnails with mips) so the board never shows a blank card. Add a 256 or 512 px pool of a few hundred slots for cards near the camera, swapped only when the camera settles. The DOM image over the closest cards can then go.
3. **Turn models cheaply.** Keep the live turn for the hovered or selected model only. If 4 ms a frame proves too much on a slower machine, record 24 angles once into a strip and scrub them by pointer position, which costs nothing per frame.

## After the spike: thumbnails kept in the store

The first and second recommendations are built. The server makes each picture's thumbnails at 64 and 256 px with sharp, from one decode, and keeps them as WebP in ephir's store (`src/store/store.ts`, `src/thumbs.ts`). They are served under a key of the file's path, size and modification time, marked immutable, so the browser keeps them too. A model's still is drawn once by the page and sent to the server to keep. On the page, a 64 px tier serves every card with media and a 256 px pool of 128 slots serves the cards in view once they are 96 px wide. The DOM image over the closest cards stays for now, for full resolution.

Drawing stills on the page's thread stalled pans: a still took 16 to 88 ms there, even when deferred to idle time, because one draw cannot be split. They are now drawn in a worker on an OffscreenCanvas (`web/still-worker.ts`), with the page's own renderer kept only for the live model and as a fallback.

Measured as before, panning down the asset frame at 45% zoom, 120 frames with a pause every 40:

| What | Result |
|---|---|
| Cold: empty store and browser cache, 78 small and 18 large thumbnails made, 5 model stills drawn and sent | frame interval p50 4.0 ms, p99 19.4 ms, max 20.1 ms; no long tasks |
| Thumbnail made by the server and fetched, cold | p50 53 ms, p90 95 ms |
| Model still drawn in the worker and returned | 32 to 52 ms; the first 252 ms while the worker and three.js start |
| Warm: a reload, every thumbnail from the browser's cache | fetch and decode p50 8 ms; no still drawn |
| On disk | about 2.6 KB a thumbnail |
| GPU memory | 11 MiB for the first 512 small slots; the large pool grows 11 MiB at a time |

The numbers moved a few milliseconds between runs on the same machine, and some runs had a handful of 23 to 30 ms frames with nothing of ephir's on the main thread. Run it on a slower machine before trusting the margin.

Still open: whether far-out cards should show their picture's average colour instead of their kind's (it would break the rule that colour means kind, and makes a picture board recognisable from afar), and video and audio cards, which the demo has no examples of yet.
