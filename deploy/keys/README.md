# VPS access material

This directory contains public, non-secret material only. Never commit an SSH
private key, API token, password, `.env.local`, or production environment dump.

## ParkourForge worker key

- Client public key: `hetzner-parkour-worker.pub`
- Client key fingerprint: `SHA256:RFDDg9dTNhcfow+fF1cSNCLjLJRmsfS6FmUnT4gBG0c`
- VPS address: `5.161.227.73`
- VPS user: `root`

The corresponding private key must be supplied through an encrypted secret
store. For GitHub Actions use a repository or environment secret named
`VPS_SSH_PRIVATE_KEY`; do not create a tracked private-key file.

Other production-only values that belong in GitHub/Vercel/VPS secret stores,
not in Git, include:

- `WORKER_PROXY_TOKEN`
- `HARD_AD_UPLOAD_TICKET_SECRET`
- `OPERATOR_AUTH_SECRET`
- `OPERATOR_PASSWORD_HASH`
- `ARTIFACT_DOWNLOAD_SECRET`
- provider API keys and access tokens

## VPS host-key fingerprints

The following fingerprints were observed from `5.161.227.73` on 2026-08-24.
Verify them through the Hetzner console before using them as a new trust root:

- RSA: `SHA256:pI0j2KwZMJGA+GHIFh9phntZfGCoiVEA+JlDbC1+3zs`
- ECDSA: `SHA256:fSykr+H1b1lnZtnw9vtiBWrOVk2HzT5h4CtR8O61dHU`
- ED25519: `SHA256:aLpix9aUB+ou3zdY54pwHv1QRxawLiPryE5uqbYSeog`

## Local setup

Copy `.env.example` to `.env.local` and fill values from the approved secret
store. `.env.local` is intentionally ignored by Git.
