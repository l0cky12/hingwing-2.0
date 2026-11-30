# Highwing

Highwing is a desktop client for the Hermes agent gateway.

## Install on Arch

Each Highwing release publishes a signed pacman repository. Add it once, and `pacman -Syu` updates Highwing with the rest of your system. The package bundles Electron 45.4.1, because Arch's `extra` repository has `electron39` to `electron44` and no `electron45`. The installed package takes about 275 MB.

1. Trust the key that signs Highwing's packages. The first command downloads the key, and the second one marks it as trusted on this computer.

   ```sh
   curl -fsSL https://github.com/l0cky12/hingwing-2.0/releases/latest/download/highwing.asc | sudo pacman-key --add -
   sudo pacman-key --lsign-key ACB06B484693926B898F0050430FDC48892EE2E3
   ```

2. Add the repository to the end of `/etc/pacman.conf`.

   ```ini
   [highwing]
   SigLevel = Required DatabaseRequired
   Server = https://github.com/l0cky12/hingwing-2.0/releases/latest/download
   ```

3. Install Highwing.

   ```sh
   sudo pacman -Syu highwing
   ```

4. Start Highwing. Open **Highwing** from your application menu, or run `highwing` in a shell.

The first time Highwing starts, it asks where Hermes runs. To use the Hermes on this computer, choose **This computer** and then **Connect**. To use a Hermes on another machine, see [Connect over Tailscale](#connect-over-tailscale).

### Update or remove

To update, run `sudo pacman -Syu`, then restart Highwing. Highwing checks for a new release when it starts and every 6 hours after that. When a release is newer than the version you run, a banner shows its version and what changed. To turn the check off, open **Settings**, choose **About**, and turn off **Check for updates**. The check only reads the release list on GitHub. It never changes the installed version. GitHub can take a few minutes to serve a new release to pacman, so if `pacman -Syu` finds nothing right after the banner shows, try again a little later.

To remove Highwing, run `sudo pacman -Rns highwing`, and remove the `[highwing]` section from `/etc/pacman.conf`. Your saved connection and Electron's cache stay in `~/.config/Highwing`. Delete that directory to remove them.

### Build from source

To build the package yourself, for example to try a change, build it from a checkout. The build needs a network connection. It downloads the Electron release zip and checks its sha256 sum. It also downloads the npm packages that the repository's `pnpm-lock.yaml` pins.

1. Install the tools that `makepkg` needs. It installs the other build dependencies itself.

   ```sh
   sudo pacman -S --needed base-devel git
   ```

2. Clone the repository.

   ```sh
   git clone https://github.com/l0cky12/hingwing-2.0.git
   cd hingwing-2.0
   ```

3. Make the source tarball from the checkout. `git archive` packs the last commit, so commit or stash your changes first.

   ```sh
   git archive --prefix=highwing/ -o packaging/arch/highwing.tar.gz HEAD
   ```

4. Build and install the package. Run `makepkg` as your normal user, not as root. Add `-f` to rebuild a package that you built before.

   ```sh
   cd packaging/arch
   makepkg -si
   ```

### Release a version

1. Set the new version. The command writes it to `apps/desktop/package.json` and `packaging/arch/PKGBUILD`. CI fails when the two files disagree.

   ```sh
   node scripts/version.mjs set 0.2.0
   ```

2. Merge the change to `main`, then tag that commit and push the tag.

   ```sh
   git tag -a v0.2.0 -m "Highwing 0.2.0"
   git push origin v0.2.0
   ```

The `Release` workflow builds the package and signs the package and the repository with the key in the `PACMAN_SIGNING_KEY` secret. It then publishes them to a GitHub Release with notes generated from the merged pull requests. A version with a prerelease part, such as `0.2.0-rc.1`, makes a prerelease. pacman and the update check skip a prerelease.

### Update Electron

The desktop app, the Arch package and the Windows installer use the same Electron version, and CI fails when they disagree. A Dependabot pull request changes only `apps/desktop/package.json` and the lockfile, so change the other two files in the same pull request:

1. In `packaging/windows/electron-builder.yml`, set `electronVersion`.
2. In `packaging/arch/PKGBUILD`, set `_electron`, and set the second value of `sha256sums` to the SHA-256 of `electron-v<version>-linux-x64.zip`. The `SHASUMS256.txt` file of that Electron release lists it.

## Install on Windows

Highwing has an installer for 64-bit Windows 10 and 11. It installs Highwing for your user only, so it does not ask for administrator rights.

1. Download `Highwing-Setup-<version>.exe` from the latest release on the repository's [Releases](https://github.com/l0cky12/hingwing-2.0/releases) page.

2. Run the installer. The installer is not code signed yet, so Windows SmartScreen shows **Windows protected your PC**. Select **More info**, then **Run anyway**.

3. The installer puts Highwing in `%LOCALAPPDATA%\Programs\highwing` and adds **Highwing** to the Start menu. It also makes `highwing://` links open in Highwing.

4. Start Highwing from the Start menu.

To connect to Hermes on another machine, Highwing needs `ssh` and, for a tailnet, `tailscale`. Windows 11 includes the OpenSSH Client. On Windows 10, add it in **Settings**, then **Apps**, then **Optional features**. Install Tailscale for Windows from [tailscale.com](https://tailscale.com/download/windows), then see [Connect over Tailscale](#connect-over-tailscale).

### Updates and removal

Highwing checks the repository's releases when it starts and every 6 hours. When a release is newer than the version you run, Highwing downloads it in the background, and a banner shows its version and what changed. When the download is done, the banner says the update is ready. The update installs the next time you quit Highwing, and the new version runs the next time you start Highwing. To install it now, select **Restart to update** in the banner. To turn updates off, open **Settings**, choose **About**, and turn off **Check for updates**. Highwing then starts no download and installs nothing.

To remove Highwing, open **Settings**, then **Apps**, then **Installed apps**. Select **Highwing**, then **Uninstall**. Your saved connection stays in `%APPDATA%\Highwing`. Delete that folder to remove it.

## Connect over Tailscale

Highwing can use a Hermes gateway on another machine of your tailnet. Highwing reaches that machine over SSH. On that machine, it runs `hermes gateway attach` for a new single-use ticket each time it connects, and it carries the connection through an SSH tunnel to the gateway. The gateway keeps listening only on that machine's loopback address, so you do not open any port.

The steps below call the two machines the Hermes machine and this computer. The examples use `hermes-host` as the Hermes machine's Tailscale name. Use your machine's name in its place.

### On the Hermes machine

1. Install Hermes for the user that Highwing logs in as. Highwing looks for `hermes` on the `PATH` of a Bash login shell (`bash -lc`) for that user, then in `~/.local/bin`, `/usr/local/bin` and `~/.hermes/hermes-agent/venv/bin`.
2. Install Tailscale and sign in to your tailnet.
3. Let this computer log in over SSH. Do one of these:
   - Turn on Tailscale SSH with `sudo tailscale set --ssh`, and allow this computer in your tailnet's SSH rules.
   - Run OpenSSH's `sshd`, and add this computer's public key to `~/.ssh/authorized_keys`.

You do not need to start the Hermes gateway. Highwing starts it when it first connects. The one exception is a Windows machine where your SSH login runs as an administrator service session. There, start Hermes yourself from a normal window on that machine's desktop.

### On this computer

1. Install Tailscale and sign in to the same tailnet.

   ```sh
   sudo pacman -S tailscale
   sudo systemctl enable --now tailscaled
   sudo tailscale up
   ```

2. Log in to the Hermes machine once from a terminal, as the user Highwing will log in as. Highwing never types a password or a passphrase, and this first login records the machine's host key. If your key has a passphrase, add it to `ssh-agent` first. If Tailscale SSH asks you to approve the login in a browser, approve it.

   ```sh
   ssh hermes-host true
   ```

   To log in as a different user on the Hermes machine, use `user@hermes-host` here and in step 4.

3. Start Highwing. On the setup screen, keep **SSH** chosen.
4. In **SSH destination**, type the machine's Tailscale name, for example `hermes-host` or `hermes-host.example-tailnet.ts.net`. A machine that is not on your tailnet takes any SSH destination, such as its LAN address. To log in as a different user, type `user@hermes-host`.
5. Choose **Connect**. Highwing logs in over SSH and finds Hermes there. The screen shows each step.
6. When the check passes, choose **Open chat**.

Highwing saves the connection in `~/.config/Highwing/connection.json` and opens on the chat from then on. The file holds each server you saved: its name, its ways in and which server is in use. A way in holds only what you typed, such as the SSH destination with its `user@` part, or a gateway address. Ports, keys and any other SSH options come from your SSH configuration. To change the machine, choose **Settings** in the top bar, then **Change**. **Close** goes back to the chat and keeps your draft.

### Several ways in, and several servers

One Hermes machine can have several ways in, for example its Tailscale name, its address on your home network, and a host from your SSH configuration.

1. Choose **Settings**, then **Add a way in** under the connection.
2. Choose **SSH** and type the destination, for example `192.168.1.20`, or choose another kind.
3. Choose **Connect**. When the check passes, the connection lists both ways.

Each time Highwing connects, it times every way and uses the fastest one that answers. If that way fails, it uses the next. To prefer one way whenever it answers, set **Pick** to **In order** and move that way to the top with the arrow buttons. **Remove** takes a way out. While a server has several ways, **Change** is not shown: remove a way and add another instead.

To keep a second Hermes, choose **Add a server**. Highwing saves it and moves to it. The **Servers** list then shows every server. **Use** moves to another server, and **Remove** forgets one that is not in use. Each server keeps its own unread marks.

### If the check fails

The setup screen says what failed and one thing to try. The most common failures:

| The screen says | Try this |
|---|---|
| Tailscale isn't running on this computer. | Run `sudo systemctl start tailscaled`, then `sudo tailscale up`. |
| No machine called hermes-host is on your tailnet. | Run `tailscale status` and use a name from its list. |
| Your tailnet lists hermes-host, but it is offline. | Turn that machine on, or start Tailscale on it. |
| Highwing can't reach hermes-host over SSH. | Check that Tailscale SSH or `sshd` is on there. |
| The machine hermes-host refused this computer's SSH login. | Add your key to `ssh-agent` or to that machine's `~/.ssh/authorized_keys`, or allow this computer in your tailnet's SSH rules. |
| Tailscale wants you to confirm this connection in a browser. | Run `ssh hermes-host true` in a terminal, with the same `user@` part you typed in Highwing, and approve the login. Then choose **Connect** again. |
| Hermes isn't installed on hermes-host. | Install Hermes for the user Highwing logs in as. |
| The Hermes on hermes-host is too old for Highwing. | Run `hermes update` on that machine. |
