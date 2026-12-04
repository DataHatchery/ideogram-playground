FROM node:22-bookworm-slim

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
ENV IDEOGRAM_PLAYGROUND_DATA_DIR=/data

WORKDIR /app

RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod=false

COPY . .
RUN pnpm build

ENV NODE_ENV=production
EXPOSE 4173
VOLUME ["/data"]
CMD ["pnpm", "start"]
