ARG APP_VERSION=0.1.0

# The panel and Chromium watchdog share this image.  It deliberately contains
# the unpacked extension too, so a NAS deployment never has to mount source
# code from the host.
FROM node:22-alpine AS app
ARG APP_VERSION
LABEL org.opencontainers.image.title="Auto-Learn" \
      org.opencontainers.image.description="Learning progress panel and browser automation bridge" \
      org.opencontainers.image.version="${APP_VERSION}"
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY extension ./extension
ENV PORT=9097 \
    LEARNING_PANEL_DATA_FILE=/data/state.json
EXPOSE 9097
CMD ["node", "src/server.js"]

# This target keeps the Chromium base image's own entrypoint and startup
# logic.  Only the unpacked extension is added to its stable read-only path.
FROM jlesage/chromium:latest AS browser
ARG APP_VERSION
LABEL org.opencontainers.image.title="Auto-Learn Browser" \
      org.opencontainers.image.description="Chromium runtime for Auto-Learn" \
      org.opencontainers.image.version="${APP_VERSION}"
COPY extension/ /opt/learning-panel-extension/
