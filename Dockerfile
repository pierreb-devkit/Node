# Same version as .nvmrc, pinned by digest: every earlier Node 26 is exposed to
# CVE-2026-143945. Major kept in sync by scripts/tests/dockerfileToolchain.unit.tests.js.
FROM node:26.15.1-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e

# switch user
USER node

# Create app directory
WORKDIR /home/node

# Install app dependencies & setup
ARG NODE_ENV=production
ENV NODE_ENV=${NODE_ENV}
COPY --chown=node:node package*.json .npmrc ./
RUN if [ "$NODE_ENV" = "test" ]; then npm ci --include=dev; else npm ci --omit=dev; fi
COPY --chown=node:node . .

# Expose
EXPOSE 3000 4200

# Command to run
CMD [ "node", "server.js" ]