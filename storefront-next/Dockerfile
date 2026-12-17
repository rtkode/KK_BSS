# The Next.js storefront server. Build from the repository root (it needs storefront-templates/_kit):
#   docker build -f storefront-next/Dockerfile .
FROM node:22-alpine AS build
WORKDIR /src
COPY storefront-templates/_kit/customer.tsx storefront-templates/_kit/customer.tsx
COPY storefront-next/package.json storefront-next/package-lock.json storefront-next/
RUN cd storefront-next && npm ci --no-audit --no-fund
COPY storefront-next storefront-next
RUN cd storefront-next && NEXT_TELEMETRY_DISABLED=1 npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build /src/storefront-next/.next/standalone ./
COPY --from=build /src/storefront-next/.next/static ./.next/static
USER node
EXPOSE 3000
CMD ["node", "server.js"]
