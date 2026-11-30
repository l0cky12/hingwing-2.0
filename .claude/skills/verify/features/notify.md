# Notifications

Main tells the user about news in a chat or a scheduled job, as Hermes Desktop does. Each notice is about one kind of event:

- **Approval needed.** A running turn waits on an approval. The body is the command.
- **Input needed.** A chat waits on an answer: a question, a password or a secret, or another request Hermes holds open.
- **Response ready.** A turn completed or was stopped. It says "Hermes finished" with the first 140 characters of the reply, or "Message complete." when no reply follows the turn's last step.
- **Turn failed.** A turn failed. It says "Turn failed" with the words the thread shows.
- **Background task finished.** Hermes said a background process ended (`status.update` kind `process` with a title such as `Background Process Finished: npm test`). The body is that title. A watch match, a heartbeat, a subagent or a kanban line is not an end. Only `tui_gateway` sends that line. Under the canonical gateway a process's end starts a turn of its own whose `message.start` carries `display_kind: "process_complete"` and the same title, and that start is this notice. The turn's own end is a Response ready notice as usual.
- **Scheduled job finished.** A job of the home profile ran. Main lists the jobs with `cron.manage` on every new socket and on `cron.changed`. The first list is where runs are counted from. A later run says "Scheduled job finished" with the job's name, or "Scheduled job failed" with its name and error.
- **Credit alerts.** Hermes showed a notice whose key starts `credits.`, heard live. It says "Credit alert" with the notice's words.

Main shows each notice once, at its first sight, and `routeOf` in `apps/desktop/src/main/notify.ts` decides where:

- A notice about the chat on screen goes nowhere. A chat is on screen when it is the shown chat, no Settings, setup screen or first-run intro covers it, and a Highwing window has focus. A notice first seen on screen never shows later.
- While a Highwing window has focus, the rest show as toasts in a stack at the window's top right, over Settings too, when "Show notifications inside Highwing" is on. A toast lasts about 6 s, at most 3 show at once, and a click on it opens its chat. Its Close button drops it. No desktop alert shows while the window has focus.
- While no window has focus, a desktop alert shows when "Enable notifications" is on and so is the kind's own switch. A click raises the window and opens the chat. A job's click only raises the window, since Hermes names no chat for a job's run.

The hub keeps a chat attached while Hermes last listed one of its background processes running, and lists them again when one ends, so a process's end reaches its notice after the user moves to another chat. A kind switched off is not shown when it is switched on later. Main owns the notices, so two windows never show one twice.

Every finished reply also plays the completion cue, in any chat, on screen or not, unless "Mute interface sounds" is on. A failed turn plays none. Main counts each cue in the `cue` topic and the window plays the picked preset (Chime, Bell or Blip) with Web Audio when the count rises. Mute also makes each desktop alert silent.

Settings → Notifications holds "Enable notifications", one switch per kind under it (disabled while it is off), "Send test notification", and "Show notifications inside Highwing". "Send test notification" sends one desktop alert, titled "Test notification", straight to the desktop whatever the switches say and wherever the user is looking. Settings → Sounds holds "Mute interface sounds" and "Completion sound" with its Preview, which plays the picked preset even while muted. The switches are kept in `notices.json` and the sounds in `sounds.json` in the user-data directory. A `notices.json` from before the per-kind switches keeps each off group: approvals and questions become Approval needed and Input needed, finished replies become Response ready, Turn failed and Background task finished, and scheduled jobs become Scheduled job finished.

## Sub-features

- `notify-done` alerts once when the shown chat's turn ends while the window is blurred, and plays the cue.
- `notify-focused` shows nothing when the shown chat's turn ends while the window has focus, and still plays the cue.
- `notify-approval` alerts an approval once while the window is blurred.
- `notify-toast` toasts a turn that ends in another bot's chat while the window has focus, alerts nothing, and opens that chat on a click of the toast.
- `notify-settings` toasts an approval in the shown chat while Settings covers it, and its Close drops it.
- `notify-job` alerts a scheduled job's run while the window is blurred, and toasts it while the window has focus.
- `notify-switch` shows no "Hermes finished" alert once "Response ready" is off, still alerts an approval, and the switch stays off when Settings opens again.
- `notify-master` shows no alert while "Enable notifications" is off, disables each kind's switch, still sends the test alert, and plays no cue while muted.
- `notify-cue` plays the preset picked under Sounds.
- `notify-preview` keeps a toast clear of a web page in the preview, since main draws the page over the window: left of a page in the pane, and over the chat when a page opened full window leaves the chat on the right.
- `notify-quiet` stays quiet for history loaded at open, for an end delivered by replay or catch-up, and for a turn that ended while Highwing was away. The unit tests in `apps/desktop/test/notify.test.ts` cover these, with a failed turn, a click, a background process's end, a credit notice, the routing table, the toast stack's limits and a connection that was replaced. `apps/desktop/test/notify-hermes.test.ts` drives each kind through the real hub on the scripted gateway.

## How to get to it (user POV)

- Send a message, switch to another app before the reply ends, and wait for the desktop alert. Switch to another bot instead, and a toast shows in the window.
- Settings → Notifications holds the switches and the test button. Settings → Sounds holds mute and the completion sound.

## Driving it with highwing-verify

Preconditions:

- Every run sets `HIGHWING_NOTIFY_LOG` to `notices.jsonl` in the evidence directory, so main records each desktop alert there as a JSON line (`kind`, `key`, `opens`, `title`, `body`) and each completion cue as `{"kind":"cue","cue":"chime"}`, and shows and plays nothing. `notified` counts alerts by title and `cued` counts cues by preset. Toasts show in the ARIA snapshot as buttons inside a `status` region. `wait toast` waits for the first.
- Make the jobs fixture once: `$H run --fixture fixtures/errand.jsonl --profiles fixtures/profiles/jobs.json --run notify-fixture wait live wait bots`. Then set `F=/tmp/highwing-verify/notify-fixture/fixture-edited.jsonl`. `fixtures/profiles/jobs.json` is the roster of `roster.json` with a top-level `cron` key: one job, Morning digest, that runs 4 s after the first `cron.manage` list.

- **Blurred.** Run `$H run --fixture fixtures/errand.jsonl --run notify-done wait live type "Message Hermes" @request click button Send wait approval blur click button "Run once" wait settled notified "Hermes finished" 1 cued chime 1 shot settled`. `steps.log` logs the recorded notice: kind `reply`, the story's session id in `opens`, the title `Hermes finished` and a body that starts `Done. I created`. It ends in `PASS`.
- **Focused.** Run `$H run --fixture fixtures/errand.jsonl --run notify-focused wait live type "Message Hermes" @request click button Send wait approval click button "Run once" wait settled cued chime 1 count button "/^Hermes finished/" 0 shot settled notified "Hermes finished" 0`. The count is checked again at the end of the run, after the shot.
- **An approval.** Run `$H run --fake-host ok --fixture $F --saved remote --run notify-approval wait live wait bots type "Message Hermes" @request click button Send blur wait approval notified "Approval needed" 1`. The notice's body is the command.
- **A toast for another chat.** Run `$H run --fake-host ok --fixture $F --saved remote --run notify-toast wait live wait bots type "Message Hermes" @request click button Send wait approval click button "Run once" click button Research wait live see "Hermes finished" count button "/^Hermes finished/" 1 shot toast notified "Hermes finished" 0 click button "/^Hermes finished/" gone button "/^Hermes finished/" see "Done. I created" shot opened`. The window keeps focus throughout, and `opened.png` shows the story's chat.
- **Settings over the chat.** Run `$H run --fake-host ok --fixture $F --saved remote --run notify-settings wait live wait bots type "Message Hermes" @request click button Send click button "/^Hermes on/" wait settings wait toast count button "/^Approval needed/" 1 notified "Approval needed" 0 shot toast-over-settings click button "Close notification" gone button "/^Approval needed/"`. The approval reaches the shown chat after Settings opens, and the window keeps focus.
- **A scheduled job.** Run `$H run --fake-host ok --fixture $F --saved remote --run notify-job wait live blur notified "Scheduled job finished" 1`. The notice's `opens` is null. Run `$H run --fake-host ok --fixture $F --saved remote --run notify-job-toast wait live wait toast count button "/^Scheduled job finished/" 1 notified "Scheduled job finished" 0` for the toast while the window has focus.
- **One kind off.** Run `$H run --fake-host ok --fixture $F --saved remote --run notify-switch wait live wait bots click button "/^Hermes on/" wait settings click button Notifications click switch "Response ready" unchecked switch "Response ready" checked switch "Approval needed" click button Close gone heading Settings type "Message Hermes" @request click button Send blur wait approval notified "Approval needed" 1 click button "Run once" wait settled cued chime 1 pause 1000 notified "Hermes finished" 0`.
- **Everything off.** Run `$H run --fake-host ok --fixture $F --saved remote --run notify-master wait live wait bots click button "/^Hermes on/" wait settings click button Notifications checked switch "Enable notifications" enabled switch "Response ready" shot notifications click button "Send test notification" notified "Test notification" 1 click switch "Enable notifications" unchecked switch "Enable notifications" disabled switch "Response ready" checked switch "Response ready" shot master-off click button Sounds click switch "Mute interface sounds" checked switch "Mute interface sounds" click button "Preview completion sound" shot sounds click button Close gone heading Settings type "Message Hermes" @request click button Send wait approval blur click button "Run once" wait settled pause 1000 notified "Hermes finished" 0 cued chime 0`. The test alert reaches `notices.jsonl` with kind `test` while the window has focus.
- **Beside a page in the preview.** Run `$H run --fixture fixtures/preview.jsonl --serve fixtures/preview --profiles fixtures/profiles/jobs.json --run notify-preview wait live type "Message Hermes" @request click button Send wait preview see demo previewing http://localhost:5173/ wait toast count button "/^Scheduled job finished/" 1 shot toast-preview`. `toast-preview.png` shows the toast over the chat column, clear of the page.
- **Beside a page opened full window.** Run `$H run --fixture fixtures/preview.jsonl --serve fixtures/preview --profiles fixtures/profiles/jobs.json --run notify-page wait live type "Message Hermes" @request click button Send wait settled click button "Close preview" gone region Preview click button "Open Demo page" wait preview page-says "Preview works" wait toast count button "/^Scheduled job finished/" 1 shot toast-page-left`. `toast-page-left.png` shows the toast over the chat on the right.
- **The picked cue.** Run `$H run --fake-host ok --fixture $F --saved remote --run notify-cue wait live wait bots click button "/^Hermes on/" wait settings click button Sounds select "Completion sound" Bell chosen "Completion sound" Bell click button Close gone heading Settings type "Message Hermes" @request click button Send wait approval blur click button "Run once" wait settled notified "Hermes finished" 1 cued bell 1 cued chime 0`.

## Gotchas

- `blur` must come before the turn ends. The approval card holds the turn, so blur while it is shown. Playwright's clicks do not give the window focus back.
- Under Xvfb the window has focus from launch, so a notice not about the chat on screen is a toast until `blur`. `blur` fails if any Highwing window still has focus after it.
- `see "Approval needed"` and `see "Scheduled job finished"` can match the hidden rows of Settings' Notifications page, which carry the same words. Use `wait toast`, then `count button` by the toast's title.
- A toast lasts about 6 s. Check it right after the step that raises it.
- A click on a desktop alert cannot be driven here, since the recorder shows nothing. The unit tests and `notify-hermes.test.ts` cover it. Nothing here hears the cue or the Preview either: `cued` counts what main asked the window to play, and Preview plays in the window alone.
- The job's run starts on the gateway's first `cron.manage` list, so every run of `$F` raises one "Scheduled job finished" about 4 s after launch: a toast while the window has focus, an alert after `blur`. Count other titles, not every line.
- No fixture here ends a background process or shows a credit notice, so those two kinds are covered by the unit tests alone.
