FROM node:26.13.1-trixie-slim AS broker
WORKDIR /worker
RUN mkdir -p /spool/queue /channel /stage && chown -R node:node /spool /channel && chmod 0700 /spool/queue && chmod 0750 /channel
COPY integrations/ograf-studio/worker.mjs integrations/ograf-studio/isolated-channel.mjs ./
COPY tests/fixtures/ograf-output-rehearsal/arabic-two-items.ogs /stage/probe.ogs
RUN echo 218385a1d9d8c59ca439fb5941b490b224991cc3 > /stage/revision
USER 1000:1000
CMD ["node", "worker.mjs", "/spool/queue", "/stage", "--channel"]

FROM node:26.13.1-bookworm AS build
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tests/fixtures ./tests/fixtures
COPY integrations/ograf-studio/stage-worker.sh ./
RUN bash stage-worker.sh /stage /upstream

FROM mcr.microsoft.com/playwright@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579 AS renderer
WORKDIR /stage
COPY --from=build /stage/ ./
COPY integrations/ograf-studio/isolated-channel.mjs integrations/ograf-studio/disposable-renderer.mjs ./
USER 65534:1000
CMD ["node", "disposable-renderer.mjs"]
