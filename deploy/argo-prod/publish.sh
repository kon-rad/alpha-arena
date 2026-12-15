#!/usr/bin/env bash
# Publish directly or through M4. Each hop is one SSH connection with a streamed archive.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
archive="${ARENA_RELEASE_ARCHIVE:-$here/../../web/output/alphaarena-release/alphaarena.tar.gz}"
cd "$(dirname "$archive")"
shasum -a 256 -c alphaarena.tar.gz.sha256 >&2
digest=$(cut -d' ' -f1 alphaarena.tar.gz.sha256)
[[ "$digest" =~ ^[0-9a-f]{64}$ ]]

# The only substitution in either remote command is the validated hexadecimal digest.
# Temporary files remain private and disappear on any failure.
case "${1:-direct}" in
  direct)
    destination=argo-prod
    remote='set -eu
      umask 077
      dir=$(mktemp -d)
      trap '\''cd / && rm -rf -- "$dir"'\'' EXIT
      cd "$dir"
      cat > alphaarena.tar.gz
      echo "DIGEST  alphaarena.tar.gz" | sha256sum -c -
      mkdir stage
      tar --no-same-owner -xzf alphaarena.tar.gz -C stage
      sudo -n bash stage/deploy/install.sh "$PWD/stage" DIGEST';;
  --via-m4|--via-m4-build)
    destination=m4
    remote='set -eu
      umask 077
      dir=$(mktemp -d)
      trap '\''cd / && rm -rf -- "$dir"'\'' EXIT
      cd "$dir"
      cat > alphaarena.tar.gz
      echo "DIGEST  alphaarena.tar.gz" > alphaarena.tar.gz.sha256
      shasum -a 256 -c alphaarena.tar.gz.sha256
      tar -xzf alphaarena.tar.gz ./deploy/publish.sh
      if [ VERIFY_CONTRACTS = yes ]; then
        export PATH="$HOME/.foundry/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
        tar -xzf alphaarena.tar.gz ./contracts ./node_modules/@noble/hashes
        (cd contracts && forge build --sizes && forge test -vv && node --test test/*.test.mjs)
      fi
      ARENA_RELEASE_ARCHIVE="$PWD/alphaarena.tar.gz" bash deploy/publish.sh direct';;
  *) echo 'usage: publish.sh [--via-m4|--via-m4-build]' >&2; exit 2;;
esac
verify_contracts=no
if [[ ${1:-} == --via-m4-build ]]; then verify_contracts=yes; fi
remote=${remote//VERIFY_CONTRACTS/$verify_contracts}
# Pass the multiline command to bash explicitly (the M4 login shell may be zsh).
escaped=$(printf '%s' "${remote//DIGEST/$digest}" | sed "s/'/'\\\\''/g")
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o ConnectionAttempts=1 \
  "$destination" "bash -c '$escaped'" < alphaarena.tar.gz
