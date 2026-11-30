# Images in the thread

A reply's Markdown image (`![a chart](https://…)`) and a tool step's image (`image_path` on `tool.complete`) draw in the thread at most the thread's width. Main loads every image: a web image through `net.fetch`, and a tool image from disk only when Hermes runs on this computer and a finished step named that path. Main reads the type from the bytes. It accepts PNG, JPEG, GIF, WebP and AVIF up to 10 MiB and refuses SVG. A refused or failed image shows its alt text and "Couldn't load this image."

Pressing an image opens the viewer: a full-window dialog named by the image's alt text. Its toolbar shows "2 of 4", the alt text, Previous image and Next image, a zoom control (Zoom out, a button that says Fit or a percentage, Zoom in), Save image, Copy image and Close. The strip at the bottom holds every image the chat draws, in thread order, each named by its alt text, with `aria-current` on the one shown. A single image outside a chat has no count, strip, Previous or Next. Left and Right arrows step and stop at either end, Home and End go to the first and last, and each step comes back to fit. Wheel and trackpad pinch zoom about the pointer, double-click switches between fit and 100% (2x for an image that already fits at 100%), and `+`, `=`, `-` and `0` zoom from the keyboard. A drag pans a zoomed image, and its edge never comes inside the stage. Save writes the bytes the window holds, named from the address, tool file or attachment, with the extension the bytes call for. Copy puts the image on the clipboard as PNG, drawing a JPEG, GIF, WebP or AVIF to PNG first, so a JPEG turned by its EXIF data copies the way it shows. A status line says "Saved <file name>", "Copied", or main's refusal. Escape closes the viewer only, and focus returns to the image that opened it. A click on the space around a fitted image also closes it. Zoom eases only when reduced motion is off.

## Sub-features

- `images-thread` draws the reply image and the tool image from one settled turn.
- `images-viewer` opens the viewer on press, steps through the chat's images, zooms and pans, saves and copies, and Escape closes it with focus back on the image.
- `images-refused` is covered by `apps/desktop/test/images.test.ts`, not a run. A `file:` or `javascript:` URL, an SVG, a file over the cap and a remote tool image are all refused.

## How to get to it (user POV)

- Run `HIGHWING_FIXTURE=$PWD/fixtures/images.jsonl pnpm --filter @highwing/desktop start` from the repo root, type in the "Message Hermes" box and press Send.
- For the viewer, use `fixtures/gallery.jsonl` the same way. Its chat draws four images: the tool step's `dashboard.png`, then "a chart", "a funnel" and "a heatmap" in the reply. The heatmap is 2304 x 1440, larger than the window, so it opens shrunk and has room to zoom and pan.

## Driving it with highwing-verify

Preconditions:

- `$H doctor` prints only `ok` lines and the build is current.

- **Thread and viewer.** Run `$H run --fixture fixtures/images.jsonl --run images wait live type "Message Hermes" @request click button Send wait settled shot images click button "a chart" see Close shot viewer press Escape gone dialog "a chart" focused button "a chart" shot closed quiet`. `images.aria.txt` holds `img "dashboard.png"` under the step and `img "a chart"` under the reply. `viewer.aria.txt` holds `dialog "a chart"` with `img "a chart"` inside it.

- **Stepping and closing.** Run `$H run --fixture fixtures/gallery.jsonl --run gallery wait live type "Message Hermes" @request click button Send wait settled click button "a funnel" see "3 of 4" focused button Close shot viewer press ArrowRight see "4 of 4" disabled button "Next image" press Home see "1 of 4" disabled button "Previous image" click button "a heatmap" see "4 of 4" press Escape gone dialog "a heatmap" focused button "a funnel" quiet`. `viewer.aria.txt` holds `dialog "a funnel"` with the toolbar, `status`, `img "a funnel"`, and a list of four buttons with the third marked current.
- **Walk-through: Save, Copy, keys, zoom, pan, close.** Run `$H run --fixture fixtures/gallery.jsonl --theme dark --size 1440x900 --run gallery-walk wait live type "Message Hermes" @request click button Send wait settled click button "a chart" see "2 of 4" focused button Close click button "Save image" see "Saved signups-chart.png" saved-image signups-chart.png 640x320 click button "Copy image" see Copied copied-image 640x320 press ArrowLeft see "1 of 4" press ArrowLeft see "1 of 4" disabled button "Previous image" press End see "4 of 4" disabled button "Next image" dblclick img "a heatmap" see "100%" shot zoomed drag img "a heatmap" -400 -250 shot panned press 0 wheel img "a heatmap" -400 shot wheeled press ArrowLeft see "3 of 4" click button "a heatmap" see "4 of 4" press Escape gone dialog "a heatmap" focused button "a chart" quiet`. The arrow keys still step after Save and Copy, so focus stayed in the viewer. `panned.png` shows the heatmap moved from `zoomed.png`, and `wheeled.png`'s zoom button shows a percentage above 100%. Add `--theme light` and `--reduced-motion` for the other theme and still motion, and `--video` for a recording.

## Gotchas

- In a fixture run, main answers image loads from the fixture header's `media` map and touches neither the network nor the disk. A URL or path that is not in `media` fails as a missing image.
- History rows from Hermes carry no `image_path`, so a tool image shows only on a turn this window saw live.
- The viewer lists only images the chat has drawn. An image still loading joins the strip when it arrives, and one that failed to load or decode is never in it.
- Electron 45 has no `clipboard.writeImage` or `readImage`. Main writes the image with `clipboard.write` and a `ClipboardItem` of `image/png`, and `copied-image` reads it with `clipboard.read()`.
- While the viewer is open, the thread's images are still in the accessibility tree, so `img "a heatmap"` matches twice. `click`, `dblclick`, `wheel` and `drag` look only inside an open modal dialog, so they reach the strip's button and the stage's image. `count` and `see` still look at the whole page.
