# Session panels

A chat holds what Hermes keeps beside it: the processes the agent left running in the background, and the goal, loop and heartbeat. The app reads both when the window starts watching the chat, reads the process list again at each turn's end and after this window stops a process, and follows every goal update Hermes publishes. The window draws them as a status stack above the composer: one closed row each, that opens to the details and the buttons Hermes serves. A settled reply has a React button and shows the reactions on it as chips. In the replay below the window reacts, stops the process and pauses the goal. Another client adds a criterion to the goal and lists, diffs and restores checkpoints, and the thread loses the turn that the restore took back.

## Sub-features

- `panels-reads` sends one `process.list` and one `session.control.read` when the window starts watching the chat, one more `process.list` at each turn's end, and one after the window's Stop.
- `panels-react` opens the six quick reactions from a reply's React button, moves among them with the arrow keys, closes on Escape with focus back on React, sends `message.react` for the one pressed, and shows it as a chip that can take it off.
- `panels-processes` shows "1 running in the background" with a live dot. Opened, it shows the command, a Running chip, a Stop button and the end of the output in a frame. Stop sends `process.kill`, and the process's chip then reads "Stopped" with how long it ran.
- `panels-process-states` opens "1 running, 4 finished in the background", counted "1 failed". Each process has its own card under a hairline: the command on one line, cut with an ellipsis, then a chip (Running, Done, "Failed (exit 1)", Stopped) and how long an ended one ran, on the same line at the app's narrowest recipe width. Each output shows its last 8 lines in a frame that does not scroll, with "Show full output (N more lines)" when Hermes's tail is longer, so the stack is the only thing that scrolls. Pressing a command shows the whole command with Copy and the whole output.
- `panels-goal` shows the goal's row once Hermes publishes it, with the criterion another client added. Clear asks first, and Cancel sends nothing. Pause sends `session.control` with `goal.pause`, and the card then offers Resume.
- `panels-elsewhere` makes no checkpoint call of its own while another client lists, diffs and restores checkpoints.
- `panels-restore` drops the turn the restore's rewind took back, and keeps the first turn whole.

## How to get to it (user POV)

- Point at a reply and press React, then an emoji. Press your chip to take it off.
- Press "1 running in the background" above the message box, then Stop.
- Press a process's command to see all of it, or "Show full output" under its output.
- Press the Goal row above the message box, then Pause or Clear.

## Driving it with highwing-verify

Preconditions:

- `fixtures/panels.jsonl`, played with `--acted-elsewhere --window-makes message.react,process.kill,session.control:goal.pause`. The story then waits for the window's reaction, Stop and Pause, and leaves the `subgoal.add` and every `rollback.*` call to another client.
- The fixture's `reads` steps still change what `process.list` and `session.control.read` answer, and the `session.control.update` and `session.updated` frames still reach the window.
- `fixtures/processes.jsonl`, written by `python3 fixtures/make_processes_fixture.py`, for the process states. It is panels.jsonl's first turn, whose turn-end `process.list` answers five processes: the docs server running, `pnpm test` done in 12 s, a build failed with exit 1 after 2 min, a server stopped with `process.kill`, and a deploy whose command Hermes cut at 200 characters. The output of each process that exited by itself ends with the `__HERMES_PIPE_…__` and `__HERMES_CWD_…__` lines Hermes's shell wrapper prints, which the panel never shows.

- **Whole story.** Run `$H run --fixture fixtures/panels.jsonl --acted-elsewhere --window-makes message.react,process.kill,session.control:goal.pause --timeout 20000 --run panels wait live type "Message Hermes" @request click button Send said "release.md lists the two changes" type "Message Hermes" "Add the release date to release.md." click button Send said "release is next Friday" gone button Stop shot turns click-at button React 1 focused button Heart press ArrowRight focused button "Thumbs up" press Escape gone dialog Reactions focused button React click-at button React 1 shot reacting click button "Thumbs up" called message.react '{"emoji":"👍"}' 1 count button "Remove your 👍" 1 click-at button React 1 pressed button "Thumbs up" true press Escape click button "1 running in the background" shot processes click button "Stop process" called process.kill '{}' 1 see Stopped click button /^Goal/ see "each change names its pull request" click button "Clear goal" see "Clear the goal?" shot confirm click button Cancel focused button "Clear goal" shot stack click button "Pause goal" called session.control '{"action":"goal.pause"}' 1 enabled button "Resume goal" gone button "Edited release.md +1" count button "Copy request" 1 shot restored called process.list '{}' 4 called session.control.read '{}' 1 called process.kill '{}' 1 called session.control '{}' 1 called rollback.list '{}' 0 called rollback.diff '{}' 0 called rollback.restore '{}' 0 called message.react '{}' 1 called prompt.submit '{}' 2 quiet`. `turns.aria.txt` holds both turns. `reacting.png` shows the six reactions over the first reply. `processes.png` shows the running process with its Stop button. `stack.png` shows the stopped process and the open goal with its criterion, Pause and Clear. `restored.aria.txt` holds only the first turn, with its 👍 chip.

- **Process states.** Run `$H run --fixture fixtures/processes.jsonl --theme light --run panels-states wait live type "Message Hermes" @request click button Send said "release.md lists the two changes" click button "/^1 running, 4 finished in the background 1 failed/" see "Failed (exit 1)" see "Show full output (10 more lines)" shot states wheel button "Stop process" 2000 shot states-end click button "/^cd \/tmp\/hermes-proto-work/" count button "Copy command" 1 count button "Show less" 1 wheel button "Copy command" 3000 shot states-whole`. Run it again with `--theme dark` and `--run panels-states-dark`, and with `--size 680x860` and `--run panels-states-narrow`. `states.png` shows the running, done and failed cards with one scrollbar, the stack's. `states-end.png` shows the stopped card and the deploy's command cut with an ellipsis. `states-whole.png` shows the deploy's whole output, and `states-whole.aria.txt` its whole command. In the narrow shots no chip or duration wraps.
- **Keyboard.** Run `$H run --fixture fixtures/processes.jsonl --run panels-keys wait live type "Message Hermes" @request click button Send said "release.md lists the two changes" press Shift+Tab focused button "/^1 running, 4 finished/" press Enter see "Failed (exit 1)" shot key-open press Space gone button "Stop process" press Space click button "/^pnpm test/" shot mouse-after`. `key-open.png` shows a thin ring inside the header's rounded corners. `mouse-after.png` shows no ring on the header or on the command a mouse pressed. Add `--forced-colors` for the same in system colors.

## Gotchas

- `enabled button "Resume goal"` proves the paused goal offers Resume. The story has no `goal.resume` step, so pressing it would fail the run.
- The processes row's accessible name ends with its counts, such as "1 failed", so click it by a `/^…/` pattern when any process failed.
- Press Stop and Pause only once the row shows what the story played before them. A call the story is not yet waiting for fails the run with "the story did not expect".
- A rewind another client makes cuts the thread in place, so `session.resume` is sent once. The window's own whole-folder restore would read the chat again.
- The restore comes about 12 s into the story at recorded timing. `gone` waits for it, so keep the step timeout above that.
- No emoji font is installed on this machine, so some reaction glyphs draw as empty boxes in the shots. The ARIA text names each one.
