# syntax=docker/dockerfile:1.7

ARG NGINX_ACME_IMAGE=chaitin-registry.cn-hangzhou.cr.aliyuncs.com/monkeycode/nginx-acme:1.31.9-acme0.4.1-r1

FROM --platform=$BUILDPLATFORM chaitin-registry.cn-hangzhou.cr.aliyuncs.com/basic/node:26.13.1-alpine AS frontend-tools

WORKDIR /app

RUN npm install --global https://registry.npmjs.org/pnpm/-/pnpm-10.12.4.tgz \
    --fetch-retries=5 \
    --fetch-retry-mintimeout=10000 \
    --fetch-retry-maxtimeout=60000

FROM frontend-tools AS builder
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches/ ./patches/
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

FROM ${NGINX_ACME_IMAGE} AS ingress
COPY nginx.conf /etc/nginx/nginx.conf
COPY nginx/ /etc/nginx/monkeyai/
COPY --chmod=755 entrypoint.sh /usr/local/bin/monkeyai-entrypoint

USER nginx

EXPOSE 8080 8443

ENTRYPOINT ["/usr/local/bin/monkeyai-entrypoint"]
CMD ["nginx", "-g", "daemon off;"]

FROM frontend-tools AS client-builder
COPY --from=web-client /package.json /pnpm-lock.yaml /pnpm-workspace.yaml ./
COPY --from=web-client /patches/ ./patches/
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
COPY --from=web-client /index.html /vite.config.ts /postcss.config.cjs /tailwind.config.cjs /tsconfig*.json ./
COPY --from=web-client /scripts/ ./scripts/
COPY --from=web-client /src/ ./src/
COPY --from=web-client /public/ ./public/
RUN pnpm build

FROM ${NGINX_ACME_IMAGE}
COPY static.conf /etc/nginx/nginx.conf
USER nginx
EXPOSE 8080
ENTRYPOINT ["nginx"]
CMD ["-g", "daemon off;"]
COPY --from=builder --chown=nginx:nginx /app/dist /usr/share/nginx/html
COPY --from=client-builder --chown=nginx:nginx /app/dist/ /usr/share/nginx/html/client/
