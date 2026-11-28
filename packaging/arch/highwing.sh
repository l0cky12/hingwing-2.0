#!/usr/bin/bash
export CHROME_DESKTOP=highwing.desktop
# Wayland whenever a compositor is reachable. Electron 45's --ozone-platform-hint=auto picks X11
# unless XDG_SESSION_TYPE=wayland, which a launch from a systemd user unit may not have.
# A later --ozone-platform in "$@" wins, so `highwing --ozone-platform=x11` still forces X11.
if [[ -n $WAYLAND_DISPLAY ]]; then
  platform=wayland
else
  platform=x11
fi
app=(/usr/lib/highwing/highwing --ozone-platform="$platform" "$@")
# Chromium moves only its main process into app-highwing-<pid>.scope. Its zygotes and GPU process stay
# in the cgroup that launched it, such as a terminal's or an agent's scope. When that scope stops, they
# are killed, and the main process aborts with "GPU process isn't usable. Goodbye." So start the whole
# app in that scope. exec keeps the pid, so Chromium finds the scope already there and leaves it.
if command -v systemd-run >/dev/null && systemctl --user show --property=Version >/dev/null 2>&1; then
  exec systemd-run --user --scope --quiet --collect --unit="app-highwing-$$" -- "${app[@]}"
fi
exec "${app[@]}"
