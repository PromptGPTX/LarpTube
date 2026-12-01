# Production Server Hosting Guide

LarpTube runs **4 standalone Express HTTP services** inside a single Node.js process (`server.js`), backed by local SQLite (`node:sqlite`) and disk media storage.

| App | Default Port | `.env` Override | Public Subdomain Example |
| :--- | :--- | :--- | :--- |
| **LarpTube (Main)** | `3000` | `PORT_MAIN` | `https://larptube.example.com` |
| **LarpTube Kids** | `3001` | `PORT_KIDS` | `https://kids.larptube.example.com` |
| **LarpTube Music** | `3002` | `PORT_MUSIC` | `https://music.larptube.example.com` |
| **LarpTube Studio** | `3003` | `PORT_STUDIO` | `https://studio.larptube.example.com` |

---

## Option 1: Docker Compose (Recommended)

1. Install Docker & Docker Compose on your server.
2. Clone the repository and prepare `.env`:
   ```bash
   git clone https://github.com/PromptGPTX/LarpTube.git
   cd LarpTube
   cp .env.example .env
   nano .env
   ```
3. Build and run:
   ```bash
   docker compose up -d --build
   docker compose logs -f
   ```
4. Verify health:
   ```bash
   curl http://localhost:3000/api/health
   ```

Persistent SQLite data is stored in `./data` and uploaded videos/images in `./uploads` via mounted Docker volumes.

---

## Option 2: Ubuntu / Debian VPS (Bare Metal + PM2 or systemd)

### 1. Install Node.js 22+ and FFmpeg
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get update
sudo apt-get install -y nodejs ffmpeg git nginx
node -v   # Confirm v22.5.0 or higher
ffmpeg -version
```

### 2. Clone & Install Dependencies
```bash
sudo mkdir -p /opt/larptube
sudo chown -R "$USER":"$USER" /opt/larptube
git clone https://github.com/PromptGPTX/LarpTube.git /opt/larptube
cd /opt/larptube
npm ci --omit=dev
cp .env.example .env
```

Edit `.env` for production domains and security:
```env
PORT_MAIN=3000
PORT_KIDS=3001
PORT_MUSIC=3002
PORT_STUDIO=3003

PUBLIC_URL_MAIN=https://larptube.example.com
PUBLIC_URL_KIDS=https://kids.larptube.example.com
PUBLIC_URL_MUSIC=https://music.larptube.example.com
PUBLIC_URL_STUDIO=https://studio.larptube.example.com

CORS_ORIGINS=https://larptube.example.com,https://kids.larptube.example.com,https://music.larptube.example.com,https://studio.larptube.example.com
COOKIE_DOMAIN=.example.com
AUTH_SESSION_SECRET=<generate-with: openssl rand -hex 32>
GOOGLE_REDIRECT_URI=https://larptube.example.com/api/auth/google/callback
LARPTUBE_API_REQUIRE_KEY=true
```

### 3. Run with `systemd` (Built-in Service Manager)
Create `/etc/systemd/system/larptube.service`:
```ini
[Unit]
Description=LarpTube 4-App Media Platform
After=network.target

[Service]
Type=simple
User=www-data
Group=www-data
WorkingDirectory=/opt/larptube
EnvironmentFile=/opt/larptube/.env
ExecStart=/usr/bin/node /opt/larptube/server.js
Restart=always
RestartSec=3
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
```

Enable and start:
```bash
sudo chown -R www-data:www-data /opt/larptube/data /opt/larptube/uploads
sudo systemctl daemon-reload
sudo systemctl enable --now larptube
sudo systemctl status larptube
```

Or run with **PM2**:
```bash
sudo npm install -g pm2
pm2 start server.js --name larptube
pm2 save
pm2 startup
```

---

## Option 3: Reverse Proxy (Nginx or Caddy + Free HTTPS)

### Nginx Configuration (`/etc/nginx/sites-available/larptube.conf`)
Supports large video uploads (`client_max_body_size 5G`), HTTP `206` byte-range video seeking, and all 4 subdomains:

```nginx
# Main LarpTube (:3000)
server {
    listen 80;
    server_name larptube.example.com;
    client_max_body_size 5G;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
        proxy_read_timeout 600s;
    }
}

# LarpTube Kids (:3001)
server {
    listen 80;
    server_name kids.larptube.example.com;
    client_max_body_size 256M;

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}

# LarpTube Music (:3002)
server {
    listen 80;
    server_name music.larptube.example.com;
    client_max_body_size 1G;

    location / {
        proxy_pass http://127.0.0.1:3002;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}

# LarpTube Studio (:3003)
server {
    listen 80;
    server_name studio.larptube.example.com;
    client_max_body_size 5G;

    location / {
        proxy_pass http://127.0.0.1:3003;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
        proxy_read_timeout 600s;
    }
}
```

Enable SSL with Certbot:
```bash
sudo ln -s /etc/nginx/sites-available/larptube.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d larptube.example.com -d kids.larptube.example.com -d music.larptube.example.com -d studio.larptube.example.com
```

### Caddy Configuration (`Caddyfile` — Auto-HTTPS)
```caddyfile
larptube.example.com {
    reverse_proxy 127.0.0.1:3000
}
kids.larptube.example.com {
    reverse_proxy 127.0.0.1:3001
}
music.larptube.example.com {
    reverse_proxy 127.0.0.1:3002
}
studio.larptube.example.com {
    reverse_proxy 127.0.0.1:3003
}
```

---

## Production Security Checklist

- Keep `.env` chmod `600` (`chmod 600 .env`) and NEVER commit it.
- Set a strong 64-char random `AUTH_SESSION_SECRET` (`openssl rand -hex 32`).
- Set `LARPTUBE_API_REQUIRE_KEY=true` if you want all `/api/v1/*` reads to require an API key.
- Lock down raw ports `3000-3003` with `ufw` if Nginx/Caddy sits in front (`sudo ufw allow 'Nginx Full'`).
- Schedule regular backups of `./data/larptube.db` and `./uploads` (see [DATABASE.md](./DATABASE.md)).
