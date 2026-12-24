#!/usr/bin/env bash
# Source from a private staging directory on Linux x86_64 when the system Node is too old.
set -euo pipefail
test "$(uname -m)" = x86_64
mkdir -p runtime
curl --retry 2 --connect-timeout 10 --max-time 180 -fsSL -o node.tgz https://registry.npmjs.org/node-linux-x64/-/node-linux-x64-26.15.0.tgz
test "$(openssl dgst -sha512 -binary node.tgz | openssl base64 -A)" = 'vNSjNltzqGz+qrKUUnPfss+HztbcJUzS4FRLlC+FDiiZ+jIxBkUwqr4yyFlSuop2fKQIdmUPTsssIs+gHT3x9Q=='
tar xzf node.tgz --strip-components=1 -C runtime package/bin/node
export PATH="$PWD/runtime/bin:$PATH"
node --version
