#!/usr/bin/bash
# Signs the package and the pacman repository that packaging/arch/build-package.sh made.
#
#   packaging/arch/sign-repo.sh <dist-dir> <signing key fingerprint>
#
# The secret key must be in gpg's keyring. Only gpg reads the files, so nothing the build made runs near the key.
# The directory then holds what a GitHub Release serves to pacman: the package, highwing.db and highwing.files,
# a signature for each, the public key and SHA256SUMS.
set -euo pipefail

if (( $# != 2 )); then
  echo 'usage: sign-repo.sh <dist-dir> <signing key fingerprint>' >&2
  exit 2
fi
here=$(dirname "$(realpath "$0")")
key=$2
cd "$1"
packages=(*.pkg.tar.zst)
if (( ${#packages[@]} != 1 )) || [[ ! -f ${packages[0]} || ! -f highwing.db || ! -f highwing.files ]]; then
  echo "sign-repo: $1 must hold one package, highwing.db and highwing.files" >&2
  exit 1
fi
files=("${packages[0]}" highwing.db highwing.files)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

check_signed_by_published_key() {
  gpg --dearmor -o "$work/keyring.gpg" "$here/highwing.asc"
  for file in "$@"; do
    gpgv --keyring "$work/keyring.gpg" "$file.sig" "$file"
  done
}

for file in "${files[@]}"; do
  gpg --batch --yes --detach-sign --local-user "$key" "$file"
done
check_signed_by_published_key "${files[@]}"

cp "$here/highwing.asc" .
sha256sum -- * > SHA256SUMS
ls -l
