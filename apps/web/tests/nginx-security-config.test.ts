import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const template = readFileSync(
  path.join(repoRoot, "deploy/nginx/parkourforge-vps.conf.template"),
  "utf8",
);
const installer = readFileSync(
  path.join(repoRoot, "deploy/nginx/install-parkourforge-nginx.sh"),
  "utf8",
);

describe("nginx production boundary", () => {
  it("drops unknown HTTP and HTTPS Host values", () => {
    assert.match(template, /listen 80 default_server;/);
    assert.match(template, /listen 443 ssl default_server;/);
    assert.ok((template.match(/return 444;/g) ?? []).length >= 2);
  });

  it("blocks direct worker and unsigned render paths before the general API proxy", () => {
    const jobs = template.indexOf("location ^~ /api/jobs");
    const fix = template.indexOf("location = /fix");
    const renders = template.indexOf("location ^~ /generated/renders/");
    const api = template.indexOf("location /api/");
    assert.ok(jobs >= 0 && jobs < api);
    assert.ok(fix >= 0 && fix < api);
    assert.ok(renders >= 0 && renders < api);
    assert.match(template, /location \^~ \/api\/jobs[\s\S]*?return 404;/);
    assert.match(template, /location \^~ \/generated\/renders\/[\s\S]*?return 404;/);
  });

  it("keeps health and signed Library routes on the Next.js origin", () => {
    assert.match(template, /location = \/healthz/);
    assert.match(template, /location \/api\/[\s\S]*?proxy_pass http:\/\/127\.0\.0\.1:3000;/);
    assert.doesNotMatch(template, /location[^\n]*\/api\/library\/file[^\n]*return (?:403|404)/);
  });

  it("sets defense-in-depth browser headers at the VPS edge", () => {
    assert.match(template, /Content-Security-Policy/);
    assert.match(template, /X-Frame-Options/);
    assert.match(template, /X-Content-Type-Options/);
    assert.match(template, /Referrer-Policy/);
  });

  it("rate-limits login at nginx in addition to the Route Handler limit", () => {
    assert.match(template, /limit_req_zone \$binary_remote_addr zone=parkourforge_login/);
    assert.match(template, /location = \/api\/auth\/login[\s\S]*?limit_req zone=parkourforge_login/);
    assert.match(template, /limit_req_status 429/);
  });

  it("rolls nginx back for command failures and interrupted installs", () => {
    const enabledBackup = installer.indexOf('cp -a "$entry" "$BACKUP_DIR/enabled-');
    const mutation = installer.indexOf("MUTATION_STARTED=1");
    const firstRemoval = installer.indexOf('rm -f "/etc/nginx/sites-enabled/');
    assert.ok(enabledBackup >= 0 && enabledBackup < mutation);
    assert.ok(mutation >= 0 && mutation < firstRemoval);
    assert.match(installer, /trap on_exit EXIT/);
    assert.match(installer, /trap 'exit 130' INT/);
    assert.match(installer, /trap 'exit 143' TERM/);
    assert.match(installer, /trap 'exit 129' HUP/);
    assert.match(installer, /PARKOURFORGE_NGINX_RECOVERY_REQUIRED=/);
    assert.match(installer, /status=70/);
    assert.match(installer, /PARKOURFORGE_NGINX_BACKUP_DIR=/);
  });
});
