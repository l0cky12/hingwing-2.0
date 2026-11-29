# Dictation

A microphone button sits in the composer's pill, between the message box and Send. It and Ctrl+D (Cmd+D on macOS) in the message box start and stop dictation. The shortcut sheet (Ctrl+/) and Settings → Keyboard shortcuts list Ctrl+D as "Start or stop dictation, or hold to talk". While it records, the button is filled in and pressed ("Stop dictating"), and a line under the box says "Listening. Press Ctrl+D or the microphone to stop." Holding the keys while talking works too: letting go after at least 400 ms stops. Hermes then turns the recording into text ("Turning speech into text…"), and the text lands at the caret, in place of any selection, ready to edit. Nothing is sent until the user sends. Hermes does the transcription through its own `/api/audio/transcribe`. When its machine has no speech-to-text provider, the composer says "Dictation isn't set up on the Hermes on <machine>. On that machine, run hermes tools, choose Speech-to-Text, then restart Hermes." and keeps Hermes's own words behind a Details disclosure. The microphone then dims. A Hermes whose `voice.toggle` status says `stt_available: false` dims it before any recording: it stays focusable, its tooltip and description give the same reason, and a press or Ctrl+D shows the reason in place of recording. Any other refusal is still shown in Hermes's words. A missing microphone and a refused one have plain words of their own. The group composer has no microphone, as it has no add button.

## Sub-features

- `dictate-keys` starts with Ctrl+D, stops with Ctrl+D, and puts the text after what was typed, with nothing sent.
- `dictate-button` starts and stops with the button, and puts the text at the caret in the middle of the text.
- `dictate-mixed` starts with the button and stops with Ctrl+D, since a click leaves focus in the message box.
- `dictate-no-stt` says dictation isn't set up when Hermes's machine has no speech-to-text, keeps Hermes's words behind Details, and leaves the box as it was.
- `dictate-unset` dims the microphone before recording when Hermes says it has no speech-to-text, and a press says why.
- `dictate-ready` dictates as before when Hermes says it has speech-to-text.
- `dictate-no-mic` shows "Highwing can't find a microphone. Connect one, then try again."
- `dictate-denied` shows "Highwing isn't allowed to use the microphone. Allow it in your system's privacy settings, then try again."

## How to get to it (user POV)

- Press the microphone right of the message box, or Ctrl+D in the box, speak, and press either again.

## Driving it with highwing-verify

Preconditions:

- A fixture whose first step awaits `prompt.submit`, such as `fixtures/errand.jsonl`, and a WAV file for `--microphone`. Any WAV works, since `--transcribe` answers with its canned text whatever was heard. `espeak-ng -w speech.wav "book a table"` makes one, and where espeak-ng is not installed, `python3 -c "import wave;w=wave.open('speech.wav','wb');w.setnchannels(1);w.setsampwidth(2);w.setframerate(16000);w.writeframes(bytes(32000));w.close()"` makes a second of silence.

- **Keys.** Run `$H run --fixture fixtures/errand.jsonl --transcribe fixtures/transcribe/heard.json --microphone speech.wav --run dictate wait live type "Message Hermes" "Book a table for two" press Control+d pressed button "Stop dictating" true shot recording pause 1500 press Control+d see "Turning speech into text…" pause 1200 value "Message Hermes" "Book a table for two at seven by the window" focused textbox "Message Hermes" shot heard pause 1000 absent "In /tmp/hermes-proto-work" click button Send see "In /tmp/hermes-proto-work" called prompt.submit '{"text":"Book a table for two at seven by the window"}' 1 called prompt.submit '{}' 1`. `recording.aria.txt` shows `button "Stop dictating" [pressed]` and the Listening status.
- **Button, at the caret.** Run `$H run --fixture fixtures/errand.jsonl --transcribe fixtures/transcribe/a-table.json --microphone speech.wav --run dictate-caret wait live type "Message Hermes" "Book for two" press Home press Control+ArrowRight click button Dictate pause 800 click button "Stop dictating" pause 900 value "Message Hermes" "Book a table for two"`.
- **Button, then keys.** Run `$H run --fixture fixtures/errand.jsonl --transcribe fixtures/transcribe/heard.json --microphone speech.wav --run dictate-mixed wait live type "Message Hermes" "Book a table for two" click button Dictate focused textbox "Message Hermes" pause 1000 press Control+d see "Turning speech into text…" pause 1200 value "Message Hermes" "Book a table for two at seven by the window"`.
- **No speech-to-text.** Run `$H run --fixture fixtures/errand.jsonl --transcribe fixtures/transcribe/no-stt.json --microphone speech.wav --run dictate-no-stt wait live click button Dictate pause 600 click button "Stop dictating" see "Dictation isn't set up on this Hermes. On that machine, run hermes tools, choose Speech-to-Text, then restart Hermes." absent "Hermes couldn't turn that into text." value "Message Hermes" "" click textbox "Message Hermes" press Tab press Tab focused button Dictate press Tab press Tab press Enter see "No STT provider available. Install faster-whisper for free local transcription."`. It fails on a build without the fix, which showed Hermes's raw text. A pinned fixture has no machine name, so it says "this Hermes".
- **Known before recording.** Run `$H run --fixture fixtures/errand.jsonl --profiles fixtures/profiles/roster.json --speech-to-text unset --microphone speech.wav --run dictate-unset wait live pause 1000 disabled button Dictate click textbox "Message Hermes" press Control+d see "Dictation isn't set up on this Hermes." absent "Listening." press Tab press Tab focused button Dictate press Enter absent "Listening." called voice.toggle '{"action":"status"}' 1`. The pre-check needs a bot, so it needs `--profiles`.
- **Set up.** Run `$H run --fixture fixtures/errand.jsonl --profiles fixtures/profiles/roster.json --speech-to-text set --transcribe fixtures/transcribe/heard.json --microphone speech.wav --run dictate-ready wait live pause 800 type "Message Hermes" "Book a table for two" press Control+d pressed button "Stop dictating" true pause 1500 press Control+d see "Turning speech into text…" pause 1200 value "Message Hermes" "Book a table for two at seven by the window" called voice.toggle '{"action":"status"}' 1`.
- **No microphone.** Run `$H run --fixture fixtures/errand.jsonl --run dictate-no-mic wait live click button Dictate see "Highwing can't find a microphone"`.
- **Refused.** Run `$H run --fixture fixtures/errand.jsonl --microphone speech.wav --arg=--use-fake-ui-for-media-stream=deny --run dictate-denied wait live click button Dictate see "Highwing isn't allowed to use the microphone"`.

## Gotchas

- Playwright treats `aria-disabled` as disabled, so `click button Dictate` times out on the dimmed microphone. Drive it with Ctrl+D or Tab and Enter, as a keyboard user does. `disabled button Dictate` passes on it.
- Playwright gives `<summary>` no role, so open Details with Tab and Enter.

- The fixture answers its `transcribe` text whatever the recording said. A real Hermes is the only proof of the words themselves.
- `value` reads the box at once. Pause past the file's `delay_ms` before it.
- `called` is checked again when the steps end, so assert the submit count once, after Send, and prove nothing went before it with `absent` on the reply.
