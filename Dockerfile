FROM node:20-slim AS base

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl unzip jq ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Install AWS CLI v2
RUN curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip" -o /tmp/awscli.zip \
    && unzip -q /tmp/awscli.zip -d /tmp \
    && /tmp/aws/install \
    && rm -rf /tmp/aws /tmp/awscli.zip

# Install kubectl
RUN curl -fsSLo /usr/local/bin/kubectl "https://dl.k8s.io/release/$(curl -fsSL https://dl.k8s.io/release/stable.txt)/bin/linux/$(dpkg --print-architecture)/kubectl" \
    && chmod +x /usr/local/bin/kubectl

# Install Claude Code CLI
RUN npm install -g @anthropic-ai/claude-code

# Install pnpm
RUN corepack enable && corepack prepare pnpm@latest --activate

# ─── Build stage ─────────────────────────────────────────────
FROM base AS build

WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* tsconfig.json ./
COPY packages/ packages/
RUN pnpm install --frozen-lockfile || pnpm install
RUN pnpm build

# ─── Runtime stage ───────────────────────────────────────────
FROM base AS runtime

WORKDIR /app
COPY --from=build /app/package.json /app/pnpm-workspace.yaml /app/tsconfig.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages

# Agents are mounted at runtime
VOLUME /app/agents

EXPOSE 3978

CMD ["node", "packages/gateway/dist/index.js"]
