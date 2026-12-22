# Ruflo mesh hub. Everything pinned. No token, key or address is baked in: they are made on first start, in the volume.
FROM node:26.11.1-bookworm-slim@sha256:86f07bc9c5dce4578cf37e5a418b7bfc7f817cda25cde66e2b66e95ed86c4567 AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl patch openssl \
 && mkdir -p /opt/app /data && chown node:node /opt/app /data \
 && printf '#!/bin/bash\nexec /data/mesh "$@"\n' > /usr/local/bin/mesh && chmod 755 /usr/local/bin/mesh
USER node
WORKDIR /opt/app
COPY --chown=node:node mesh/install.sh docker-hub/entrypoint.sh ./
COPY --chown=node:node mesh/bundle /tmp/bundle
RUN tar -czf bundle.tgz -C /tmp/bundle .

# Install once (includes the small search model). The identity made here stays behind in this stage.
FROM base AS build
RUN mkdir build && ln -s /usr/local build/node \
 && HUB_IP=127.0.0.1 NO_SERVICE=1 RUFLO_MESH_DIR=/opt/app/build bash install.sh server && test -f build/.memory-ready

FROM base
COPY --from=build --chown=node:node /opt/app/build/tooling /opt/app/tooling
ENV RUFLO_MESH_DIR=/data MESH_SUPERVISED=1
VOLUME /data
EXPOSE 47800
CMD ["bash", "/opt/app/entrypoint.sh"]
