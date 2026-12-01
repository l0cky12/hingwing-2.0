# Failed turn words

A turn that Hermes ends with `status: "error"` ends in brick words. For a code Highwing knows, such as `auth_permanent`, the words are a short line, and Hermes's own text sits under it, selectable. A text of more than 160 characters, or with a line break, folds behind a "Details" button that opens with Enter or Space. A text that says what the line says, or is empty, shows no second line. A code Highwing does not know, or no code, shows Hermes's text as the one line. The desktop alert "Turn failed" says Hermes's text on one line, cut at 140 characters, and says the code's line only when Hermes gave no text.

## Sub-features

- `failed-words-detail` shows Hermes's text under the line of a known code, folded behind Details when long.
- `failed-words-keyboard` reaches Details with Tab and opens it with Enter, and the opened text is in the ARIA snapshot.
- `failed-words-find` finds words in Hermes's text with Ctrl+F and opens a folded Details for the match.
- `failed-words-alert` words the desktop alert in Hermes's text on one line.
- `failed-words-remedy` keeps "Start a new chat" under a refused message of a scheduled job's chat ([Scheduled-job chats](./scheduled-job-chats.md)).

## How to get to it (user POV)

- Run a turn on a Hermes whose model provider package is missing. The turn ends in the short line, and Details holds the real cause and the command that installs it.

## Driving it with highwing-verify

Preconditions:

- `python3 fixtures/make_failed_errand_fixture.py` writes `fixtures/errand-failed.jsonl`, `fixtures/errand.jsonl` with its last turn ending `auth_permanent` and a text that names a missing package.

- **Details by keyboard.** Run `$H run --fixture fixtures/errand-failed.jsonl --chat-only --theme light --run failed-words wait live type "Message Hermes" @request click button Send wait approval click button "Run once" see "Hermes couldn't sign in to its model provider" shot closed click textbox "Message Hermes" press Shift+Tab press Shift+Tab press Shift+Tab focused button Details press Enter see "Install it with: uv pip install" shot details`. `closed.aria.txt` holds `button "Details"` with no `[expanded]` and no paragraph under it. `details.aria.txt` holds `button "Details" [expanded]` and the paragraph `Provider 'anthropic' needs the Python package`. Add `--theme dark` for the dark shots.
- **Find opens Details.** After the closed state, `press Control+f type "Find in chat" "restart the gateway" press Enter see "Then restart the gateway: hermes gateway restart"`. The match opens Details.
- **Alert.** Add `blur` after `click button "Run once"` and `notified "Turn failed" 1`. `notices.jsonl` holds one `failed` notice whose body starts `Provider 'anthropic' needs the Python package` and is at most 140 characters.

## Gotchas

- A `--video` run pauses 700 ms after each step, so the turn ends while the window still has focus and sends no alert. Check the alert in a run without `--video`.
- Three Shift+Tab presses from the composer reach Details only while the turn has the copy buttons it has in `errand-failed.jsonl`. Check with `focused button Details` rather than counting.
