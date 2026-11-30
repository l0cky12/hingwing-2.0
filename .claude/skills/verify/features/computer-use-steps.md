# Computer use steps

A `computer_use` step reads as what the bot did: "Captured `screen`", "Clicked element 4", "Typed `hello`". Opening it shows the summary line Hermes wrote ("capture mode=vision 1440x900 app=screen window='Full screen (composited)'"), and the screenshot draws under the title as [Images in the thread](./images.md) says. The step never shows the result's JSON or any of its base64. A call that failed reads "Couldn't capture `screen`" and opens to the error's own words. A call that found no display opens to nothing, and shows the note of [the bot's screen](./computer-view.md), with Start screen when the screen is off, under its title in place of the error. Hermes sends the result as `{"_multimodal": true, "content": [...], "text_summary": …}`, and as `{"output": "<first 32 KiB>", "truncated": true}` once it passes 64 KiB, and Highwing reads the summary from both. A chat reopened from Hermes's stored rows keeps the action and shows no summary and no image, because those rows hold neither. The row stores a tool reached through tool search as a `tool_call` wrapper, and Highwing reads each call it holds as a step of its own.

## Sub-features

- `steps-live` draws a capture whose result was whole, one that arrived as the 32 KiB prefix, and one that found no display, each with its title, its summary or the no-display note, and no base64.
- `steps-reopen` draws the same turn after a restart as three "Captured `screen`" steps with nothing to open, and no step called `tool_call`.
- `steps-parse` is covered by `packages/hermes/test/parse.test.ts` (the whole envelope, the prefix, a prefix cut before its summary, an error with a hint or a few small keys, a failure with more keys kept whole, an image data URL in a result or an error, and a `tool_call` wrapper with one call, several, none, an unreadable one, and each single-call envelope Hermes accepts) and `packages/thread/test/rules.test.ts` (every action's title, a click on an element of a named app, the working and failed verbs, and the record).
- `steps-real` draws a live capture from a real Hermes, and the same chat reopened. Only a `--ssh-host` run reaches one.

## How to get to it (user POV)

- Ask a bot with computer use on to capture its screen. Open the step's row to read the summary.

## Driving it with highwing-verify

Preconditions:

- `$H doctor` prints only `ok` lines and the build is current.
- `fixtures/computer-steps.jsonl` is written by `python3 -I fixtures/make_computer_steps_fixture.py`, from `fixtures/computer-capture.jsonl`. `--check` says whether it is current.

- **Live.** Run `$H run --fixture fixtures/computer-steps.jsonl --run steps-live wait live type "Message Hermes" @request click button Send wait settled click button "/Used 3 tools/" click-at button "Captured screen" 2 said "window='Full screen (busy)'" click-at button "Captured screen" 1 said "window='Full screen (composited)'" see "Couldn't capture screen" see "The machine Hermes runs on has no display, so the bot had no screen to use." unsaid "\$DISPLAY variable not set" unsaid '"error"' unsaid "_multimodal" unsaid "base64" unsaid "truncated" unsaid "iVBOR" unsaid "image_url" shot steps`. `steps.aria.txt` holds three steps, two titled `Captured screen` with an `img "computer_use_8852c18c5a5848f8aa6feedf2d5fc541.png"` and the summary under each, and one titled `Couldn't capture screen` with the no-display note under it (this fixture has no `--display`, so no Start screen), in place of the cua-driver error and the `{"error": …}` JSON it came in. The second step's result reached Highwing as the prefix. Its summary says `window='Full screen (busy)'`, where the first's says `(composited)`. The recipe opens that step alone and asserts that text before it opens the other two, so only the prefix can satisfy it.
- **Reopened.** Run `$H run --fake-host ok --saved local --fixture fixtures/computer-steps.jsonl --run steps-reopen wait live type "Message Hermes" @request click button Send wait settled relaunch wait live click button "/Used 3 tools/" said "Captured screen" count button "/^Captured/" 0 unsaid "tool_call" shot reopened`. `reopened.aria.txt` holds `button "Used 3 tools 3 steps" [expanded]` and then three `Captured` and `code: screen` pairs, none of them a button. The fake machine's gateway outlives the relaunch, so the chat comes back from its stored rows.

## Gotchas

- A step with no summary and no image has no record, so its row is not a button and has no chevron. A reopened step is that.
- `Captured screen` is the title of two steps, so the recipe picks them with `click-at`.
- The summary also says where Hermes saved the screenshot (`shareable screenshot saved to …`), and the other lines are hints for the model. The step shows Hermes's text as it is.
- A group of computer steps is titled "Used N tools".
