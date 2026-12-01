#!/bin/bash
# 编译 AAP 桥接进程。产物随 .app 一起打包（bundle.resources）。
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p bin
swiftc -O -swift-version 5 \
  -o bin/aap-bridge \
  aap-bridge.swift \
  -framework Foundation \
  -framework IOBluetooth
echo "built: $(pwd)/bin/aap-bridge"
