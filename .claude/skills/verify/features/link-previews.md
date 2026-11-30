# Link previews in replies

Resting the pointer on a web link in a reply for 350 ms, or giving it keyboard focus, shows a card under the link: the page title, then the site's icon, its name and the host the link landed on after its redirects. Nothing is drawn while main asks. A link whose page fails, or that main refuses, shows its plain URL in the card. The pointer can move onto the card and rest there, a leave hides it after 150 ms, and Escape closes it. A press still opens the Preview / Open in browser menu.

Main fetches the page head only for the link asked about, through `webGet` (`apps/desktop/src/main/web-get.ts`): no cookies, each redirect judged before it is followed, and only http and https. `linkCards` (`apps/desktop/src/main/link-cards.ts`) caps the head at 256 KiB and an icon at 128 KiB, keeps 200 pages and 100 icons, and shares a read in flight. Settings › Chat › **Show link previews** turns it off, and then main fetches nothing. A fixture run lets main fetch loopback pages only, so the real code reads the `--serve` folder and every other link fails without leaving the machine.

## Sub-features

- `link-preview-light` and `link-preview-dark` hover the first link and show "Fixture page A" with its icon, "Fixture Site" and the served host. The served folder was asked for that page and its icon and nothing else.
- `link-preview-keys` reaches the links with Shift+Tab. Keyboard focus shows the same card. A dead link shows its URL, a redirect to `file:` is refused after one request and shows its URL, and a redirect inside the folder shows the page it landed on. Escape closes the card.
- `link-preview-off` writes the setting off before launch. Resting on a link draws nothing and the served folder is asked for nothing.
- `link-preview-switch` turns the switch off in Settings, and it is still off after a relaunch.
- `link-card-retarget` rests on a bare URL while its reply still streams. When the URL grows, the card drops the page it drew and shows the new one.
- `link-card-scrolled-away` shows a link's card by keyboard focus, scrolls the link out of the window, and the card goes. It comes back when the link does.
- `link-preview-unit` holds the rules in `apps/desktop/test/link-cards.test.ts`, `web-get.test.ts`, `link-card.test.tsx`, `ipc.test.ts`, `preferences.test.ts`, `popup-menu.test.tsx`, `link-previews-settings.test.tsx` and `settings-view.test.ts`, not a run.

## How to get to it (user POV)

- Run `HIGHWING_FIXTURE=$PWD/fixtures/link-previews.jsonl pnpm --filter @highwing/desktop start` from the repo root, send any message, and rest the pointer on a link in the reply. Without a server on `localhost:5173` every card shows its URL.

## Driving it with highwing-verify

Preconditions:

- `$H doctor` prints only `ok` lines and the build is current.
- `fixtures/link-previews.jsonl` comes from `python3 -I fixtures/make_link_previews_fixture.py`. `--check` fails when the file is not what the script writes.
- `fixtures/link-previews/` holds `a.html` (a title, `og:site_name` "Fixture Site" and `icon-a.png`), `b.html` (a title and no icon, so `/favicon.ico` is asked for and is a 404) and `c.html`. No link's text holds its page's title, so `see "Fixture page A"` can only match the card.
- `fixtures/link-card-stream.jsonl` comes from `python3 -I fixtures/make_link_card_stream_fixture.py`, which takes `--check` too. Its reply links `a broken redirect` (`/to/%0D%0Aevil`), then a bare URL that stops for 6 s at `/docs/` and again for 6 s at `/docs/guide.html`, then a list of 30 parts that leaves room to scroll. `fixtures/link-previews/docs/` holds `index.html` ("Docs home") and `guide.html` ("The guide").
- Set `B='--fixture fixtures/link-previews.jsonl --serve fixtures/link-previews'` and `PRE='wait live type "Message Hermes" @request click button Send wait settled'`.

Recipes:

- **Light.** Run `$H run $B --theme light --run link-preview-light PRE served - hover link "the first page" see "Fixture page A" see "Fixture Site" pointer-shot link-preview-light served /a.html /icon-a.png`. `link-preview-light.png` shows the card under "the first page", from its left edge: "Fixture page A" over the teal icon, "Fixture Site" and `127.0.0.1:<port>`. The final `served` holds to the end of the run, so no other page was asked for.
- **Dark, and resting on the card.** Run `$H run $B --theme dark --run link-preview-dark PRE served - hover link "the first page" see "Fixture page A" see "Fixture Site" pointer-shot link-preview-dark hover tooltip "/^Fixture page A/" pause 400 see "Fixture page A" hover link "the third page" pause 100 hover link "the first page" see "Fixture page A" served /a.html /icon-a.png`. The card keeps the dark sheet and ink. It stays up with the pointer on it, "the third page" is passed over too soon to be asked for, and a second hover of the first link is answered from main's cache.
- **Keyboard, failure and redirects.** Run `$H run $B --theme light --run link-preview-keys PRE click textbox "Message Hermes" press Shift+Tab focused button React press Shift+Tab press Shift+Tab press Shift+Tab focused button "Copy reply" press Shift+Tab focused link "a dead link" see "http://unreachable.invalid/" pointer-shot link-preview-failed press Shift+Tab focused link "a trap" see "/to/file%3A%2F%2F%2Fetc%2Fhostname" pointer-shot link-preview-trap press Shift+Tab focused link "a moved page" see "Fixture page B" pointer-shot link-preview-keys press Escape absent "Fixture page B" served /to/file%3A%2F%2F%2Fetc%2Fhostname /to/%2Fb.html /b.html /favicon.ico`. The dead link is never fetched, since a fixture run fetches loopback only. The trap's 302 is served once and its `file:` hop is never followed. The moved page lands on `b.html`, whose card has no icon.
- **The menu keeps the card away.** Run `$H run $B --theme light --run link-preview-menu PRE click link "the first page" see Preview hover-shot "Start with" away hover button Preview pause 1200 absent "Fixture page A" pointer-shot link-preview-menu press Escape gone button Preview hover link "the third page" see "Fixture page C"`. While the Preview / Open in browser menu is open, no card is drawn, even after the pointer leaves the link and comes back onto the menu. Once the menu closes, another link shows its card.
- **Off.** Run `$H run $B --link-previews off --run link-preview-off PRE hover link "the first page" pause 1500 absent "Fixture page A" pointer-shot link-preview-off served -`. `link-preview-off.png` shows the reply with no card, and `served.log` is empty.
- **A URL that grows under its card.** Run `$H run --fixture fixtures/link-card-stream.jsonl --serve fixtures/link-previews --theme light --run link-card-retarget wait live type "Message Hermes" @request click button Send hover link "/docs\/$/" see "Docs home" see "docs/guide.html" pause 1500 pointer-shot link-card-retarget see "The guide"`. The pointer rests on the URL while it reads `/docs/`, and the card shows "Docs home". Once the URL reads `/docs/guide.html`, `link-card-retarget.png` shows "The guide" under it, not "Docs home".
- **A link scrolled out of view.** Run `$H run --fixture fixtures/link-card-stream.jsonl --serve fixtures/link-previews --theme light --run link-card-scrolled-away wait live type "Message Hermes" @request click button Send wait settled click textbox "Message Hermes" press Shift+Tab focused button React press Shift+Tab press Shift+Tab press Shift+Tab focused button "Copy reply" press Shift+Tab focused link "/guide\.html$/" pause 900 count tooltip "/^The guide/" 1 wheel button "Copy reply" 3000 pause 600 gone tooltip "/^The guide/" pointer-shot link-card-scrolled-away wheel button "Copy reply" -3000 pause 600 count tooltip "/^The guide/" 1`. `link-card-scrolled-away.png` shows the end of the list with no card at the window's top edge. Before the fix the card stayed there, over "10. Read part 10 of the guide.". `see "The guide"` cannot tell, since the list's lines hold those words.
- **The switch.** Run `$H run --fake-host ok --saved remote --run link-preview-switch wait live click button "/^Hermes on/" wait settings click button Chat switched switch "Show link previews" on click switch "Show link previews" switched switch "Show link previews" off click button Close wait live relaunch wait live click button "/^Hermes on/" wait settings click button Chat switched switch "Show link previews" off shot link-preview-switch`. `link-preview-switch.png` shows the Chat page with Follow-up behavior and the switch off under it. Settings exists only with `--fake-host`, and `--serve` is refused there, so this run cannot also show that the folder stays quiet. The off recipe shows that.

## Gotchas

- The card is a portal on `document.body`, outside the thread, so `said` cannot see its words. Use `see`.
- `served` compares the paths as the server got them, still percent-encoded, as a multiset. Write `/to/%2Fb.html`, not `/to//b.html`.
- The off and dark recipes use `pause` because the time is the point: the card would have appeared, or closed, within it.
