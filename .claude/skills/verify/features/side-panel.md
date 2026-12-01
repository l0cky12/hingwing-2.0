# Side panel

The top bar's Side panel button (Ctrl+Shift+B, Cmd+Shift+B on a Mac) shows a panel beside the chat, or hides it when it is up, and the chat stays in view. The panel has a tab for each view that applies to the open chat. The first tab, In this chat, lists the files, images and links that chat made, newest first, from the chat's own stored rows, so a file a newer chat wrote again still lists here. A name opens it in the preview pane and a file has Save…. The panel, the preview pane and the bot's screen share the room beside the chat: opening one closes the other, and closing it gives the room back to the chat. A divider on the room's left edge drags it, Left and Right arrows step it by 16 px, and a double-click resets it. Each holder keeps its own width in `beside-widths.json`, so it survives a restart: the panel between 300 and 720 px (360 at first), and the preview pane and the screen at half the room until dragged. Below 900 px the room covers the chat, with Back to chat.

## Sub-features

- `panel-key` toggles the panel with Ctrl+Shift+B, also while the room covers the chat under 900 px.
- `panel-open` shows the panel on the tab used last in this window, or the first tab that applies, and presses the button. A second press, or Close side panel, hides it.
- `panel-applies` shows only the tabs that apply to the open chat. A chat no tab applies to, such as a new chat before its first message or a group chat, has no Side panel button.
- `panel-in-this-chat` lists what the open chat made, from one `session.transcript` read of that chat, and reads no step of the bot's Library. It reads again as each turn of the chat settles.
- `panel-turns` shares the room: a page Hermes opens takes it from the panel, the panel closes an open page in main, and the screen and the panel take turns.
- `panel-width` drags the divider (`separator "Side panel width"`, `"Preview width"` or `"Screen width"`), steps it with the arrow keys and resets it with a double-click. A width survives a restart.
- `panel-narrow` covers the chat under 900 px, with Back to chat and no divider.
- `panel-forced` draws the selected tab, the pressed button and the focused divider in Highlight under forced colors.

## How to get to it (user POV)

- Open a chat a message made and press the panel button at the right of the top bar.
- Drag the line between the chat and the panel, or Tab to it and press the arrow keys.

## Driving it with highwing-verify

Preconditions:

- `$H doctor` prints only `ok` lines and the build is current.
- The In this chat recipes play `fixtures/profiles/library.json`, whose "Notes" chat of Rae (`local-0302`) patched `notes.md`, a file the newer "Weekly report" chat wrote again. Make its files as [Library](./library.md) says. `N` is `--fixture fixtures/errand.jsonl --profiles fixtures/profiles/library.json --arg highwing://chat/local-0302`.

- **Open, list and close.** Run `$H run $N --run panel-open wait window wait live click button "Side panel" inview button "Save notes.md…" pressed button "Side panel" true count tab "In this chat" 1 called session.transcript '{"session_id":"local-0302"}' 1 called session.list '{"limit":11,"profile":"rae"}' 0 shot panel click button "Close side panel" gone region "Side panel" pressed button "Side panel" false quiet`. `panel.aria.txt` holds `separator "Side panel width"`, `region "Side panel"` with `tablist "Side panel"`, `tab "In this chat" [selected]` and `tabpanel "In this chat"` listing `button "notes.md"`.
- **Width, keys and restart.** Run `$H run $N --run panel-width wait window wait live click button "Side panel" inview button "Save notes.md…" drag separator "Side panel width" -140 0 click separator "Side panel width" focused separator "Side panel width" press ArrowLeft press ArrowLeft press ArrowRight shot keys relaunch wait window wait live click button "Side panel" inview button "Save notes.md…" shot restart dblclick separator "Side panel width" shot reset quiet`. The panel is 360 px, then 500, then 516 in `keys.png` and `restart.png`, and 360 again in `reset.png`. `/tmp/highwing-verify-scratch/<run>/user-data/beside-widths.json` holds `{"panel":516}` at the restart and `{}` after the double-click.
- **Narrow.** Run `$H run $N --size 700x860 --run panel-narrow wait window wait live click button "Side panel" inview button "Save notes.md…" count button "Close side panel" 0 count separator "Side panel width" 0 shot covered click button "Back to chat" gone region "Side panel" wait live quiet`.
- **A turn adds to the list.** Run `$H run --fixture fixtures/errand.jsonl --profiles fixtures/profiles/chats.json --run panel-settle wait live click button "Side panel" see "This chat hasn't made a file, an image or a link yet." type "Message Hermes" @request click button Send wait approval click button "Run once" wait settled shot settled quiet`. `settled.aria.txt` holds `tabpanel "In this chat"` listing `button "notes.md"`, read again as the turn settled.
- **The key while the room covers the chat.** Run `$H run $N --size 700x860 --run panel-key wait window wait live press Control+Shift+B inview button "Save notes.md…" press Control+Shift+B gone region "Side panel" wait live quiet`. The bar is hidden under the panel, and the key still hides it.
- **The preview takes turns.** Run `$H run --fixture fixtures/preview.jsonl --serve fixtures/preview --profiles fixtures/profiles/chats.json --run panel-preview wait live type "Message Hermes" @request click button Send wait preview previewing http://localhost:5173/ drag separator "Preview width" 120 0 shot dragged click button "Side panel" gone region Preview see "In this chat" shot panel click button "Side panel" gone region "Side panel"`. The page follows the divider, 326 px wide in `dragged.png`, and the panel opens at its own 360 px.
- **The screen takes turns.** Run `$H run $N --display fixtures/display/running.json --run panel-screen wait window wait live click button "Bot screen" inview region Screen drag separator "Screen width" 100 0 click button "Side panel" gone region Screen pressed button "Bot screen" false click button "Bot screen" gone region "Side panel" inview region Screen shot screen quiet`. The screen comes back at its own 346 px.
- **Forced colors.** Add `--forced-colors` to the width recipe and stop after `press ArrowRight shot keys`.

## Gotchas

- Under 900 px the chat is hidden, not gone, so `see notes.md` can wait on the thread's hidden copy. Wait on `inview button "Save notes.md…"` instead.
- The ARIA snapshot does not print a separator's value. Read the width from the shots or from `beside-widths.json`.
- `--fixture fixtures/preview.jsonl` alone names no bot, so its chat has no Side panel button. Add `--profiles`.
- A click on the divider focuses it but does not draw the focus line, since `:focus-visible` waits for a key.
