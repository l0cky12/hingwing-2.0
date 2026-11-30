#!/usr/bin/bash
# Builds the Arch package from the checkout's HEAD and an unsigned pacman repository of it in a new directory.
#
#   packaging/arch/build-package.sh <out-dir>
#
# Run it as a normal user with the PKGBUILD's makedepends installed. It needs no signing key: a release builds where
# the key can't be read, then signs the files with packaging/arch/sign-repo.sh, which never reads the package.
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

name_databases_as_pacman_asks() {
  for db in highwing.db highwing.files; do
    mv -f "$db.tar.gz" "$db"
  done
}

git -C "$root" archive --prefix=highwing/ -o "$work/highwing.tar.gz" HEAD
cp "$root/packaging/arch/PKGBUILD" "$work/"
(cd "$work" && PKGDEST="$work" makepkg --nodeps --noconfirm)
cp "$(cd "$work" && PKGDEST="$work" makepkg --packagelist)" "$out/"

cd "$out"
repo-add highwing.db.tar.gz ./*.pkg.tar.zst
name_databases_as_pacman_asks
