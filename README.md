# Forma Studio

Turn a screenshot into a 3D device mockup or a short product film. Forma renders the scene, stores edits and encodes exports in your browser. You can try every device with the included demo screens, without an account or API key.

![Forma Studio showing a hiking app across a partially folded device with the Glacier background and lighting controls](docs/forma-studio.png)

## Run locally

Use **Node.js 22.12+ or 24 LTS**, npm and a browser with WebGL 2. From the repository root, run

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. The home screen links to both editors. During development the default address is [127.0.0.1:5173](http://127.0.0.1:5173/). If the port is occupied, use the address in your terminal.

## Make a mockup

1. Open **Studio** at `/studio/`. Choose Phone, Duo, Tablet, Laptop or Watch. Drag the device to orbit and scroll to adjust the camera.
2. Drop a PNG, JPEG, WebP, MP4 or WebM onto the stage. On Duo, assign different images to the inside and cover or split the inner display across two designs.
3. Open **Style** to set a finish, lighting and depth of field. Try **Cirrus** for a cool gradient, then use the hinge slider to compose a half-open view.
4. Choose **Export → Still image**. Select **Scene** to keep the backdrop or **Clear** to make a transparent PNG. The export preview shows the output crop.

For motion, choose **Spin**, **Open & close** on Duo or **Focus sweep**. Press Space to pause, then export the composition as a still or video. A desktop browser can also use a window you explicitly choose under **Screen → Connect a live screen**. Window capture requires localhost or HTTPS and excludes audio.

## Cut a product film

Open **Video Builder** at `/video/`. Start with the six-shot product film and replace its screen media. Select **Scene** to edit the shot length, camera path or lighting. Use **Film** to change the template and aspect ratio. Arrange up to 12 scenes and save any frame as a poster.

Choose **Export film** to render the timeline. Start with 720p at 30 fps on slower machines. H.264 MP4 uses WebCodecs where available. Silent exports can fall back to browser recording in MP4 or WebM. Adding your own soundtrack requires compatible H.264 and AAC encoders. Canvas limits, codec support and export speed vary by browser and GPU.

## How it works

| Layer | Implementation |
| --- | --- |
| Editor | [React entry point](src/main.tsx) loads the landing page, Studio or Video Builder on demand. Each editor maintains its own project state. |
| Geometry and motion | [StudioEngine](src/engine.ts) builds five devices from Three.js primitives, maps textures to the displays and runs the lighting and focus passes. [Duo motion](src/duo-motion.ts) derives hinge position from time so scrubbing and export agree. |
| Timeline | [VideoRenderer](src/video-renderer.ts) samples a scene at each output timestamp, prepares source frames and composites device views, titles and transitions. |
| Export | [Exporter](src/exporter.ts) draws at the selected resolution, encodes frames and restores the interactive camera. [Audio export](src/video-audio.ts) schedules PCM samples and muxes audio with video. |
| Storage | [IndexedDB storage](src/storage.ts) queues local writes. Project files embed the selected media so they can move between machines. |

### Privacy and portability

Studio and Video Builder autosave separately in this browser. Save a `.forma` or `.forma-video` file before changing browsers, clearing site data or moving to a different port. These files may contain original media, names and soundtracks. Review them before sharing. Both formats are ignored by Git.

Screen sharing is optional. Stop sharing when finished and check exports for notifications or other personal information. Imported media stays on the device until you choose to share a file.

## Development

| Command | Result |
| --- | --- |
| `npm test` | Runs the Node regression suites for geometry, editing, project validation, asset integrity, rendering and encoding. |
| `npm run build` | Checks notices, type-checks TypeScript and builds all three entry points into `dist/`. |
| `npm run preview` | Serves that build on loopback. |
| `npm run demos` | Regenerates the eight local SVG screens and seven gradient backgrounds with [the artwork script](scripts/demo-art.mjs). |
| `npm run notices` | Refreshes runtime license notices after installing dependency updates. Review licensing changes before distributing a build. |

Serve the complete `dist/` directory at the web root. Directory indexes must resolve for `/studio/` and `/video/`. No backend, cloud storage or environment configuration is required.

## License and credits

[MIT](LICENSE) covers the application and original demo artwork. The device designs use procedural geometry. The gallery and documentation show renders from that geometry with the local demo screens.

[Third-party notices](public/THIRD-PARTY-NOTICES.txt) cover React, Three.js, the area-light data, Lucide, Feather, mp4-muxer and build helpers. [Geist](public/fonts/Geist-OFL.txt), [Geist Mono](public/fonts/GeistMono-OFL.txt) and [Newsreader](public/fonts/Newsreader-OFL.txt) retain their SIL Open Font Licenses. Keep these notices with redistributed builds. Use media and soundtracks you have permission to share.
