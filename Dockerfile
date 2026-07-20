FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    fonts-liberation \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libc6 \
    libcairo2 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libexpat1 \
    libfontconfig1 \
    libgcc-s1 \
    libgbm1 \
    libglib2.0-0 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libstdc++6 \
    libx11-6 \
    libx11-xcb1 \
    libxcb1 \
    libxcb-shm0 \
    libxcomposite1 \
    libxcursor1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxi6 \
    libxkbcommon0 \
    libxrandr2 \
    libxrender1 \
    libxshmfence1 \
    libxss1 \
    libxtst6 \
    python3 \
    make \
    g++ \
    xdg-utils \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./

ENV PUPPETEER_CACHE_DIR=/app/.cache/puppeteer

RUN npm ci --only=production

RUN ldd /app/.cache/puppeteer/chrome/*/chrome-linux64/chrome 2>/dev/null | grep 'not found' && { echo 'MISSING LIBRARIES!'; exit 1; } || echo 'All libraries satisfied'

COPY servicio-guias.mjs batch-guias.mjs pdf-utils.mjs ./

RUN mkdir -p output && chown -R node:node /app

USER node

EXPOSE 9001

CMD ["node", "servicio-guias.mjs"]
