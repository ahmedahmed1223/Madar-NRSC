FROM node:26.13.1-bookworm AS editor
WORKDIR /studio
RUN git init -q && git fetch --depth=1 https://github.com/zerodensity/ograf-studio.git 218385a1d9d8c59ca439fb5941b490b224991cc3 && git checkout --detach FETCH_HEAD
COPY Dockerfile nginx.conf prepare.mjs adapter.ts.txt README.md /adapter/
ARG MADAR_ORIGIN
RUN node /adapter/prepare.mjs && git archive --format=tar HEAD -o /source.tar && \
    tar -rf /source.tar apps/editor/src/App.tsx apps/editor/src/main.tsx apps/editor/src/madar.ts apps/editor/src/panels/Menubar.tsx -C / adapter && gzip /source.tar
RUN npm ci --ignore-scripts --no-audit --no-fund && npm run build --workspace @ograf-editor/ograf-runtime && \
    cd apps/editor && ../../node_modules/.bin/vite build && \
    grep -qF 'madar.ograf.ready.v1' dist/assets/main-*.js && \
    grep -qF 'madar.ograf.media-result.v1' dist/assets/main-*.js
RUN sed "s@MADAR_ORIGIN@$MADAR_ORIGIN@g" /adapter/nginx.conf > /site.conf

FROM nginxinc/nginx-unprivileged:stable-alpine
COPY --from=editor /studio/apps/editor/dist/ /usr/share/nginx/html/
COPY --from=editor /source.tar.gz /usr/share/nginx/html/madar-source.tar.gz
COPY --from=editor /site.conf /etc/nginx/conf.d/default.conf
EXPOSE 8080
