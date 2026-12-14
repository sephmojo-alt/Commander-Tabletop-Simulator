FROM node:22-alpine

WORKDIR /app

# Copy workspace manifests first for clean Docker layer caching
COPY package.json package-lock.json* ./
COPY packages/engine/package.json packages/engine/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/

RUN npm install

# Copy full monorepo and build client SPA
COPY . .
RUN npm --workspace=@mind-sculptor/client run build

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787

EXPOSE 8787

CMD ["npm", "run", "start"]
