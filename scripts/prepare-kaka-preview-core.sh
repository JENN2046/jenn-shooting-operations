#!/usr/bin/env bash
set -euo pipefail
# Populate only a throwaway Core runtime; never export live configuration.
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
source_repo=${1:?usage: prepare-kaka-preview-core.sh VCP_SOURCE ABSOLUTE_SERVER_NODE_MODULES}
deps=${2:?server node_modules from a compatible VCP test runtime}
test -d "$deps" && [[ "$deps" = /* ]]
rev=5ca5341
test ! -e core-src && test ! -e native-harness.cjs
mkdir -m 700 core-src
git -C "$source_repo" archive "$rev" apps/server packages | tar -xf - -C core-src
git -C "$source_repo" show "$rev":tests/native/fixtures/coreSingleHarness.cjs >native-harness.cjs
ln -s "$(realpath "$deps")" core-src/apps/server/node_modules
