# MonkeyAI backend

[中文原文](./README.md)

The Go backend serves the MonkeyAI admin console and AI Work Agents. Both use the same business services and data model, but have separate HTTP contracts and request types. The standalone server composes both surfaces; the supplied Compose stack runs the same executable in separate control and proxy roles.

## Where to start

| Path | Responsibility |
| --- | --- |
| [cmd/server/](./cmd/server/) and [server/](./server/) | Standalone CLI and embeddable server entry points. |
| [internal/app/](./internal/app/) and [internal/httpapi/](./internal/httpapi/) | Application wiring and lifecycle; shared routing, middleware, and response conventions. |
| [api/](./api/) | OpenAPI contracts: [Admin](./api/admin.yaml) at `/api/admin/v1`, [Agent](./api/agent.yaml) at `/api/v1`, and [Host](./api/host.yaml). Model protocol compatibility uses `/v1`. See the [Admin API reference](./api/admin.en.md) and [Agent API reference](./api/agent.en.md) for English examples and operation indexes. |
| [internal/](./internal/) | Feature packages for identity, resources, models, knowledge bases, billing, sessions, devices, and the runtime relay. Keep handlers, SQL, generated repositories, and tests with their feature. |
| [migrations/](./migrations/) and [schema/](./schema/) | PostgreSQL migrations and the derived schema used by sqlc. |
| [docs/](./docs/) and [CONTEXT.md](./CONTEXT.md) | Design decisions, operational notes, and domain terminology. |

## Tools and dependencies

- Go 1.27 (see [go.mod](./go.mod)); GNU Make for the module targets. The service uses `net/http`, `chi/v5`, structured logging via `log/slog`, and serves JSON APIs and upstream model SSE streams.
- PostgreSQL with pgvector for database-backed development. Queries use `pgx/v5` and sqlc v1.30.0. Install the golang-migrate v4 CLI with the PostgreSQL driver for the standalone workflow, or use the Compose migration service.
- RustFS or a compatible S3 endpoint for resource storage. Docker and Compose are needed for the container workflow, not for ordinary Go compilation.

## Run locally

Run the following from `monkeyai/backend`. Start a **local development** PostgreSQL instance with pgvector and a reachable S3-compatible service first. Replace the example values with credentials for those services; do not use production credentials or commit them.

```bash
export MONKEYAI_DATABASE_URL='postgres://monkeyai:dev-password@127.0.0.1:5432/monkeyai?sslmode=disable'
export MONKEYAI_S3_ENDPOINT='http://127.0.0.1:9000'
export MONKEYAI_S3_ACCESS_KEY='your-local-access-key'
export MONKEYAI_S3_SECRET_KEY='your-local-secret-key'
export MONKEYAI_HTTP_ADDR='127.0.0.1:8080'

migrate -path migrations -database "$MONKEYAI_DATABASE_URL" up
make run
```

Startup checks the object bucket and creates it if needed, with a one-minute deadline. The credentials need bucket/object access and, if the bucket does not exist, `s3:CreateBucket`. The defaults are bucket `monkeyai-resources` and region `us-east-1`; use a separate bucket for integration tests.

The public executable wires [stub member writers](./member/empty.go). A fresh database plus environment variables is not enough to create an administrator or sign in. For workflows that require real sign-in, use a development deployment that supplies the member writers via [server.Run](./server/server.go). With a working writer, bootstrap settings are `MONKEYAI_INITIAL_ADMIN_EMAIL`, `MONKEYAI_INITIAL_ADMIN_PASSWORD` (at least 12 characters), and optional `MONKEYAI_INITIAL_ADMIN_NAME`. Bootstrap is for an empty user table; remove the password from the environment after provisioning.

```bash
curl --fail http://127.0.0.1:8080/healthz
curl --fail http://127.0.0.1:8080/readyz
```

`/healthz` reports liveness; `/readyz` also checks PostgreSQL and the resource bucket. Profiling runs separately at `127.0.0.1:6060/debug/pprof/` by default. Run `go run ./cmd/server -h` for flags. See [configuration](./internal/config/), [logging](./docs/logging.md), and the [Compose and operations guide](../README.en.md) for additional settings, mounted data directories, and the full stack. The Compose file does not publish PostgreSQL or RustFS's S3 port to the host; do not assume it supplies the loopback endpoints above.

When running the [admin frontend](../web/README.en.md) separately, set `MONKEYAI_PUBLIC_URL` to the browser-visible Vite origin, normally `http://localhost:5173`, and point **both** Vite proxy environment variables to your local backend. The backend listener is still controlled by `MONKEYAI_HTTP_ADDR`. The public URL is also used for OAuth metadata, callbacks, and post-login redirects; use HTTPS for production.

If you lose the password for an existing **development** administrator, run `go run ./cmd/server reset` (or `./bin/monkeyai-server reset`) against that instance's database. This prints a new password, revokes old sessions and authentication grants, and does not create a user. It needs only `MONKEYAI_DATABASE_URL` or `--database-url`. Do not run it as a smoke test.

## Build, test, and generate code

The module [Makefile](./Makefile) defines these commands. The [Dockerfile](./Dockerfile) is the public backend image build used by [Compose](../docker-compose.yml); the parent Makefile also has private release targets with additional inputs.

```bash
make build                         # bin/monkeyai-server
./bin/monkeyai-server -h            # print startup options without starting services
go test ./internal/model/...       # example feature-level check
go test ./migrations               # includes migration name and up/down pairing checks
make test                          # go test ./...
make check                         # sqlc drift check, tests, and go vet
```

Use a disposable PostgreSQL database for `MONKEYAI_TEST_DATABASE_URL` and an isolated bucket for `MONKEYAI_S3_*` before running `go test ./... -count=1` with integration coverage. Database tests may create and remove temporary schemas; storage tests can leave immutable objects in the test bucket. Without these settings some tests skip. A migration upgrade test also needs the `migrate` executable. For endpoint and relay work, run `go test ./internal/relay/... ./internal/endpoint/... ./internal/session/...`; add `-race` for concurrency changes. The relay's Nginx integration additionally needs Docker and `MONKEYAI_TEST_NGINX_IMAGE`. The application-level relay test needs both the test database and object storage: `go test ./internal/app -run '^TestRuntimeRelayApplication$'`.

When queries or migrations change, use `make generate` and commit the SQL, `schema/schema.sql`, and generated Go files together. Use `make sqlc-check` to check drift without rewriting output. The Makefile pins sqlc through `go run`; `SQLC=sqlc` is an override for an installed copy of the same version. Migrations are the source of truth; the extractor skips data changes and temporary tables. Use `sqlc.narg` for nullable parameters and explicit PostgreSQL array types. Do not edit generated files or assemble application SQL strings by hand.

Create migrations with `migrate create -ext sql -dir migrations -seq <feature>_<action>`, then check for sequence collisions before merging. Never rewrite a published migration or force an old, incompatible migration history onto the current schema. See the [migration guide](./migrations/README.md) before upgrading or testing a rollback.

## Contributor notes

- Follow [AGENTS.md](./AGENTS.md). Keep changes in the owning feature; coordinate changes to dependencies, wiring, shared HTTP code, and OpenAPI contracts. Register routes explicitly through `app`, not `init`. Define small interfaces in the consuming package, keep HTTP DTOs separate from domain objects, and avoid generic catch-all packages. Use receiver-returning `WithXxx` methods for optional configuration; reserve underscores in hand-written file names for tests and platform suffixes.
- **Design resources:** [designcatalog](./internal/designcatalog/) owns immutable snapshots, validation, and media access; [resourceimport](./internal/resourceimport/) handles import plans, receipts, and retries. At `/api/v1/design-resources`, JSON and ZIP use Agent authentication; media uses a separate short-lived token. See the [import guide](../design/design-resource-import.md) and [authentication setup](../design/agent-auth-settings.md).
- **Devices and remote execution:** The legacy WebSocket bridge keeps live connections and queues in memory; don't run two bridge owners during a rolling restart or retry requests whose outcome is unknown. Use the configured public origin for WS/WSS. The relay is on by default (`MONKEYAI_RUNTIME_RELAY=false` disables it). Keep `MONKEYAI_RUNTIME_STATE_DIR` writable and persistent; losing it changes the server identity. In Compose the runtime bind mount must be writable by UID 10001. In split deployments keep ingress, control, and proxy versions aligned. See the [endpoint map](./internal/endpoint/guidelines.md), [relay map](./internal/relay/guidelines.md), and [runtime protocol](../design/remote-runtime-protocol.md). Optional execution previews require a distinct wildcard origin and matching TLS certificate at **Nginx ingress**; ordinary file downloads are not execution previews.
- **Resource consistency:** Agent resource endpoints version their responses separately. Apply permission and credential checks on every request; use a read-only Repeatable Read snapshot where a list and its related data need to agree. Preserve hash and ETag semantics, and don't turn a failed resource lookup into an empty response. Keep optimistic concurrency on credit adjustments and move normalized API identifiers through the owning service.
- **MCP tool snapshots:** Resolution uses stored snapshots, not a live fetch on misses. The [refresh worker](./internal/mcp/refresh.go) controls `MONKEYAI_MCP_TOOLS_REFRESH_*` defaults; its ten-minute interval is a target, not an expiration. Run migrations and warm active connections before cutting over so older clients do not mistake a cold tool list for an unavailable connector.
- **Model usage accounting:** Preserve the original JSON encoding and idempotency hashes. Stream parsers may borrow the current SSE event's bytes; do not mutate or reuse that view across event reads. Estimate input use only when the upstream does not supply it.
