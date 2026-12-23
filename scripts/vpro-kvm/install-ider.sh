#!/bin/bash
# Keep the gateway out of MeshCentral's service group and its credential store.
set -euo pipefail
cd "$(dirname "$0")"
src=/opt/hos-mesh-1.3.2/node_modules/meshcentral
dest=/usr/local/lib/hos-kvm
install -d -m755 "$dest/ider"
install -m644 ider.cjs "$dest/"
install -m644 "$src/amt/amt-ider-module.js" "$src"/public/scripts/{common-0.0.1,amt-0.2.0,amt-redir-ws-0.1.0}.js "$dest/ider/"
install -m644 "$src/LICENSE" "$dest/ider/LICENSE"
install -m755 /opt/hos-mesh-1.3.2/node_modules/node-linux-arm64/bin/node "$dest/ider/node"
