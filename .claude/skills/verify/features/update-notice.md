# Update notice

On launch and every 6 hours, Highwing asks GitHub's `releases/latest` whether a newer version is out. When one is, a notice under the top bar says "Highwing X.Y.Z is available.", with the install step (`sudo pacman -Syu`, then restart), What changed (the release notes, drawn as markdown), Release page (opens in the browser) and Dismiss. Dismiss holds for that version only. Highwing never installs anything. Settings, About, has the Check for updates switch, the running version, the last result in words and Check now. A failed check shows there, never as a banner, and the installed version keeps working.

## Sub-features

- `update-available` shows the notice for a newer release, with the notes opened by What changed and shut by Hide what changed.
- `update-dismiss` removes the notice with Dismiss.
- `update-failed` shows "Highwing couldn't check for updates because it is offline." in Settings for no network, the rate-limit words for a 403 with none left, and "couldn't read the answer" for a cut-off reply. No banner shows for any of them.
- `update-current` shows "Highwing is up to date." for a release no newer than the running one, and for GitHub's 404 when no release exists yet.
- `update-off` turns the check off from Settings, which removes the notice and Check now and shows "Checking for updates is off."

## How to get to it (user POV)

- A new release is published while Highwing runs on an older one. Settings, About, Check for updates.

## Driving it with highwing-verify

`--release` serves the feed from a local server, so no run reaches GitHub. Every run sets one, `none` by default. The app is at 0.1.0. A run needs a chat screen, so it takes `--fake-host ok --saved remote`.

- **Notice and notes.** `$H run --fake-host ok --saved remote --release 0.2.0 --video --run upd442-notice wait live see "Highwing 0.2.0 is available." shot notice click button "What changed" see "Faster chats." shot notes click button Dismiss gone status Update shot dismissed`. `notes.png` shows the heading, the list and the link of the notes under the buttons.
- **Offline.** `$H run --fake-host ok --saved remote --release offline --run upd442-offline wait live click button "/^Hermes on/" wait settings click button About see "because it is offline" gone status Update shot settings-offline`. The offline feed is a closed port.
- **Rate limit.** The same with `--release rate-limited` and `see "GitHub asked it to wait"`.
- **Switch off.** `$H run --fake-host ok --saved remote --release 0.2.0 --run upd442-off wait live see "Highwing 0.2.0 is available." click button "/^Hermes on/" wait settings click button About click switch "Check for updates" see "Checking for updates is off." gone button "Check now" click button Close gone status Update`.
- **Off at launch.** `--update-check off --release 0.2.0` and open About: the switch is off and `release.log` in the evidence folder is empty.

## Gotchas

- The notice is `role="status"` named Update, so wait for it with `see` or `gone status Update`, not `region`.
- `release.log` lists each request the app made to the fake feed, with its Accept header, `application/vnd.github+json`.
- A version of `0.1.0` or lower shows "Highwing is up to date."
