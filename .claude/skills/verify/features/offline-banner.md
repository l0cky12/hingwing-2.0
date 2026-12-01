# Offline banner

When the link to Hermes is not online, a banner under the top bar says why. If the user can help, it carries a button: Retry when the link is blocked, Start Hermes when Hermes isn't running, or Sign in when the sign-in to a gateway address is missing or has ended and an address is saved. With no address saved, that button is Retry. The thread stays on screen. A running turn's end turns graphite with "Paused while Highwing is disconnected." Send, "Send options", Stop and the approval buttons are disabled, and the draft is kept. The banner goes when the link comes back.

## Sub-features

- `offline-blocked` shows "Highwing can't find the hermes command." with Retry when Hermes is missing.
- `offline-signed-out` shows the Sign in button, which opens the Connection screen and checks the saved address. [Connect by URL](./connect-by-url.md) drives it.
- `offline-dropped` shows "Reconnecting to Hermes." with no button after the socket drops, with the buttons disabled.
- `offline-recovered` removes the banner and makes the approval card answerable again after the redial.
- `offline-upgrade-stalls` shows "Reconnecting to Hermes." 10 s after a dial whose WebSocket upgrade the gateway takes and never answers.

## How to get to it (user POV)

- Start Highwing on a machine without Hermes, or lose the connection to the gateway while a chat is open.

## Driving it with highwing-verify

- **Blocked.** Run `$H run --fake-host hermes-not-found --saved local --run offline-missing wait window wait offline shot offline-missing see "Highwing can't find the hermes command." click button Retry wait offline`. The saved connection is this computer, and the fake machine has no `hermes`. The banner holds its words and a Retry button, and is still there after Retry.
- **Dropped.** Run `$H run --fixture fixtures/errand.jsonl --drop-after approval.request --run offline-drop wait live type "Message Hermes" @request click button Send wait offline shot offline-drop see "Reconnecting to Hermes." disabled button "Run once" disabled button Send wait approval shot approval-back`. `offline-drop.png` shows the banner, the greyed-out card and buttons, and the paused end. `approval-back.png` shows the card answerable with no banner.

- **Upgrade never answered.** Run `$H run --fake-webapp upgrade-stalls --timeout 30000 --run offline-upgrade-stalls wait setup click radio Web type "Gateway address" @webapp click button Connect wait intro click button Skip wait offline shot offline-upgrade-stalls see "Reconnecting to Hermes."`. The setup check's upgrade goes through, and every later one is held open with no answer. `steps.log` shows the banner about 10 s after Skip.

## Gotchas

- The dropped state lasts about 1 s, until the first redial. Put `shot` and the `disabled` checks right after `wait offline`.
- `--fake-host hermes-not-found --saved local` is the safe way to see the blocked banner on this machine. The app's whole `PATH` is the fake bin directory, so it cannot find the real `hermes`.
- No banner shows while the link is still `connecting` at launch. That matches `banner()` in `docs/design/sketch/usage.ts`.
