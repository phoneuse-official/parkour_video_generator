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
    const history = template.indexOf("location ^~ /generated/history/");
    const api = template.indexOf("location /api/");
    assert.ok(jobs >= 0 && jobs < api);
    assert.ok(fix >= 0 && fix < api);
    assert.ok(renders >= 0 && renders < api);
    assert.ok(history >= 0 && history < api);
    assert.match(template, /location \^~ \/api\/jobs[\s\S]*?return 404;/);
    assert.match(template, /location \^~ \/generated\/renders\/[\s\S]*?return 404;/);
    assert.match(template, /location \^~ \/generated\/history\/[\s\S]*?return 404;/);
  });

  it("keeps health and signed Library routes on the Next.js origin", () => {
    assert.match(template, /location = \/healthz/);
    assert.match(template, /location \/api\/[\s\S]*?proxy_pass http:\/\/127\.0\.0\.1:3000;/);
    assert.doesNotMatch(template, /location[^\n]*\/api\/library\/file[^\n]*return (?:403|404)/);
  });

  it("exposes only the exact ticketed direct-upload paths to the Python worker", () => {
    const direct = template.indexOf("location = /api/direct-upload/hard-ad");
    const api = template.indexOf("location /api/");
    assert.ok(direct >= 0 && direct < api);
    const block = template.slice(direct, api);
    assert.match(block, /client_max_body_size 1000m;/);
    assert.match(template, /map \$parkourforge_deploy_probe_local \$parkourforge_upload_limit_key/);
    assert.match(template, /1\s+"";/);
    assert.match(template, /limit_conn_zone \$parkourforge_upload_limit_key zone=parkourforge_upload/);
    assert.match(template, /limit_req_zone \$parkourforge_upload_limit_key zone=parkourforge_hard_ad_upload_rate:10m rate=1r\/m;/);
    assert.match(template, /limit_req_zone \$parkourforge_upload_limit_key zone=parkourforge_source_upload_rate:10m rate=10r\/m;/);
    assert.match(block, /limit_req zone=parkourforge_hard_ad_upload_rate burst=5 nodelay;/);
    assert.match(block, /limit_req zone=parkourforge_source_upload_rate burst=20 nodelay;/);
    assert.match(block, /limit_conn parkourforge_upload 2;/);
    assert.match(block, /limit_conn_status 429;/);
    assert.match(block, /proxy_pass http:\/\/127\.0\.0\.1:8789;/);
    assert.match(block, /proxy_request_buffering off;/);
    assert.match(block, /proxy_set_header Authorization \$http_authorization;/);
    assert.match(block, /proxy_set_header X-Worker-Token "";/);
    assert.match(block, /proxy_set_header X-ParkourForge-Worker-Proxy-Token "";/);
    assert.doesNotMatch(template, /location \^~ \/api\/direct-upload/);
  });

  it("enforces the persistent deployment gate before every public app proxy", () => {
    for (const [location, upstream] of [
      ["location = /api/direct-upload/hard-ad", "proxy_pass http://127.0.0.1:8789;"],
      ["location = /api/direct-upload/source", "proxy_pass http://127.0.0.1:8789;"],
      ["location = /api/auth/login", "proxy_pass http://127.0.0.1:3000;"],
      ["location /api/", "proxy_pass http://127.0.0.1:3000;"],
      ["location /", "proxy_pass http://127.0.0.1:3000;"],
    ]) {
      const start = template.indexOf(location);
      assert.ok(start >= 0, location);
      const nextProxy = template.indexOf(upstream, start);
      assert.ok(nextProxy > start, `${location} proxy`);
      const block = template.slice(start, nextProxy);
      for (const marker of [
        "write-gate",
        "transaction-active",
        "recovery-required",
        "activation-committed",
      ]) {
        assert.match(block, new RegExp(`if \\(-f /opt/parkourforge-deploy-lock/${marker}\\)`));
      }
      assert.match(block, /parkourforge_deploy_probe_local = 1/);
      assert.match(block, /return 503;/);
    }
    const health = template.slice(
      template.indexOf("location = /healthz"),
      template.indexOf("location ^~ /api/jobs"),
    );
    assert.doesNotMatch(health, /parkourforge-deploy-lock/);
    assert.match(template, /geo \$parkourforge_deploy_probe_local/);
    assert.match(template, /127\.0\.0\.1 1;/);
    assert.match(template, /::1\s+1;/);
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
