#!/usr/bin/env bash
set -euo pipefail
# Usage: build-images.sh <release-dir> [tag]
REL_DIR=${1:?release dir}
TAG=${2:-latest}
BUILD_ROOT=${BUILD_ROOT:-/opt/suance-platform}
NODE_MODULES_DIR=${NODE_MODULES_DIR:-/opt/compute-hub/current/node_modules}
BROWSER_NODE_MODULES_DIR=${BROWSER_NODE_MODULES_DIR:-/opt/suance-platform/browser-deps/node_modules}
mkdir -p "$BUILD_ROOT"
BUILD=$(mktemp -d "$BUILD_ROOT/build.XXXXXX")
trap 'rm -rf "$BUILD"' EXIT

if ! docker image inspect suance-node:26 >/dev/null 2>&1; then
  echo "missing base image suance-node:26; build deploy/Dockerfile.base first" >&2
  exit 1
fi

mkdir -p "$BUILD/library/service"
cp -a "$REL_DIR/shared/library-service/." "$BUILD/library/service/"
cp "$REL_DIR/deploy/Dockerfile.library" "$BUILD/library/Dockerfile"
docker build -t "suance-library:$TAG" -t suance-library:latest "$BUILD/library"

mkdir -p "$BUILD/docs/service"
cp -a "$REL_DIR/shared/docs-service/." "$BUILD/docs/service/"
cp "$REL_DIR/deploy/Dockerfile.docs" "$BUILD/docs/Dockerfile"
docker build -t "suance-docs:$TAG" -t suance-docs:latest "$BUILD/docs"

mkdir -p "$BUILD/browser/service"
cp -a "$REL_DIR/shared/browser-service/." "$BUILD/browser/service/"
if [ ! -d "$BROWSER_NODE_MODULES_DIR" ]; then
  BROWSER_NODE_MODULES_DIR="$REL_DIR/shared/browser-service/node_modules"
fi
if [ ! -d "$BROWSER_NODE_MODULES_DIR" ]; then
  echo "missing browser node_modules: set BROWSER_NODE_MODULES_DIR or run npm ci in shared/browser-service" >&2
  exit 1
fi
cp -al "$BROWSER_NODE_MODULES_DIR" "$BUILD/browser/service/node_modules"
cp "$REL_DIR/deploy/Dockerfile.browser" "$BUILD/browser/Dockerfile"
docker build -t "suance-browser:$TAG" -t suance-browser:latest "$BUILD/browser"

mkdir -p "$BUILD/tenant/app"
for p in catalog lib plugins public .dsh server.mjs harness.mjs package.json package-lock.json; do
  cp -a "$REL_DIR/tenant-app/$p" "$BUILD/tenant/app/"
done
if [ ! -d "$NODE_MODULES_DIR" ]; then
  NODE_MODULES_DIR="$REL_DIR/tenant-app/node_modules"
fi
if [ ! -d "$NODE_MODULES_DIR" ]; then
  echo "missing node_modules: set NODE_MODULES_DIR or run npm ci in tenant-app" >&2
  exit 1
fi
cp -al "$NODE_MODULES_DIR" "$BUILD/tenant/app/node_modules"
cp "$REL_DIR/deploy/Dockerfile.tenant" "$BUILD/tenant/Dockerfile"
docker build -t "suance-tenant:$TAG" -t suance-tenant:latest "$BUILD/tenant"

docker image ls --format '{{.Repository}}:{{.Tag}} {{.Size}}' | grep '^suance-'
