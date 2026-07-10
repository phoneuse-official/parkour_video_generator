# ParkourForge nginx security boundary

This template removes the old public Python-worker routes. Public traffic can
reach only Next.js, except for the read-only `/healthz` response. In particular:

- unknown `Host` values are dropped with nginx status 444;
- `/api/jobs`, `/fix`, `/static`, and unsigned `/generated/renders/*` return 404;
- `/api/library/file/*` still reaches Next.js, where the short-lived signature
  is verified;
- `/api/worker/*` reaches Next.js and then requires an operator session or the
  shared internal proxy token;
- `/api/auth/login` has an nginx per-IP request limit in addition to the
  application-level failure window and `Retry-After` response.

Validate arguments without changing the machine:

```bash
sudo deploy/nginx/install-parkourforge-nginx.sh \
  --server-name 5.161.227.73.sslip.io \
  --cert-fullchain /etc/letsencrypt/live/5.161.227.73.sslip.io/fullchain.pem \
  --cert-key /etc/letsencrypt/live/5.161.227.73.sslip.io/privkey.pem
```

Add `--apply` only during a controlled maintenance window. The installer moves
conflicting enabled symlinks to `/etc/nginx/parkourforge-backups/<timestamp>`,
runs `nginx -t`, reloads nginx, and restores the previous configuration if
validation or reload fails. It never leaves `.bak` files under `sites-enabled`.

After the Next.js and Python services have the same `WORKER_PROXY_TOKEN`, run:

```bash
deploy/nginx/verify-parkourforge-edge.sh \
  --origin https://5.161.227.73.sslip.io \
  --env-file /opt/parkourforge/.env.local \
  --signed-library-url 'https://5.161.227.73.sslip.io/api/library/file/...?...'
```

Do not install the nginx boundary before the application changes and Token are
active: the old direct Remix editor/download URLs intentionally stop working.
