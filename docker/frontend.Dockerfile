FROM node:22-alpine AS builder

WORKDIR /app

# Install dependencies first (cached unless package files change)
COPY package.json package-lock.json* ./
RUN npm ci --no-audit --no-fund

# Copy build inputs
COPY index.html tsconfig.json vite.config.ts ./
COPY firebase-applet-config.json ./
COPY public ./public
COPY src ./src

ARG VITE_GOOGLE_MAPS_API_KEY=""
ENV VITE_GOOGLE_MAPS_API_KEY=${VITE_GOOGLE_MAPS_API_KEY}

RUN npm run build

# ── Production image: nginx serving static assets only ──────────────────────
FROM nginx:1.27-alpine

COPY --from=builder /app/dist /usr/share/nginx/html
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 3000

CMD ["nginx", "-g", "daemon off;"]
