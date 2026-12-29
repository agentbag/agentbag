# One image, five commands: the server (default), the database migration
# (`node migrate/src/server/db/migrate.mjs`), the pack publisher
# (`node migrate/packs-publish.mjs --from migrate/packs`), the publisher of the
# skill catalogue (`node migrate/catalogue-publish.mjs`), which reads GitHub, and
# the accounts of a server without mail (`node migrate/account.mjs add <email>`).
FROM node:24.24.0-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Installs the pnpm version that package.json names.
RUN corepack enable && corepack install
COPY apps/cli/package.json apps/cli/
COPY apps/web/package.json apps/web/
COPY packages/contract/package.json packages/contract/
COPY packages/ui/package.json packages/ui/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @agentbag/web build
# The page the server sends must link a stylesheet the build produced.
RUN for f in $(grep -rhoE "assets/[A-Za-z0-9_.-]+\.css" apps/web/.output/server | sort -u); do \
      test -f "apps/web/.output/public/$f" || { echo "The server links $f, which is not in the build"; exit 1; }; \
    done
# The migration becomes one file, so the image needs no node_modules. esbuild is the command line tool's
# bundler. The folder depth is kept because migrate.ts finds drizzle/ relative to itself.
RUN pnpm --filter agentbag exec esbuild /repo/apps/web/src/server/db/migrate.ts \
      --bundle --platform=node --format=esm --target=node24 \
      --outfile=/repo/migrate/src/server/db/migrate.mjs \
    && cp -r apps/web/drizzle migrate/drizzle
# The same for the pack publisher, next to the packs it publishes.
RUN pnpm --filter agentbag exec esbuild /repo/apps/web/src/server/packs/publish.ts \
      --bundle --platform=node --format=esm --target=node24 \
      --outfile=/repo/migrate/packs-publish.mjs \
    && cp -r packs migrate/packs
RUN pnpm --filter agentbag exec esbuild /repo/apps/web/src/server/auth/account-command.ts \
      --bundle --platform=node --format=esm --target=node24 \
      --outfile=/repo/migrate/account.mjs
RUN pnpm --filter agentbag exec esbuild /repo/apps/web/src/server/skills/publish.ts \
      --bundle --platform=node --format=esm --target=node24 \
      --outfile=/repo/migrate/catalogue-publish.mjs

FROM node:24.24.0-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build /repo/apps/web/.output ./.output
COPY --from=build /repo/migrate ./migrate
# Last, so a new revision reuses every layer above.
ARG APP_REVISION=dev
ENV APP_REVISION=$APP_REVISION
USER node
CMD ["node", ".output/server/index.mjs"]
