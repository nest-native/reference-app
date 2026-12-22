# nest-native reference app

<p>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/license-MIT-green.svg" alt="License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.12-brightgreen.svg" alt="Node version" />
  <img src="https://img.shields.io/badge/libraries-6%2F6-0f766e.svg" alt="All six nest-native libraries" />
</p>

A production-shaped **multi-tenant work-tracking SaaS** — think a small Linear/Asana — that puts **all six [nest-native](https://github.com/nest-native) libraries** under realistic backend pressure, on the official [`@nestjs/drizzle`](https://docs.nestjs.com/data/drizzle) module for persistence and the official [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox) module for reliable domain events, and composes them the way a real product would: a typed API, reliable domain events, an event backbone, deferred background jobs, a documented event catalog, a streaming AI assistant, brute-force login lockout, and tag-invalidated read caching.

It is not a product. It **serves the libraries** — a credible demo a team could adapt, and a feedback loop: if something feels awkward here, that's signal to add API in a separate PR to the relevant library (that's how, for example, `MessagingModule.forRoot`'s `imports` option and `KafkaInboxConsumer`'s `dedupKey` argument came to exist in `@nest-native/messaging`, which the app ran on before the official outbox).

## The story

Follow one journey through the code and every library shows up where a real system would reach for it:

1. **An org invites a teammate.** `OrganizationOnboardingService.inviteUser()` writes the user + membership + project rows **and** enqueues a `user.invited` event — all in one transaction.
2. **They open a project and work tasks.** Create → assign → complete a task; each writes the task row **and** emits a `task.created` / `task.assigned` / `task.completed` domain event **in the same transaction** (no lost events, no phantom events).
3. **The events flow over a broker — Kafka or RabbitMQ.** A background relay publishes committed events to the broker; consumers turn them into an **activity feed** read-model — deduplicated, so an at-least-once redelivery never double-counts.
4. **Assigning schedules a reminder.** The same delivery that projects `task.assigned` into the feed also enqueues a delayed **assignment-reminder job** — in the same transaction, keyed by the event's dedup key — and the worker fires it exactly once when due. The queue is a table in the same database; no Redis.
5. **Nightly, nobody enqueues anything.** A `job_schedules` row declared at bootstrap makes the worker enqueue a **stale-task sweep** on a cron — it survives restarts, is safe across instances, and can be turned off at runtime without a deploy.
5. **The event contracts are published.** An **AsyncAPI 3.0 catalog** at `/asyncapi` documents every event so another team could subscribe to your streams.
6. **AI reads the activity.** A streaming **project assistant** turns a project's recent activity into a status update, token by token.

## Six libraries, six chapters

| Library | Its job in the story | Where in the code |
| --- | --- | --- |
| [`@nest-native/trpc`](https://github.com/nest-native/trpc) | **The typed API** — task CRUD, project queries, the activity feed, all typesafe end-to-end; the superjson transformer keeps the feed's `Date`s real across the wire (the client link is *required* to match, at compile time), and failed validations reach the client as flattened Zod field errors (`error.data.zodError`); Nest enhancers compose over procedures the usual way — `@UseGuards(AuthGuard, RolesGuard)` plus per-procedure `@Roles(...)` metadata | `src/modules/*/**.router.ts` (`@Router`, `@Query`/`@Mutation`), `src/trpc/` (transformer, error formatting, response meta), generated `AppRouter` |
| [`@nest-native/kafka`](https://github.com/nest-native/kafka) | **The event backbone** — the official outbox relays through `@nest-native/kafka/outbox`'s `KafkaOutboxTransport`, configured to write the app's wire; `@KafkaConsumer`s build read-models, recording each delivery in the outbox's inbox | the Kafka profile in `src/app.module.ts`, `src/modules/outbox/kafka-outbox.transport.ts`, `src/modules/inbox/*.consumer.ts` |
| [`@nest-native/jobs`](https://github.com/nest-native/jobs) | **Deferred work** — the assignment reminder: enqueued in the same transaction as the `task.assigned` projection (`uniqueKey` = the event's dedup key), executed exactly once by the worker — **plus recurring work**: a DB-stored cron schedule drives the nightly stale-task sweep | `src/modules/reminders/`, `TaskAssignedProjection` in `src/modules/activity/`, `src/database/schema/jobs.ts` |
| [`@nest-native/asyncapi`](https://github.com/nest-native/asyncapi) | **The event catalog** — an AsyncAPI 3.0 doc so other teams integrate with your streams | `src/modules/events-catalog/`, served at `/asyncapi` from `src/main.ts` |
| [`@nest-native/cache`](https://github.com/nest-native/cache) | **Read caching without Redis** — expensive reads (`projects.*`, `activity.list`) cached in an in-memory L1 with **tag-based invalidation**: mutations evict by tag (`project:42`), the activity projection invalidates its own feed at the write site, and every entry's TTL is only the backstop. Coherence travels through `@stalefree/core`'s bus seam (in-process by default; set `CACHE_SOCKET_PATH` for the app + worker split) | `src/cache/cache.setup.ts` (`CacheModule.forRootAsync`), `projects.router.ts` + `activity.router.ts` (`wrap` + tags), `activity.service.ts` (write-site invalidation) |
| [`@nest-native/lockout`](https://github.com/nest-native/lockout) | **Brute-force defense** — failed logins lock an identity (by email OR source IP) *before* the credential is checked; a Drizzle-backed counter on the same SQLite DB, `Retry-After` on the lock, reset on success. tRPC has no HTTP body for the guard's extractor to read, so the login handler calls `LockoutService` directly — the library's documented non-HTTP-transport recipe | `src/auth/lockout.setup.ts` (`LockoutModule.forRootAsync`), `src/auth/auth.service.ts` (`check` → `reportFailure`/`reportSuccess`) |

Underneath, the official [`@nestjs/drizzle`](https://docs.nestjs.com/data/drizzle) module registers the database (`src/database/`). Repositories are plain `@Injectable()` providers that take it with `@InjectDrizzle()`, or with `@InjectTransaction()` when they must join the caller's transaction, and every library reaches it through `getDrizzleToken()`. [`@nestjs-cls/transactional`](https://www.npmjs.com/package/@nestjs-cls/transactional) (with the official Drizzle adapter) ties the outbox write to the business write — its `transactionMode: 'auto'` runs the same `@Transactional()` code against better-sqlite3's synchronous driver locally and an async driver in production.

The domain events run on the official [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox) module (`src/modules/outbox/`): a service adds its message with `Outbox.add(tx, …)` inside its own transaction, the worker's relay publishes what committed (leases, retries with backoff, a dead-letter table), and every consumer keeps an inbox that drops redeliveries. The module ships stores for PostgreSQL and MySQL; on SQLite the app implements the module's public store contract itself (`SqliteOutboxStore`) and runs the module's own contract suites against it. One SQLite file shared by the API and the worker is this demo's setup — the module's production checklist keeps the outbox on a database server, which is what the Postgres recipe in [`docs/architecture.md`](docs/architecture.md#production-deployment-recipe) switches to.

The project assistant (`src/modules/assistant/`, `POST /projects/:projectId/assistant`) streams with the [AI SDK](https://ai-sdk.dev) directly. Its controller takes the response with `@Res()` and does everything that can fail before it writes a byte, so a refused or invalid request still gets a plain HTTP error (401, 403, 400, 404); then it pipes `streamText()`'s UI-message stream to the response with the SDK's own `pipeUIMessageStreamToResponse()`, and an `AbortController` stops the model call when the client disconnects. By default the model is an offline one (`offline-model.ts`) that replays a digest of the activity feed, so CI needs no key and no network; set `OPENAI_API_KEY` and the same endpoint streams from OpenAI. The official [`@nestjs/ai`](https://docs.nestjs.com/ai/overview) module does this for NestJS 12 only, so the assistant moves to it when the app moves to NestJS 12 (see [Compatibility](#compatibility)).

## Three profiles, one codebase

Everything above runs **with no infrastructure** by default:

- **In-process (default)** — the outbox's built-in `local` transport runs the app's `@OnOutboxMessage()` handlers, each behind its own inbox, and they build the activity feed. SQLite in a file, no broker. This is what the tests exercise.
- **Kafka** — set `KAFKA_BROKERS` and the exact same domain code relays through `@nest-native/kafka`'s `KafkaOutboxTransport` to a real cluster, with `@KafkaConsumer`s on the other side. The event bodies, dedup keys, and wire headers are identical; only the transport swaps. `KAFKA_DRIVER=platformatic` runs the same profile on `@platformatic/kafka`, a client with no native addon, through `@nest-native/kafka/platformatic`; unset, it runs on Confluent's client. Under this profile `GET /health/ready` answers 503 while the cluster is unreachable, through the library's `KafkaHealthIndicator`.
- **RabbitMQ** — set `RABBITMQ_URL` instead and the same code relays through the app's `RabbitOutboxTransport` to one topic exchange: a message counts as published only once the broker has acked it on a confirm channel and not returned it. Consumers on the app's `RabbitInbox` engine run the same read-sides as the Kafka consumers, from quorum queues the app declares at startup — the task lifecycle's three topics share one queue, routed by key — and poison lands in a dead-letter queue with its reason. The two broker profiles are exclusive; set one.

## Auth, tenancy, and roles

Login mints an HS256 JWT that **snapshots one active organization** — the
caller's *oldest* membership (`created_at`, then `id` as the tiebreak, so
repeated logins always resolve the same tenant). The token carries no role.

- **Every guarded request re-checks the live membership.** `RolesGuard`
  composes after `AuthGuard` and resolves the caller's membership in the
  token's organization from the database — **reads included**, so revoking a
  membership blocks the next request rather than leaving the member roster, the
  project list, the activity feed and the token-spending AI assistant readable
  until the token expires.
- **`@Roles(...)` narrows a procedure further.** `users.invite` is **admin**
  only; `tasks.create` / `.assign` / `.complete` and `projects.create` accept
  **admin or member**; a **viewer** reads only. Without `@Roles`, holding any
  live membership is enough.
- **The token is a snapshot, never a permission.** It lives for
  `AUTH_TTL_SECONDS` (default 3600 — an invalid value now fails at boot rather
  than minting tokens that never verify) and names one organization; every
  authorization decision is a fresh indexed lookup, deliberately uncached.
- **Tenancy is proven at the write.** Inside the same transaction,
  `tasks.create` requires the project to belong to the caller's org and
  `tasks.assign` requires the assignee to be a member of it. Both refuse with
  exactly the error a nonexistent id gets, so the API is never a cross-tenant
  existence oracle.
- **An invite creates a new account, never attaches an existing one.** Joining
  an organization is the account owner's call, so an admin cannot pull another
  tenant's user into their org (and then assign work to it); the refusal is the
  same whether the address is already a member here or a stranger.

> **Password hashing is synchronous.** `src/auth/password.ts` uses `scryptSync`
> because a short, obviously-correct helper reads better in a reference app —
> but it blocks the event loop for every hash, so concurrent logins queue behind
> each other. Production adopters should move to an async hash or a worker pool;
> that complements `@nest-native/lockout` (which caps how many attempts reach the
> hash at all) rather than replacing it.

## Getting started

Requires **Node ≥ 22.12**: the AI SDK requires 22, and `@nestjs/drizzle` and `@nestjs/outbox`, ESM-only, load through `require(esm)`, unflagged from 22.12.

```bash
nvm use
npm install
DATABASE_URL=./reference-app.db npm run db:migrate
DATABASE_URL=./reference-app.db npm run seed
AUTH_SECRET=dev-secret-must-be-at-least-32-characters-xxxxx \
  DATABASE_URL=./reference-app.db \
  npm run start:dev
```

The API listens on `http://localhost:3000`:

| Surface | Path |
| --- | --- |
| tRPC (typed API) | `/trpc` |
| Health | `/health`, `/health/ready` |
| AsyncAPI catalog (UI / JSON / YAML) | `/asyncapi`, `/asyncapi-json`, `/asyncapi-yaml` |
| AI project assistant (SSE stream) | `POST /projects/:projectId/assistant` |

The seed creates `admin@acme.test` / `admin123!` with a starter org + project. The AI assistant streams from an **offline mock model** by default; set `OPENAI_API_KEY` to swap in a real provider (`@ai-sdk/openai`) with no code change. Run the background worker — the outbox relay **and** the jobs queue in one process — with `npm run start:worker`.

## Walking the journey (curl)

```bash
# 1. create + assign + complete a task (tRPC) → each emits a domain event in-tx
#    (use the typed client in client-smoke/ for a real end-to-end example)
# 2. the worker's outbox relay publishes the events; the activity feed fills up:
#    trpc: activity.list({ projectId })
#    (assigning also scheduled a deferred reminder job — the worker fires it
#     when due; tune with TASK_REMINDER_DELAY_MS)
# 3. inspect the event catalog other teams would integrate against:
curl localhost:3000/asyncapi-json | jq '.channels | keys'   # user.invited, task.created, task.assigned, task.completed
# 4. stream an AI status update for the project's activity:
curl -N -X POST localhost:3000/projects/1/assistant -H 'authorization: Bearer <jwt>'
```

## Repo layout

```
src/
  main.ts                  Nest bootstrap + AsyncApiModule.setup('/asyncapi', ...)
  app.module.ts            Root module, ClsPluginTransactional, OutboxModule in the in-process/Kafka/RabbitMQ messaging profiles
  config/env.ts            loadEnv() — single source of truth (incl. the optional kafka and rabbitmq blocks)
  database/                DrizzleModule wiring + schema (orgs/users/projects/tasks/activity/...) + migrations
  auth/                    scrypt passwords, HS256 JWT, AuthGuard + RolesGuard/@Roles, middleware; @nest-native/lockout login lockout (lockout.setup.ts)
  cache/                   @nest-native/cache read caching — tag invalidation through @stalefree/core (cache.setup.ts)
  context/                 request-scoped CURRENT_USER / CURRENT_ORGANIZATION
  modules/
    organizations/ users/ projects/    repos + services + tRPC routers (tenant-scoped)
    tasks/                             the work-item domain — CRUD + lifecycle events
    activity/                          the event-fed activity feed read-model + router
    onboarding/                        OrganizationOnboardingService — the @Transactional invite flow
    outbox/                            SqliteOutboxStore (the official outbox's store on SQLite), the wire contract, the Kafka transport, the in-process handlers
    inbox/                             the Kafka consumers and their inbox engine, the read-side effects every profile shares
    rabbitmq/                          the RabbitMQ profile — connection, topology, RabbitOutboxTransport, the RabbitInbox engine and its subscribers
    reminders/                         the @nest-native/jobs chapter — the deferred assignment reminder + the scheduled stale-task sweep
    events-catalog/                    @nest-native/asyncapi event declarations
    assistant/                         the streaming project assistant, on the AI SDK directly until @nestjs/ai
    audit-log/ memberships/            supporting services
  trpc/                    TrpcModule.forRoot + routers + generated AppRouter
test/integration/          real-DB tests (node:test) — task workflow, the outbox store's contract suites, dedup, reminder job, asyncapi, AI stream
client-smoke/              typed tRPC client over the generated AppRouter
docs/architecture.md       one-sitting tour
```

## Testing & quality gates

```bash
npm run test          # node --test: integration + e2e (real SQLite, offline)
npm run test:cov      # with c8 coverage
npm run docs:check    # README table/badge, package.json description, docs/ roster vs the real deps
npm run ci            # typecheck, lint, complexity (≤15), docs:check, test:cov, security:audit (scripts/security-audit.mjs), build
```

Coverage here is **pragmatic, not 100%** — the 100% bar belongs to the libraries. The transactional workflow, the outbox relay, the app's SQLite outbox store (the official module's own contract suites, plus a second process holding the write lock), the inbox dedup, the reminder job's exactly-once scheduling and execution, the AsyncAPI catalog, the AI stream, and the login-lockout gate (fail N times → 429, even the right password is refused while locked), and cache coherence (mutations refresh cached reads long before TTL — tag invalidation, not expiry) all have explicit tests, as do the tenancy and role checks (cross-org project/assignee refused like a missing one with nothing committed; viewer/member/admin limits and revocation over real HTTP). CI runs on **Node 22**.

Dedicated `rabbitmq-e2e` and `kafka-e2e` CI jobs run both broker profiles end
to end against real brokers (a RabbitMQ 4 service container, the compose
Redpanda), and each fails if its gated spec skipped — so the broker claims
above are checked on every PR. `kafka-e2e` runs once per Kafka driver
(Confluent's client and `@platformatic/kafka`).

Two **optional, local-only** layers sit on top (forks work without them):

- **Full mode** — `npm run infra:up && npm run test:full` runs the base suite
  plus the gated live-Kafka (on both drivers) and live-RabbitMQ e2e specs against disposable
  brokers (`docker-compose.yml`, compose profiles `kafka` and `rabbitmq`,
  `127.0.0.1:19092` and `127.0.0.1:56721`); `npm run infra:down` cleans up.
- **Mutation testing** — `npm run test:mutation` (incremental Stryker run;
  `test:mutation:full` re-tests everything). Scope with `STRYKER_MUTATE`,
  include the live-Kafka spec with `STRYKER_WITH_INFRA=1`.

Details — including the `KAFKA_BROKERS`/`RABBITMQ_URL`-flip-the-app warning, the pre-PR
ritual, and agent instructions — in
[GUIDELINES_NEST_REFERENCE_APP.md](GUIDELINES_NEST_REFERENCE_APP.md#local-full-mode-verification-optional-infra--mutation-testing).

## Compatibility

One row per library, in chapter order:

| | Supported line |
| --- | --- |
| Node.js | `>=22.12` |
| NestJS | `11.x` |
| `@nest-native/trpc` | `0.7.x` |
| `@nest-native/kafka` | `0.8.x` |
| `@nest-native/jobs` | `0.5.x` |
| `@nest-native/asyncapi` | `0.3.x` |
| `@nest-native/cache` | `0.1.x` (on `@stalefree/core` `0.1.x`) |
| `@nest-native/lockout` | `0.4.x` (on `@authlock/core` `0.4.x`) |
| `@nestjs/drizzle` | `0.0.x` (the official module) |
| `@nestjs/outbox` | `1.0.x` (the official module, on the app's own SQLite store) |
| `drizzle-orm` | `0.45.x` (with `@nestjs-cls/transactional` `^4` and the official Drizzle adapter) |
| `ai` | `7.x` (the AI SDK, which the project assistant calls directly until `@nestjs/ai`) |

Every version in that table is checked against `package.json` by
`npm run docs:check` (also in CI), which fails if a version drifts, if a
library is added without getting a row, or if the badge, the description, or
the docs site still counts the old roster.

The NestJS row is the lockfile's 11.x on purpose. Every library above publishes
`^11 || ^12` and tests both ends of that range in its own CI (an `11 floor`
leg pinned to the oldest installable 11, and a `12` leg); this app is the one
place the six compose, and it tracks the lockfile's 11 until the libraries'
shared flip trigger fires — NestJS 12 above 50% of `@nestjs/core` weekly
downloads, or NestJS 11 no longer receiving patches — at which point the
grouped `@nestjs/*` Dependabot PR is merged here as well. The same change moves
the project assistant to the official `@nestjs/ai`, whose 0.0.2 peers NestJS
`^12` only.

## Philosophy

- **Feel native.** Decorator-first, Nest modules + DI + enhancers, lifecycle hooks. No functional wrappers around library decorators.
- **Stay honest.** Drizzle stays SQL-first; tRPC stays tRPC; the outbox is a real table, not magic.
- **Every event has a home.** Emitted in-transaction (the official outbox), delivered over the backbone (kafka), documented (asyncapi), and consumed — including by the AI (the AI SDK).
- **Library fixes ship upstream.** Find a rough edge in a nest-native library while building here? Open the fix as a separate PR to that library, get it merged, then resume.

See [`docs/architecture.md`](docs/architecture.md) for the full tour and [CONTRIBUTING.md](CONTRIBUTING.md) for the design rules.
