# Message action row

Each sent message and each whole reply has one action row: Copy, Reply, Edit message, Regenerate, React and More actions, as the message allows. The row is one toolbar on a sheet surface with a hairline border. On your message it sits against the pill's left edge, level with the pill's bottom. On a reply it sits under the turn, at the cards' left edge. It fades in while the pointer is over the message or keyboard focus is inside the row, and stays while its menu or the reaction picker is open or "Copied" shows. Every button is 28 px and shows its name as a tooltip on hover or keyboard focus. Hover tints a button, a press tints it firmer, keyboard focus draws the ring inside the button, a disabled button is dimmed, and React stays tinted while your reaction is on the reply. The reaction picker opens above the row, from its left edge. Every icon comes from `apps/desktop/src/renderer/chrome/icons.tsx`, and lint refuses an inline `<svg>` or `<path>` in `MessageActions.tsx`, `Copy.tsx` and `Reactions.tsx`.

## Sub-features

- `row-request` shows your message's row beside the pill when you point at the message.
- `row-reply` shows the reply's row under the turn when you point at the reply.
- `row-focus` shows the row and the focused button's tooltip and ring from the keyboard alone.
- `row-react` opens the picker above the row and keeps React tinted after you react.
- `row-themes` draws the row in light, dark and forced colors.

## How to get to it (user POV)

- Replay the errand, send the request and allow the delete. Point at your message, then at the reply. Press Shift+Tab from the message box to reach the reply's row, and press React.

## Driving it with highwing-verify

Preconditions:

- `$H doctor` prints only `ok` lines and the build is current.

- **Light.** Run `$H run --fixture fixtures/errand.jsonl --run row-light wait live type "Message Hermes" @request click button Send wait approval click button "Run once" wait settled hover-shot "make notes.md" request-hover hover-shot "Done. I created" reply-hover click textbox "Message Hermes" press Shift+Tab focused button React press Shift+Tab focused button Regenerate shot reply-focus click-at button React 1 focused button Heart shot react-open press Escape focused button React quiet`. `request-hover.png` shows the row beside the pill, `reply-hover.png` the row under the reply, `reply-focus.png` Regenerate's ring and its "Regenerate" tooltip, and `react-open.png` the six reactions above the row.
- **Dark.** Run the same steps with `--theme dark --run row-dark`.
- **Forced colors.** Run `$H run --fixture fixtures/errand.jsonl --forced-colors --run row-forced wait live type "Message Hermes" @request click button Send wait approval click button "Run once" wait settled click textbox "Message Hermes" press Shift+Tab press Shift+Tab focused button Regenerate shot forced-focus hover-shot "make notes.md" forced-request-hover`. Both shots outline the row in the system text color.
- **Reacted.** Run `$H run --fixture fixtures/panels.jsonl --acted-elsewhere --window-makes message.react,process.kill,session.control:goal.pause --timeout 20000 --run row-reacted wait live type "Message Hermes" @request click button Send said "release.md lists the two changes" type "Message Hermes" "Add the release date to release.md." click button Send said "release is next Friday" gone button Stop click-at button React 1 click button "Thumbs up" called message.react '{"emoji":"👍"}' 1 count button "Remove your 👍" 1 hover-shot "release.md lists the two changes" reacted-hover`. `reacted-hover.png` shows the 👍 chip and a tinted React button.

## Gotchas

- `shot` moves the pointer off the page, so the row is transparent in a plain shot. Use `hover-shot` for a pointer state, or put keyboard focus in the row.
- The row fades without moving. More closes its menu when a scroll finds the button moved, so a row that slid in on hover closed the menu that a click opened during the slide.
- The panels story sends the reaction's result only after its second turn, so react after "release is next Friday".
