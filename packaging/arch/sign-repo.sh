#!/usr/bin/bash
# Signs the one package in a directory and makes a signed pacman repository of it there.
#
#   packaging/arch/sign-repo.sh <dist-dir> <signing key fingerprint>
#
# The secret key must be in gpg's keyring. The directory then holds what a GitHub Release serves to pacman: the
# package, highwing.db and highwing.files, a signature for each, the public key and SHA256SUMS.
set -euo pipefail

if (( $# != 2 )); then
  echo 'usage: sign-repo.sh <dist-dir> <signing key fingerprint>' >&2
  exit 2
fi
here=$(dirname "$(realpath "$0")")
key=$2
cd "$1"
packages=(*.pkg.tar.zst)
if (( ${#packages[@]} != 1 )) || [[ ! -f ${packages[0]} ]]; then
  echo "sign-repo: $1 must hold exactly one package" >&2
  exit 1
fi
name=${packages[0]}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

name_databases_as_pacman_asks() {
  for db in highwing.db highwing.files; do
    mv -f "$db.tar.gz" "$db"
    mv -f "$db.tar.gz.sig" "$db.sig"
  done
}

check_signed_by_published_key() {
  gpg --dearmor -o "$work/keyring.gpg" "$here/highwing.asc"
  for file in "$@"; do
    gpgv --keyring "$work/keyring.gpg" "$file.sig" "$file"
  done
}

gpg --batch --yes --detach-sign --local-user "$key" "$name"
repo-add --sign --key "$key" highwing.db.tar.gz "$name"
name_databases_as_pacman_asks
check_signed_by_published_key "$name" highwing.db highwing.files

cp "$here/highwing.asc" .
sha256sum -- * > SHA256SUMS
ls -l
