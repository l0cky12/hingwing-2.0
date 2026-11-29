# The bot's picture while it works

Under Replies only (see [Show the bot's work](./show-work.md)), a running turn ends in the bot's working mark on the thread rail. When the open chat's bot has a picture, that mark is the picture: 44 px, round, hopping with the same `hop` keyframes the face uses. The tip's words ("Thinking", "Working") move to the screen-reader-only `sr` class, and the elapsed time stays. A bot with no picture keeps the 22 px working face and its words, as before, and so does a bot whose picture is still loading or has not decoded in full: the face and words stay until the whole picture decodes, so a cut-off PNG never replaces them. Settings' Animations at 0 ms and the system's reduced motion both stop the hop, the first because `--duration-hop` scales with Animations, the second through the global `prefers-reduced-motion` rule.

Every bot can get a pet-style picture that Hermes draws with its own `pet.generate`. For a new bot's first picture the window sends `drawBotPicture`, and the hub reads the bot's name and description, asks for one draft and stores it with `profiles.set_asset`, so no picture bytes leave the window:

- A bot made with New bot… and left on its default look, or made from a template, gets one once, right after it is made. The bot shows its face until the pet arrives. A Hermes with no image model or without `pet.generate` leaves the face, with no message. [Create a bot](./create-a-bot.md) and [Bot templates](./bot-templates.md) hold those recipes.
- Each bot's Edit… dialog, and the bot details panel, have Choose a pet and Draw a pet after Upload picture. The Draw a pet window has "Draw from": "Auto: from <name>'s name and description", picked at first, or "Describe:" with a box whose words the hub sends in place of the name and description. Draw sends `sketchBotPets`, the hub asks one `pet.generate` for 4 drafts, and the one clicked is kept through `useBotPet`. [Edit a bot](./edit-a-bot.md) holds those recipes.

## Sub-features

- `working-picture` shows a pictured bot's picture hopping in place of the face, with the words for screen readers only.
- `working-picture-face` keeps the face, hopping, for a bot with no picture.
- `working-picture-still` stops the hop at Animations 0 ms and under reduced motion.
- `working-picture-pet` draws the default bot a pet from its profile panel, then shows that pet hopping at the end of the next turn, and standing still at Animations 0 ms.
- The unit tests in `apps/desktop/test/working-face.test.tsx` cover the mark under each pick, `packages/hermes/test/draw-pet.test.ts` covers the hub's draw, and `apps/desktop/test/bot-panel-new-bot.test.tsx` covers the Draw a pet window.

## How to get to it (user POV)

- Press Ctrl+Comma, open Appearance and pick Replies only under "Show the bot’s work". Send a message to a bot that has a picture.
- Click the bot's pill in the top bar to open its profile, or right-click it in the Bots column and choose Edit…, then press Draw a pet, Draw, and click a pet.

## Driving it with highwing-verify

Preconditions:

- `$H doctor` prints only `ok` lines and the build is current.
- Settings needs `--fake-host`, and a `--fake-host` run takes `--profiles`, `--images` and `--pets` only inside its fixture. Make that fixture once: `$H run --fixture fixtures/delegate.jsonl --profiles fixtures/profiles/rae.json --images fixtures/images/drawn.json --pets fixtures/pets/gallery.json --run working-picture-fixture wait live wait bots quiet`, then use `/tmp/highwing-verify/working-picture-fixture/fixture-edited.jsonl` as `$F` below. The story's chat is a new chat with Emu, the default bot, which has no picture.
- `working-mark <picture|face> <hopping|still>` reads the last working mark of the thread: whether it is the picture (loaded) or the face, its size, and the animations running on it with a duration above 0. Screenshots freeze animations, so this step is what proves the motion.

- **The picture hops.** Run `$H run --fake-host ok --fixture $F --saved remote --pick-file fixtures/pictures/rae.png --theme dark --timeout 30000 --run working-picture wait live press Control+Comma wait settings click button Appearance click radio "Replies only" checked radio "Replies only" click button Close wait live click button "More for Emu" click menuitem Edit… see "Upload picture" click button "Upload picture" avatar "Emu, default bot" picture press Escape type "Message Hermes" @request click button Send wait pet-picture working-mark picture hopping shot picture quiet`. The log says `the working mark is a 44 px picture, hopping (hop 1000 ms), beside "", read out as "Thinking"`, and `picture.aria.txt` still holds `status: Thinking`. Run it again with `--theme light`. On main the same steps fail at `wait pet-picture`, and `picture.png` shows the 22 px hexagon beside "Thinking".
- **No picture.** Run the same without `--pick-file` and the five upload steps, ending `wait pet working-mark face hopping shot face quiet` (`working-picture-face`). The log says `a 22 px face, hopping (hop 1000 ms), beside "Thinking", read out as ""`.
- **A cut-off picture.** Run the picture recipe with `--pick-file fixtures/pictures/truncated.png`, `reached profiles.set_asset '{"name":"default"}' 1` in place of `avatar "Emu, default bot" picture`, and `wait pet pause 1500 working-mark face hopping shot tip quiet` after Send. Main types a picture by its first bytes, so the upload is kept, but the tip keeps the face and "Thinking".
- **Still.** Run the picture recipe with `click slider Animations press Home see "0 ms"` before `click button Close`, and `working-mark picture still` in place of `working-mark picture hopping` (`working-picture-still`). Run it again with `--reduced-motion` and no slider steps, and once more without a picture and with `working-mark face still`. Each log says `still (none)`. On main the face run at 0 ms fails with `hopping (hop 1000 ms)`.
- **A drawn pet hops.** Run `$H run --fake-host ok --fixture $F --saved remote --theme dark --timeout 30000 --run working-picture-pet wait live press Control+Comma wait settings click button Appearance click radio "Replies only" checked radio "Replies only" click button Close wait live avatar "Emu, default bot" letter click button "Details for Emu" see "Draw a pet" click button "Draw a pet" click button Draw see "Hermes is drawing 4 pets. This can take a minute." shot drawing see "Hermes drew 4 pets. Click one to use it." click button "Pet 1" gone dialog "Draw a pet" avatar "Emu, default bot" picture count button "Remove picture" 1 shot drawn press Escape type "Message Hermes" @request click button Send wait pet-picture working-mark picture hopping shot picture called pet.generate '{"prompt":"a helper named Emu","count":4}' 1 called profiles.set_asset '{"name":"default","asset":"avatar"}' 1 called image.generate '{}' 0 quiet`. `drawing.png` shows the four pulsing tiles, `drawn.png` shows the robot in the panel, on Emu's card and on the pill, and `picture.png` shows it at the end of the turn. Run it again with `click slider Animations press Home see "0 ms"` before `click button Close` and `working-mark picture still`, and the log says `still (none)`.
- **Recording.** Run the picture recipe with `--video`, and with `click button "Draw a pet" click button Draw click button "Pet 1" avatar "Emu, default bot" picture` in place of the upload, and `pause 3000 wait settled shot settled` after `working-mark picture hopping`. `video.webm` shows the pet drawn, then hopping until the turn settles with the Done ring.

## Gotchas

- `wait pet` waits for the working face, so a pictured run waits on `wait pet-picture` instead.
- The picture comes from the same cache as the sidebar avatar, so it is usually drawn at once. Until it is, the face shows.
- `called profiles.set_asset` for a new bot counts two calls with `--pets` and `--images fixtures/images/drawn.json`: the face from Create, then the pet. Without `--pets` the gateway refuses `pet.generate`, and the count stays at one.
