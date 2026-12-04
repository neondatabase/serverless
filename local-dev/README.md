# Local development without a Neon database

This spins up a throwaway Postgres instance plus Neon's open-source
[wsproxy](https://github.com/neondatabase/wsproxy) WebSocket-to-TCP proxy, so
you can use `@neondatabase/serverless` against plain local Postgres instead
of a hosted Neon database. Useful for offline development and for testing
without a Neon project.

See [#18](https://github.com/neondatabase/serverless/issues/18) and
[#33](https://github.com/neondatabase/serverless/issues/33) for the
background: `DEPLOY.md` documents a production-grade setup (nginx, systemd,
TLS certs); this is the stripped-down, local-only equivalent of the same
proxy, with no TLS required since traffic never leaves the machine.

## Start it

```bash
docker compose -f local-dev/docker-compose.yml up -d
```

This starts:

- `postgres`, a plain Postgres 16 instance on `localhost:5432`
- `wsproxy`, listening on `localhost:8080`, allowed (via `ALLOW_ADDR_REGEX`)
  to forward only to the `postgres` service on port 5432

## Configure the driver

```javascript
import { neonConfig } from '@neondatabase/serverless';

neonConfig.wsProxy = 'localhost:8080/v1';
neonConfig.useSecureWebSocket = false; // no TLS needed for a loopback proxy
```

Use a connection string whose host is `postgres` (the compose service name,
resolved via Docker's internal DNS from inside the `wsproxy` container), for
example:

```
postgres://postgres:postgres@postgres:5432/postgres
```

## Stop it

```bash
docker compose -f local-dev/docker-compose.yml down
```
