# Set up a connection

With no saved connection Highwing opens on a setup screen, "Connect to Hermes", that holds the connection card: "Where Hermes runs" as SSH, named in the "SSH destination" field, Web, or This computer. SSH is picked first. [Connect by URL](./connect-by-url.md) covers Web. SSH takes any ssh destination, such as a tailnet name, a LAN address or a host in the SSH config, and its check never asks Tailscale. A saved Tailnet machine still loads and dials, and Change opens it on SSH with its name in the "SSH destination" field. Connect checks the choice one step at a time and shows the step it is at. A check that fails says what is wrong and one thing to try, and saves nothing. A check that passes on a first run saves the connection and shows the intro, or, when the intro is not due, the Saved screen, "Highwing now uses the Hermes on <machine>." with an "Open chat" button. Skip opens the chat. [First-run intro](./first-run-intro.md) covers the steps. From then on Highwing opens on the chat. The Hermes button at the foot of the sidebar opens Settings, where Change opens the same card, and Close goes back to the chat with its draft unchanged. [Settings](./settings.md) covers the card there.

## Sub-features

- `setup-empty` shows the form on a first run, with no Cancel button.
- `setup-checking` shows the step in flight, with the form and Connect disabled.
- `setup-failed` shows one failure per scenario, each with its words and its fix line.
- `setup-remote-chat` goes live on the fake machine's gateway through the fake `ssh`.
- `setup-saved-launch` starts on the chat when a connection is saved.
- `setup-edit-cancel` opens Settings over a live chat and closes it with the composer draft kept.
- `setup-switch` changes a saved connection from this computer to the fake machine in Settings.
- `setup-ssh` connects a first run to an SSH destination on a computer with no Tailscale.
- `setup-notice` says why a saved connection was not used when the file is unreadable or from a newer Highwing.

## How to get to it (user POV)

- Start Highwing for the first time, or press the Hermes button at the foot of the sidebar (or Ctrl+,), then Change.

## Driving it with highwing-verify

Preconditions:

- `$H doctor` prints only `ok` lines.
- Every recipe passes `--fake-host`. The fake machine is `hermes-host.example-tailnet.ts.net`.

Set `M=hermes-host.example-tailnet.ts.net` first.

- **Empty.** Run `$H run --fake-host ok --saved none --run setup-empty wait setup shot setup-empty`. The shot shows "Connect to Hermes", "Where Hermes runs" with SSH picked among its three segments (SSH, Web, This computer), the "SSH destination" field and Connect, and no Cancel.
- **Checking.** Run `$H run --fake-host ok --hold-at ssh --saved none --run setup-checking wait setup type "SSH destination" $M click button Connect wait setup-checking shot setup-checking disabled button Connect`. The shot shows "Connecting to hermes-host".
- **A failure.** Run `$H run --fake-host <failure> --saved none --run setup-<failure> wait setup type "SSH destination" $M click button Connect wait setup-failed shot setup-<failure>`, once per failure scenario from `unreachable` on (`unreachable`, `ssh-missing`, `ssh-denied`, `ssh-check`, `host-changed`, `hermes-not-found`, `hermes-too-old`, `cant-save`, `slow`). The `.aria.txt` holds the alert's two lines. An SSH check never asks Tailscale, so the `tailscale-*` and `host-*` scenarios pass it. `ssh-check` needs `--timeout 30000`.
- **Saved, then the remote chat.** Run `$H run --fake-host ok --saved none --run setup-connect wait setup type "SSH destination" $M click button Connect wait intro click button Skip wait live shot remote-chat-live`. The shot shows "on hermes-host" in the top bar and an enabled Send button.
- **Saved at launch.** Run `$H run --fake-host ok --saved remote --run setup-saved-launch wait live shot saved-remote-launch`. No setup screen shows.
- **Edit, then Cancel.** Run `$H run --fake-host ok --saved remote --run setup-edit-cancel wait live type "Message Hermes" "half a thought" click button "/^Hermes on/" wait settings shot setup-editing click button Close wait live value "Message Hermes" "half a thought" shot cancel-kept-draft`.
- **Switch.** Run `$H run --fake-host ok --saved local --run setup-switch wait live click button "/^Hermes on/" wait settings click button Change click radio SSH type "SSH destination" $M click button Connect gone button Connect focused button Change click button Close wait live shot switched-to-remote`. The top bar changes from "on this computer" to "on hermes-host". A check from Settings stays in Settings, so there is no "Open chat".
- **This computer.** Run `$H run --fake-host ok --saved none --run setup-local wait setup click radio "This computer" click button Connect wait intro click button Skip wait live shot local-chat-live`.
- **An SSH destination, with no Tailscale.** Run `$H run --fake-host tailscale-missing --saved none --run setup-ssh wait setup click radio SSH focused radio SSH type "SSH destination" 192.168.1.20 shot ssh-editor click button Connect wait intro see "Highwing now uses the Hermes on 192.168.1.20." click button Skip wait live see "on 192.168.1.20" shot ssh-live`. The scenario has no `tailscale` command, and the SSH check passes because it never asks Tailscale.
- **A file Highwing can't use.** Run `$H run --fake-host ok --saved unreadable --run setup-unreadable wait setup shot setup-unreadable`, and the same with `--saved newer`.

## Gotchas

- `ssh-check` takes 20 s. The fake ssh prints Tailscale's check link and waits, as the real one does, and the check reads what it printed when its deadline ends it.
- `slow` ends as `unreachable` after the same 20 s.
- `cant-save` is a machine that passes the check. The helper puts a directory where the settings file's temp file goes, so the save fails for real.
- In a `--fixture` run the app has no setup, and the Hermes button at the foot of the sidebar is off.
- `wait setup` needs the Connect button enabled. During a check use `wait setup-checking`.
- A run fails at teardown when the app quits and leaves a fake tool running. That is a defect in the app, not in the run.
