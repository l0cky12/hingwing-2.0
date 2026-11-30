#!/usr/bin/bash
# Builds the Arch package from the checkout's HEAD into a new directory.
#
#   packaging/arch/build-package.sh <out-dir>
#
# Run it as a normal user with the PKGBUILD's makedepends installed. It needs no signing key, so a release builds
# the package where the key can't be read and signs it in a separate job with packaging/arch/sign-repo.sh.
set -euo pipefail

if (( $# != 1 )); then
  echo 'usage: build-package.sh <out-dir>' >&2
  exit 2
fi
root=$(git rev-parse --show-toplevel)
mkdir "$1"
out=$(realpath "$1")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

git -C "$root" archive --prefix=highwing/ -o "$work/highwing.tar.gz" HEAD
cp "$root/packaging/arch/PKGBUILD" "$work/"
(cd "$work" && PKGDEST="$work" makepkg --nodeps --noconfirm)
cp "$(cd "$work" && PKGDEST="$work" makepkg --packagelist)" "$out/"
