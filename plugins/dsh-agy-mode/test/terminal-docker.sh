#!/usr/bin/env bash
# Each run gets a new tmpfs for both homes. No mounted job inputs, daily
# profiles, network access, host PIDs, browser logins or package installs.
set -eu
cd "$(dirname "$0")/.."
suite=terminal-source
if [ "${1:-}" = "--measure" ]; then suite=measure-loop; fi
node_dir=$(dirname "$(dirname "$(realpath "$(command -v node)")")")
docker run --rm --init --read-only --network none \
  --user "$(id -u):$(id -g)" --tmpfs /tmp:exec,nosuid,size=900m \
  --pids-limit 384 --cpus 4 --workdir /opt/bundle \
  -e PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin -e HOME=/tmp -e AGY_BIN=/opt/agy \
  -e DSH_RUNTIME_ROOT=/opt/dsh -e AGY_REQUIRE_NATIVE=1 \
  -v "$(realpath "$AGY_BIN"):/opt/agy:ro" -v "$(realpath "$DSH_RUNTIME_ROOT"):/opt/dsh:ro" \
  -v "$node_dir:/opt/node:ro" \
  -v "$(realpath /lib/x86_64-linux-gnu/libatomic.so.1):/usr/lib/x86_64-linux-gnu/libatomic.so.1:ro" \
  -v "$PWD/src:/opt/bundle/src:ro" -v "$PWD/test:/opt/bundle/test:ro" \
  -v "$PWD/eval/gemini-bridge-proxy.mjs:/opt/bundle/eval/gemini-bridge-proxy.mjs:ro" \
  -v "$PWD/headless.patch.yml:/opt/bundle/headless.patch.yml:ro" \
  -v "$PWD/builtin:/opt/bundle/builtin:ro" -v "$PWD/package.json:/opt/bundle/package.json:ro" \
  python:3.13-slim-bookworm node test/isolated.mjs "$suite"
