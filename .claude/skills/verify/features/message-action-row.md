# Message action row

Each sent message and each whole reply has one action row: Copy, Reply, Edit message, Regenerate, React and More actions, as the message allows. The row is one toolbar on a sheet surface with a hairline border. On your message it sits against the pill's left edge, level with the pill's bottom. On a reply it sits under the turn, at the cards' left edge. It fades in while the pointer is over the message or keyboard focus is inside the row, and stays while its menu or the reaction picker is open or "Copied" shows. Every button is 28 px and shows its name as a tooltip on hover or keyboard focus. The tooltip sits beside its button, so the pointer can rest on it and a press on it runs nothing. Escape hides it until focus moves or the pointer leaves, and none shows while the picker or the More menu is open. Hover tints a button, a press tints it firmer, keyboard focus draws the ring inside the button, a disabled button is dimmed, and React stays tinted while your reaction is on the reply. The reaction picker opens above React, from its left edge, as More's menu opens from More. Every icon comes from `apps/desktop/src/renderer/chrome/icons.tsx`, and lint refuses an inline `<svg>` or `<path>` in `MessageActions.tsx`, `Copy.tsx` and `Reactions.tsx`.

## Sub-features

- `row-request` shows your message's row beside the pill when you point at the message.
- `row-reply` shows the reply's row under the turn when you point at the reply.
- `row-focus` shows the row and the focused button's tooltip and ring from the keyboard alone.
- `row-react` opens the picker above React and keeps React tinted after you react.
- `row-tooltip` keeps a tooltip under the pointer, ignores a press on it, hides it on Escape, and hides every tooltip while the picker is open.
- `row-themes` draws the row in light, dark and forced colors.

## How to get to it (user POV)

- Replay the errand, send the request and allow the delete. Point at your message, then at the reply. Press Shift+Tab from the message box to reach the reply's row, and press React.

## Driving it with highwing-verify

Preconditions:

- `$H doctor` prints only `ok` lines and the build is current.

- **Light.** Run `$H run --fixture fixtures/errand.jsonl --run row-light wait live type "Message Hermes" @request click button Send wait approval click button "Run once" wait settled hover-shot "make notes.md" request-hover hover-shot "Done. I created" reply-hover click textbox "Message Hermes" press Shift+Tab focused button React press Shift+Tab focused button Regenerate shot reply-focus click-at button React 1 focused button Heart shot react-open press Escape focused button React quiet`. `request-hover.png` shows the row beside the pill, `reply-hover.png` the row under the reply, `reply-focus.png` Regenerate's ring and its "Regenerate" tooltip, and `react-open.png` the six reactions above React.
- **Dark.** Run the same steps with `--theme dark --run row-dark`.
- **Forced colors.** Run `$H run --fixture fixtures/errand.jsonl --forced-colors --run row-forced wait live type "Message Hermes" @request click button Send wait approval click button "Run once" wait settled click textbox "Message Hermes" press Shift+Tab press Shift+Tab focused button Regenerate shot forced-focus hover-shot "make notes.md" forced-request-hover`. Both shots outline the row in the system text color.
- **Tooltips.** Run `$H run --fixture fixtures/errand.jsonl --run row-tooltip wait live type "Message Hermes" @request click button Send wait approval click button "Run once" wait settled point-above button "Copy reply" 14 pause 600 pointer-shot tooltip-held press-pointer pause 300 absent Copied click textbox "Message Hermes" point-above button "Copy reply" -14 pause 600 pointer-shot esc-hover-before press Escape pointer-shot esc-hover-after focused textbox "Message Hermes" click-at button React 1 focused button Heart point-above button "Copy reply" -14 pause 600 pointer-shot picker-copy-hover click button Heart called message.react '{"emoji":"❤️"}' 1`. `tooltip-held.png` shows "Copy reply" with the pointer on it, and nothing was copied. `esc-hover-after.png` shows no tooltip while the message box keeps focus. `picker-copy-hover.png` shows the picker and no tooltip.
- **Reacted.** Run `$H run --fixture fixtures/panels.jsonl --acted-elsewhere --window-makes message.react,process.kill,session.control:goal.pause --timeout 20000 --run row-reacted wait live type "Message Hermes" @request click button Send said "release.md lists the two changes" type "Message Hermes" "Add the release date to release.md." click button Send said "release is next Friday" gone button Stop click-at button React 1 click button "Thumbs up" called message.react '{"emoji":"👍"}' 1 count button "Remove your 👍" 1 hover-shot "release.md lists the two changes" reacted-hover`. `reacted-hover.png` shows the 👍 chip and a tinted React button.

## Gotchas

- `shot` moves the pointer off the page, so the row is transparent in a plain shot. Use `hover-shot` for a pointer state, or put keyboard focus in the row.
- The row fades without moving. More closes its menu when a scroll finds the button moved, so a row that slid in on hover closed the menu that a click opened during the slide.
- The panels story sends the reaction's result only after its second turn, so react after "release is next Friday".
