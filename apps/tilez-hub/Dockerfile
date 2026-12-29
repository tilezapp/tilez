# syntax=docker/dockerfile:1
# tilez-hub, the Tilez Hub for a Raspberry Pi (arm64) or any Docker host (amd64), built from the
# repository root:
#   docker build -f apps/tilez-hub/Dockerfile -t tilez-hub .
#   docker buildx build -f apps/tilez-hub/Dockerfile --platform linux/arm64,linux/amd64 -t tilez-hub .
# The build stage runs on the building machine's own platform: what it makes is JavaScript only
# (the app bundle and the service in one file), the same for every architecture.
# Published as ghcr.io/activa/tilez-hub by .github/workflows/publish-hub.yml, when asked; installing
# it: apps/tilez-hub/README.md, "Install".

FROM --platform=$BUILDPLATFORM node:26-bookworm-slim AS build
WORKDIR /src
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=1
# Node 25 and later come without corepack; it sets up the pnpm package.json names (packageManager).
RUN npm install --global corepack@0.36.0 && corepack enable
COPY . .
# The commit built, for the version the server reports (rolldown.config.mjs); a build without git
# has none unless given (--build-arg CASA_BUILD_COMMIT=<sha>). The build number that orders releases
# (app-updates AU-10): without git's history it is 0 unless given (--build-arg CASA_BUILD=<n>), and a
# hub of build 0 takes any release as newer (hub-updates HU-7).
ARG CASA_BUILD_COMMIT
ARG CASA_BUILD
# "pro" for the published image: the official icons, or no build (apps/app/vite/icon_set.ts).
ARG CASA_ICONS
RUN pnpm install --frozen-lockfile --filter @tilez/app... --filter @tilez/tilez-hub...
# The image's own release, described as a downloaded one is (hub-manifest.json, unsigned): its build
# and version, and its files' hashes, which a download copies rather than fetches (hub-updates HU-7).
RUN pnpm build:web && pnpm --filter @tilez/tilez-hub build && node scripts/hub-manifest.mjs

# Chromium for the pages of the displays without a browser (docs/specs/displays.md DY-23): Playwright's
# headless build (the owner, 2026-12-28), of the image's architecture, downloaded on the building
# machine's. Its version is Playwright's: raise it here, for Chromium's security fixes too.
FROM --platform=$BUILDPLATFORM node:26-bookworm-slim AS chromium
ARG TARGETARCH
ARG PLAYWRIGHT=1.66.1
ENV PLAYWRIGHT_BROWSERS_PATH=/browsers
RUN case "$TARGETARCH" in amd64) platform=debian12-x64 ;; arm64) platform=debian12-arm64 ;; *) echo "no Chromium for $TARGETARCH"; exit 1 ;; esac \
 && PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=$platform npx --yes playwright@$PLAYWRIGHT install --only-shell chromium \
 && browser=$(find /browsers -type f \( -name chrome-headless-shell -o -name headless_shell \)) \
 && test -n "$browser" \
 && mv "$(dirname "$browser")" /chromium && ln -s "$(basename "$browser")" /chromium/browser

FROM node:26-bookworm-slim
# The source is the public repository activa/tilez-hub, which holds only package-readme.md as its README:
# the package page shows the linked repository's README (the owner, 2026-11-07).
LABEL org.opencontainers.image.title="Tilez Hub" \
      org.opencontainers.image.description="Tilez Hub: shows Tilez dashboards in a browser, and is its bridge to the home network." \
      org.opencontainers.image.source="https://github.com/activa/tilez-hub"
WORKDIR /app
# What Chromium needs of the system, and fonts: the tiles' own come with the app (Titillium Web);
# DejaVu for the rest of a page, and Noto's for emoji.
RUN apt-get update \
 && apt-get install --yes --no-install-recommends \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libgbm1 libglib2.0-0 libnspr4 libnss3 libx11-6 libxcb1 \
      libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
      fontconfig-config fonts-dejavu-core fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*
COPY --from=chromium /chromium/ /opt/chromium/
# Where the hub looks for it (src/displays/chromium.ts).
RUN ln -s /opt/chromium/browser /usr/bin/chromium && ldd /opt/chromium/browser | (! grep 'not found')
# Without the server's source maps: the image is public (the owner, 2026-11-07), and they hold its source.
COPY --from=build /src/apps/tilez-hub/dist/*.cjs /src/apps/tilez-hub/dist/hub-manifest.json ./
COPY --from=build /src/apps/app/dist/ ./www/
ENV NODE_ENV=production CASA_DATA=/data CASA_WEB_ROOT=/app/www
# A new named volume takes the owner of /data from the image.
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 8080
# The launcher, which runs the hub's active release: a downloaded one, or this image's (hub-updates HU-6).
CMD ["node", "launcher.cjs"]
