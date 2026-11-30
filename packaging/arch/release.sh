#!/usr/bin/bash
# Builds the Arch package from the checkout's HEAD and makes a signed pacman repository of it in a new directory.
#
#   packaging/arch/release.sh <dist-dir> <signing key fingerprint>
#
# Run it as a normal user, with the PKGBUILD's makedepends installed and the secret key in gpg's keyring.
# The directory then holds what a GitHub Release serves to pacman: the package, highwing.db and highwing.files,
# a signature for each, the public key and SHA256SUMS.
set -euo pipefail

if (( $# != 2 )); then
  echo 'usage: release.sh <dist-dir> <signing key fingerprint>' >&2
  exit 2
fi
key=$2
root=$(git rev-parse --show-toplevel)
mkdir "$1"
dist=$(realpath "$1")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

git -C "$root" archive --prefix=highwing/ -o "$work/highwing.tar.gz" HEAD
cp "$root/packaging/arch/PKGBUILD" "$work/"
(cd "$work" && PKGDEST="$work" makepkg --nodeps --noconfirm)
pkg=$(cd "$work" && PKGDEST="$work" makepkg --packagelist)
cp "$pkg" "$dist/"

name_databases_as_pacman_asks() {
  for db in highwing.db highwing.files; do
    mv -f "$db.tar.gz" "$db"
    mv -f "$db.tar.gz.sig" "$db.sig"
  done
}

check_signed_by_published_key() {
  gpg --dearmor -o "$work/keyring.gpg" "$root/packaging/arch/highwing.asc"
  for file in "$@"; do
    gpgv --keyring "$work/keyring.gpg" "$file.sig" "$file"
  done
}

cd "$dist"
name=$(basename "$pkg")
gpg --batch --yes --detach-sign --local-user "$key" "$name"
repo-add --sign --key "$key" highwing.db.tar.gz "$name"
name_databases_as_pacman_asks
check_signed_by_published_key "$name" highwing.db highwing.files

cp "$root/packaging/arch/highwing.asc" .
sha256sum -- * > SHA256SUMS
ls -l
