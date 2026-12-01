# Needs you

The Needs you view lists every chat, in every listed bot, where Hermes waits on the user for an approval or an answer. It takes the chat's place, with the Bots or Chats column kept at its left, as the Tasks view does. Each row names the chat, its bot with the bot's face, and how long it has waited. The row a chat most recently began to wait in comes first. A row is a button that opens its chat, and the view then closes.

A chat Highwing has attached shows its approval or question card under its row, the same card its thread draws, so it is answered in place with the same buttons and keys. Answering removes the row. A chat Highwing has not attached shows no card, since its request reaches Highwing only when the chat opens. Rows come from `session.active_list`, asked of each bot, and from the attached chats, so they come and go with no reload, and a muted bot's waits are listed too.

Highwing times a wait from the moment it saw the chat begin to wait. A chat that was already waiting when Highwing first looked says "Waiting" with no time. With nothing waiting the view says "Nothing is waiting on you." On a Hermes without `session.active_list`, or through a socket that reaches one profile, it lists the attached chats only and says "This Hermes can't list the chats that wait in the background, so a wait in a chat you haven't opened doesn't show here."

The sidebar's foot has two buttons above the Hermes button, Needs you and Tasks, in bot mode, chat mode and the compact sidebar. Needs you carries the count of waiting chats as a badge and in its name, such as "Needs you, 2 chats waiting". Each button opens its view and closes it again, and is pressed while its view shows. Ctrl+Shift+Y (Cmd+Shift+Y on a Mac) opens Needs you, and the command palette has Needs you and Tasks actions.

## Sub-features

- `needs-you-lists` lists a chat waiting in a bot no window opened beside the open chat's approval, newest first, with the badge counting both.
- `needs-you-answers` answers the attached chat's approval on its card, which removes its row and lowers the badge.
- `needs-you-opens` opens the other row's chat in its bot, where the approval shows, and closes the view.
- `needs-you-empty` says nothing is waiting, in one line.
- `needs-you-attached-only` says waits in other chats can't be seen, on a socket that reaches one profile.
- `needs-you-no-roster` lists the open chat's wait with no face on a Hermes that lists no bots.
- `needs-you-buttons` shows both buttons in chat mode and in the compact sidebar, and opens Tasks from its button.
- `needs-you-keys` opens the view from the palette and with Ctrl+Shift+Y, with focus on its heading so Tab reaches the first row, and the sheet lists the shortcut under Windows.

## How to get to it (user POV)

- Click Needs you at the foot of the sidebar, or press Ctrl+Shift+Y, or pick Needs you in the command palette (Ctrl+K).
- Answer a card in place, or click a row to open its chat. Close, the button again, or a chat picked in the left column goes back to the chat.

## Driving it with highwing-verify

Preconditions:

- `A` is `--fixture fixtures/errand.jsonl --profiles fixtures/profiles/activity.json --size 1440x900`. Research then holds "Send invoice reminder", a chat that waits on an approval and that no window has opened, so only `session.active_list` can say so. Sending `@request` to Emu makes the open chat wait on its own approval, which Highwing holds.
- The Needs you button's name carries the count, so click it as `button "/^Needs you/"` and check the count as `count button "Needs you, 2 chats waiting" 1`. A row is `button "/^Open <title>/"`.
- While the view shows, the chat is hidden and out of the accessibility tree, so `count button "Run once" 1` counts the card in the view alone.

- **List, answer in place, open the other.** Run `$H run $A --run needs-you wait live wait bots activity Research waiting type "Message Hermes" @request click button Send wait approval count button "Needs you, 2 chats waiting" 1 click button "/^Needs you/" count heading "Needs you" 1 count button "/^Open Untitled chat, Emu/" 1 count button "Open Send invoice reminder, Research, Waiting" 1 count button "Run once" 1 shot needs-you click button "Run once" count button "/^Open Untitled chat/" 0 count button "Needs you, 1 chat waiting" 1 shot answered click button "/^Open Send invoice reminder/" current button Research wait approval count heading "Needs you" 0 shot opened`. The story's chat has no title in the fixture, so its row reads "Untitled chat". Emu's row comes first because Highwing saw it begin to wait, and Research's says "Waiting" with no time because it was waiting at launch. In `needs-you.aria.txt` the `group "Run this command?"` sits in Emu's list item and Research's holds its button alone.
- **Nothing waiting.** Run `$H run --fixture fixtures/errand.jsonl --profiles fixtures/profiles/roster.json --size 1440x900 --run needs-you-empty wait live wait bots count button "Needs you, nothing waiting" 1 click button "/^Needs you/" see "Nothing is waiting on you." shot empty`.
- **Only attached chats.** Run `$H run --fixture fixtures/errand.jsonl --profiles fixtures/profiles/roster.json --bound --size 1440x900 --run needs-you-bound wait live type "Message Hermes" @request click button Send wait approval click button "/^Needs you/" see "This Hermes can’t list the chats that wait in the background" count button "Run once" 1 shot bound`. `--bound` plays a socket that reaches one profile, which Highwing asks for no live chats. `packages/hermes/test/bot-activity.test.ts` proves the same for a Hermes that refuses `session.active_list`.
- **No roster.** Run `$H run --fixture fixtures/errand.jsonl --size 1440x900 --run needs-you-older wait live type "Message Hermes" @request click button Send wait approval click button "/^Needs you/" count button "/^Open Untitled chat, Waiting/" 1 count button "Run once" 1 shot older click button "Run once" see "Nothing is waiting on you."`. The row names no bot and draws no face.
- **Chat mode, the compact sidebar and Tasks.** Run `$H run $A --mode chats --run needs-you-chats wait live count button "Needs you, 1 chat waiting" 1 click button "/^Needs you/" shot chats-mode click button "/^Open Send invoice reminder/" wait approval`, then `$H run $A --run needs-you-compact wait live wait bots activity Research waiting click button "/^Needs you/" click button "Compact sidebar" count button "Needs you, 1 chat waiting" 1 shot compact click button Tasks count heading Tasks 1 click button Tasks count heading Tasks 0`. In the compact sidebar the two buttons show their icons alone, with the badge on the icon's corner.
- **Palette and keys.** Run `$H run $A --run needs-you-keys wait live wait bots press Control+k type "Search chats, bots and actions" needs shot palette press Enter focused heading "Needs you" press Tab focused button "/^Open Send invoice reminder/" press Control+Shift+t count heading Tasks 1 press Control+Shift+y count heading "Needs you" 1 press Control+/ see "Needs you" shot sheet`. The palette row shows Ctrl+Shift+Y. Opened from the keyboard, the view takes focus on its heading, since the chat that held it is hidden. A click on the sidebar's button keeps focus on the button.

## Gotchas

- A fixture run's Hermes is new at each launch, so a chat that waits at launch never has a time. Only a wait the run itself starts, such as Emu's, says "Waiting under a minute".
- "Tasks" is the button, the bar's title and the view's heading, so `see Tasks` matches three places and times out. Use `count heading Tasks 1`.
- A card in the view watches its chat as a window does, so Hermes reads that chat as shown while the view is open.
- The tray reads the same rows. See [Tray](./tray.md).
