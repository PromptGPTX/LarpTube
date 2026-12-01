FROM node:22-alpine

# Install FFmpeg and yt-dlp for thumbnails, transcoding, audio export, and URL imports
RUN apk add --no-cache ffmpeg yt-dlp python3

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p /app/data/cache /app/uploads/channels /app/uploads/videos /app/uploads/subtitles /app/uploads/posts /app/uploads/comments

ENV NODE_ENV=production \
    PORT_MAIN=3000 \
    PORT_KIDS=3001 \
    PORT_MUSIC=3002 \
    PORT_STUDIO=3003 \
    DATA_DIR=/app/data \
    UPLOADS_DIR=/app/uploads

EXPOSE 3000 3001 3002 3003

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
