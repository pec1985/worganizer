FROM oven/bun:1.3.9 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
RUN bun run check

FROM oven/bun:1.3.9
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3100
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY --from=build /app/src ./src
USER bun
EXPOSE 3100
CMD ["sh", "-c", "bun src/migrate.ts && exec bun src/index.ts"]
