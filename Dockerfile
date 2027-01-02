# syntax=docker/dockerfile:1

# The portable player is built in isolation. Neither Mono nor the compiler ships in Madar.
FROM debian:trixie-slim AS graphics-control
RUN apt-get update && apt-get install -y --no-install-recommends mono-mcs libmono-system-windows-forms4.0-cil libmono-system-web-extensions4.0-cil libmono-system-drawing4.0-cil libmono-system-security4.0-cil
WORKDIR /player
COPY tools/studio-sync/StudioLink.cs tools/studio-sync/StudioHelp.cs ./
COPY public/studio-help/graphics.png ./StudioHelp.png
COPY tools/graphics-control/*.cs ./
COPY tools/graphics-control/MadarGraphics.ico ./
RUN mcs -langversion:5 -target:winexe -win32icon:MadarGraphics.ico -optimize+ -out:MadarGraphics.exe -r:System.Drawing -r:System.Windows.Forms -r:System.Web.Extensions -r:System.Security -resource:StudioHelp.png,StudioHelp.png *.cs

# Reuse the Mono toolchain. The reader has its own shell and browser icons.
FROM graphics-control AS prompter-control
WORKDIR /prompter
COPY tools/studio-sync/StudioLink.cs tools/studio-sync/StudioHelp.cs ./
COPY public/studio-help/prompter.png ./StudioHelp.png
COPY tools/graphics-control/MadarInstall.cs tools/graphics-control/MadarStudioDevice.cs ./
COPY tools/prompter-control/*.cs tools/prompter-control/MadarPrompter.ico ./
COPY public/prompter/index.html public/prompter/app.css public/prompter/app.js public/prompter/prompter.svg ./
RUN mcs -langversion:5 -target:winexe -win32icon:MadarPrompter.ico -optimize+ -out:MadarPrompter.exe -r:System.Security \
    -r:System.Drawing -r:System.Windows.Forms -r:System.Web.Extensions \
    -resource:StudioHelp.png,StudioHelp.png -resource:index.html,index.html -resource:app.css,app.css -resource:app.js,app.js -resource:prompter.svg,prompter.svg *.cs

# ---- Build: compile the SPA and bundle the server --------------------------
FROM node:26.13.1-trixie-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

# ---- Runtime: only production dependencies and built assets ----------------
FROM node:26.13.1-trixie-slim AS runtime
ENV NODE_ENV=production \
    DATABASE_ENGINE=postgresql \
    PORT=3000 \
    DATA_DIR=/data \
    XDG_CONFIG_HOME=/tmp/xdg-config \
    XDG_CACHE_HOME=/tmp/xdg-cache
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=graphics-control /player/MadarGraphics.exe ./dist/downloads/MadarGraphics.exe
COPY --from=prompter-control /prompter/MadarPrompter.exe ./dist/downloads/MadarPrompter.exe
# Validate the actual programs against the same guide images served by the site.
RUN node -e 'const read = require("node:fs").readFileSync; for (const app of ["Graphics","Prompter"]) { \
  const image = read("dist/studio-help/"+app.toLowerCase()+".png"); \
  const exe = read("dist/downloads/Madar"+app+".exe"); \
  if (!image.length || !exe.includes(image)) throw Error(app+" offline help mismatch"); }'
COPY --from=build /app/dist-server ./dist-server
# «جسر مدار», downloaded from the storage settings and run on a computer inside the station's network.
COPY --from=build /app/bridge ./bridge
# FFmpeg and Poppler render bounded previews locally, without an external service.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates rclone tzdata ffmpeg poppler-utils && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data /backups /spool/queue && chown -R node:node /data /backups /spool && chmod 0700 /spool/queue
USER node
LABEL org.opencontainers.image.title="Madar NRCS" \
      org.opencontainers.image.source="https://github.com/ahmedahmed1223/Madar-NRSC"
VOLUME ["/data", "/backups"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist-server/server.cjs"]
