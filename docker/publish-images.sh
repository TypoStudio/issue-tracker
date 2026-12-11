#!/usr/bin/env bash
# Builds the api and web images for amd64 and arm64 and pushes them to a registry.
#
#   docker login ghcr.io          # once; the account needs the write:packages scope
#   docker/publish-images.sh
#
# Each image gets three tags:
#   its own version   api/package.json, web/package.json (the two differ)
#   the release       the same on both images, so IMAGE_TAG can pin a matching pair; today's
#                     date, e.g. 2026.12.10
#   latest            what docker-compose.prod.yml and docker-compose.coolify.yml pull by default
#
#   REGISTRY    where to push             (default ghcr.io/typostudio)
#   PLATFORMS   CPUs to build for         (default linux/amd64,linux/arm64)
#   RELEASE     the release tag           (default: today's date in UTC, YYYY.MM.DD)
#   TAGS        further tags, by spaces   (default: latest)
#   ONLY        "api" or "web" to publish just one
#   REVISION    the commit to record on the images, when not run from a git checkout
#   SOURCE      the repository the packages are linked to (default https://github.com/TypoStudio/issue-tracker)
#   DRY_RUN=1   build without pushing
#
# A package pushed to ghcr.io for the first time is private: make it public once, on GitHub under
# Packages → the package → Package settings → Change visibility.
set -euo pipefail

cd "$(dirname "$0")/.."

REGISTRY="${REGISTRY:-ghcr.io/typostudio}"
PLATFORMS="${PLATFORMS:-linux/amd64,linux/arm64}"
RELEASE="${RELEASE:-$(date -u +%Y.%m.%d)}"
TAGS="${TAGS-latest}"
ONLY="${ONLY:-}"
BUILDER="${BUILDER:-issue-tracker-publish}"
SOURCE="${SOURCE:-https://github.com/TypoStudio/issue-tracker}"

version_of() {
  node -p "require('./$1/package.json').version"
}

# Building for two CPUs at once needs a builder that can hold a multi-platform result.
if ! docker buildx inspect "$BUILDER" >/dev/null 2>&1; then
  docker buildx create --name "$BUILDER" --driver docker-container >/dev/null
fi

# The commit the images are built from, recorded on them. REVISION names it when this runs
# outside a git checkout (an export made with `git archive`).
revision="${REVISION:-}"
if [ -z "$revision" ]; then
  revision="$(git rev-parse HEAD 2>/dev/null || true)"
  if [ -n "$revision" ] && [ -n "$(git status --porcelain 2>/dev/null)" ]; then
    echo "warning: the working tree has changes that are not committed; the images will include them" >&2
    revision=""
  fi
fi

publish() {
  local name="$1" version
  version="$(version_of "$name")"
  local image="$REGISTRY/issue-tracker-$name"

  local args=(--builder "$BUILDER" --platform "$PLATFORMS" -f "docker/$name.Dockerfile" -t "$image:$version")
  local tag
  for tag in $RELEASE $TAGS; do args+=(-t "$image:$tag"); done
  args+=(--label "org.opencontainers.image.version=$version")
  # The Dockerfile's source label sits on each platform's image. A two-platform push is an index,
  # and ghcr.io links a package to its repository (so it shows under the repository's Packages)
  # only from the index's own annotation.
  args+=(--annotation "index:org.opencontainers.image.source=$SOURCE")
  if [ -n "$revision" ]; then args+=(--label "org.opencontainers.image.revision=$revision"); fi
  if [ "${DRY_RUN:-}" = "1" ]; then
    echo "building $image:$version for $PLATFORMS (not pushed)"
  else
    echo "publishing $image:$version (also: $RELEASE $TAGS) for $PLATFORMS"
    args+=(--push)
  fi
  docker buildx build "${args[@]}" .
}

case "$ONLY" in
  "") publish api; publish web ;;
  api|web) publish "$ONLY" ;;
  *) echo "ONLY must be api or web" >&2; exit 1 ;;
esac
