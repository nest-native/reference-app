# GUIDELINES_NEST_REFERENCE_APP.md

## Core Philosophy - This app SERVES the six nest-native libraries

This is `nest-native/reference-app`: a production-shaped, multi-tenant
work-tracking SaaS whose only job is to put **all six
[nest-native](https://github.com/nest-native) libraries** — `trpc`, `kafka`,
`jobs`, `asyncapi`, `lockout`, and `cache` — under realistic backend pressure,
on the official `@nestjs/drizzle` and `@nestjs/outbox` modules, and show how
they compose. It is **read first and run second**. Every decision
optimizes for a reader who wants to lift a pattern into their own app.

Follow these assumptions in **EVERY** file you generate or modify. This is the
app's constitution.

### 1. What This App Is (and Is Not)

- It **serves the libraries**. Every module exists to exercise one of the six
  under realistic pressure — a typed API, an event backbone, deferred jobs, a
  documented event catalog, brute-force login lockout, and tag-invalidated
  read caching — with reliable domain events on the official outbox
  underneath. The one exception is the streaming AI assistant, which runs on
  the AI SDK alone until it can move to the official `@nestjs/ai` (below).
- It is **not** a product, **not** a starter or scaffold, and **not** a generic
  NestJS boilerplate. There is no CLI, no second frontend, no multi-database
  story, no GraphQL — those are deliberate omissions, not gaps to fill.
- It is optimized for **being read**. A team adopting a library should open the
  relevant chapter, understand the pattern, and copy **the pattern** into their
  own app — not clone this repo. Clarity beats cleverness; an explicit path
  beats a clever helper.
- Stay **honest about each library**. Drizzle stays SQL-first, tRPC stays tRPC,
  the outbox is a real database table. No functional wrappers around library
  decorators, no local shims that hide what a library actually does.
- **Persistence runs on the official `@nestjs/drizzle`.** NestJS shipped its
  own Drizzle module in 2026-09, covering what `@nest-native/drizzle` was used
  for here, so the app moved to it rather than compete with the framework:
  `DrizzleModule.forRoot({ db })`, plain `@Injectable()` repositories, and
  transactions from `@nestjs-cls/transactional`. The nest-native libraries
  take its `getDrizzleToken()` as their `drizzleInstanceToken`.
- **Reliable messaging runs on the official `@nestjs/outbox`.** NestJS shipped
  its own transactional outbox in 2026-09, covering what
  `@nest-native/messaging` was used for here, so the app moved to it the same
  way: `OutboxModule.forRoot()` / `forRootAsync()`, `Outbox.add(tx, …)` inside
  the business transaction, `@OnOutboxMessage()` handlers in-process, and
  `OutboxInbox.processInTransaction()` in the broker consumers. The module
  ships stores for PostgreSQL and MySQL only, so the app keeps its messages in
  its own `SqliteOutboxStore` (see Rule 2).
- **The AI assistant runs on the AI SDK alone until NestJS 12.** NestJS
  shipped its own AI module, `@nestjs/ai`, in 2026-11, covering what
  `@nest-native/ai-sdk` was used for here, and that package was retired in its
  favour. But `@nestjs/ai` 0.0.2 peers NestJS `^12` only, and the app stays on
  11 until the shared flip trigger fires (the README's Compatibility section),
  so in the meantime the assistant calls the AI SDK directly: the controller
  takes the response with `@Res()`, does everything that can throw before it
  writes, and pipes `streamText()` through the SDK's
  `pipeUIMessageStreamToResponse()`, aborting the model call when the client
  goes away. It moves to `@nestjs/ai` in the change that moves the app to
  NestJS 12.
- Use only each library's **primary onboarding API** (`*.forRoot()` /
  `forRootAsync()` / `forFeature()`, the public decorators). Reaching into a
  package's internals is a smell — if you need an internal, the public API has a
  gap (see Rule 2).

### 2. The Feedback Loop (an awkward seam here is a library bug)

- The app is a **feedback instrument** for the libraries. When a pattern feels
  awkward *here*, that friction is signal about a library's public API — not
  something to paper over locally.
- The workflow when a rough edge shows up: **stop**, open the fix as its **own
  separate PR to the relevant library**, get it merged and released, then resume
  here against the improved API. `MessagingModule.forRoot`'s `imports` option
  and `KafkaInboxConsumer`'s `dedupKey` argument, in `@nest-native/messaging`
  (which the app ran on before the official outbox), exist precisely because
  building here made the gap visible.
- Do **not** work around a library limitation with a local shim, a private-API
  reach, or a copy-pasted internal. A workaround hides the exact signal this app
  exists to produce.
- The app's own **`SqliteOutboxStore` is not such a shim.** It implements
  `@nestjs/outbox`'s public storage contracts (`OutboxStore`,
  `OutboxInboxStore`), the extension point the module documents for any other
  database, and upstream declined new store drivers on 2026-10-08 as a better
  fit for a community package. Keep its contract spec green as the proof
  (every `@nestjs/outbox` bump, which is pinned exactly while the contract is
  0.x, needs it plus a read of the interfaces' JSDoc), and do not propose a
  SQLite store upstream without Rodrigo's explicit OK. The same goes for the
  broker transports and inbox engines in `src/modules/outbox`, `inbox` and
  `rabbitmq`, ported from `@nest-native/messaging`: the module's only broker
  transport, `ClientProxyTransport`, would change the wire, so the app keeps
  its own: on Kafka, `@nest-native/kafka/outbox`'s `KafkaOutboxTransport` with
  a `toRecord` that writes the app's wire; on RabbitMQ, a transport written
  against the public `OutboxTransport` class. Both record deliveries with the
  public `OutboxInbox`.

### 3. Pragmatic Coverage (100% and full-src mutation are NON-goals)

- Coverage here is deliberately **pragmatic, not 100%**. The 100%-coverage bar
  belongs to the **libraries**; this app's job is to prove they compose.
  Chasing 100% here would add test noise that teaches nothing about the
  integration.
- What **does** earn explicit tests: the transactional invite/task workflow, the
  outbox relay and the app's outbox store (the official contract suites), inbox
  dedup, the reminder job's exactly-once scheduling and execution, the AsyncAPI
  catalog, and the AI stream — the seams where libraries meet.
- Mutation testing runs **scoped and on-demand**, never across the whole `src/`
  tree by default and never in CI. **Full-source mutation is an explicit
  non-goal**; the useful signal is *which mutants survive* on the files a change
  actually touched. See the local full-mode section below.

### 4. Three Messaging Profiles (KAFKA_BROKERS or RABBITMQ_URL flips the WHOLE app)

- **In-process (default).** The outbox's built-in `local` transport runs the
  app's `@OnOutboxMessage()` handlers, each behind its own inbox, and they build
  the activity feed — SQLite in a file, no broker. This is the profile
  `npm run test` exercises.
- **Kafka.** Setting `KAFKA_BROKERS` makes the *exact same domain code* relay
  through `@nest-native/kafka`'s `KafkaOutboxTransport`, with `@KafkaConsumer`s
  on the other side. Event bodies, dedup keys, and wire headers are identical;
  only the transport swaps. `KAFKA_DRIVER` picks the client under the library:
  `confluent` (the default) or `platformatic` (`@nest-native/kafka/platformatic`,
  no native addon). It is passed as the module's `driverFactory` and nothing
  else changes with it; the live-Kafka spec and CI run on both.
- **RabbitMQ.** Setting `RABBITMQ_URL` does the same over RabbitMQ: the outbox
  relays through the app's `RabbitOutboxTransport` to one topic exchange
  (`RABBITMQ_EXCHANGE`, default `reference-app.events`), and consumers on the
  app's `RabbitInbox` engine run the same read-sides as the Kafka consumers —
  through the shared `userInvitedDelivered` and `TaskActivityProjections`, so
  the profiles cannot drift apart. The app declares its own topology
  at startup (quorum queues, a dead-letter exchange and a dead-letter queue per
  consumed queue); the task lifecycle's three topics share one queue and the
  consumer picks the projection by routing key. The two broker profiles are
  mutually exclusive: `loadEnv()` refuses both variables at once.
- `KAFKA_BROKERS` and `RABBITMQ_URL` are **whole-app switches**, not per-spec
  flags. **Never export either around the base `npm run test`** — each flips
  the entire app into its broker profile and breaks the in-process integration
  specs. The dedicated `test:kafka` / `test:rabbitmq` / `test:full` scripts set
  them for their live-broker spec only and keep the halves isolated for you.

### 5. The Worker Model (one process drains outbox + jobs)

- A **single** background worker process drains **both** the outbox — it
  starts the official relay, which `AppModule` keeps off in every process —
  **and** the jobs queue — `npm run start:worker`. There is intentionally one
  worker, not one process per concern.
- Both queues are **tables in the same database** — no Redis. The
  assignment-reminder job is enqueued in the same transaction as the
  `task.assigned` projection (its `uniqueKey` is the event's dedup key), and the
  worker fires it exactly once when due.
- Keep the drain loop honest: the worker is a plain process reading committed
  rows, not a magic scheduler. It is part of the pattern teams copy, so it stays
  legible.

### 6. The Roster Is a Claim (change it in ONE change)

- "All six libraries" is this app's headline claim, and it is stated in
  **four** places that drift apart silently. When the roster changes — a
  library added, dropped, or renamed — all four move **in the same PR**:
  1. `package.json` `description` — the count word and every
     `@nest-native/*` name.
  2. `README.md` — the badge, the "Six libraries, six chapters" table, and
     the **Compatibility** table (one row per library, versions read off
     `package.json`).
  3. `docs/` — the Pages site: `index.html`'s lede and roster grid, plus
     `architecture.md`'s module graph and its wiring list.
  4. The repo **About** description on GitHub. It is not in the tree, so
     nothing will remind you: set it by hand or via the API.
- Version literals in the README Compatibility table, and the counts in the
  badge and the Status/roster copy, are **CI-blocking, not decoration**.
  `npm run docs:check` (`scripts/check-compat-table.mjs`, in the `npm run ci`
  chain and its own CI step) fails when a table version drifts from the
  declared dependency range, when a library has no row, or when a count or a
  name goes stale in `package.json`, the README, or the Pages site. Bump a
  library, run it. It also holds the Node floor: `.nvmrc`, CONTRIBUTING, the
  README and the Dockerfile's default `NODE_VERSION` have to start from the
  `engines.node` in `package.json`, since a lower Node cannot load the
  ESM-only official modules.
- Prefer **dynamic or roster-free badges** over hardcoded ones. A
  `libraries-6/6` badge is a version literal in disguise; keep it checked (it
  is) or drop it, but never leave it to be updated from memory.
- Any check of this kind **iterates the declared dependencies** — every
  `@nest-native/*` key in `package.json` — instead of hardcoding a list of
  library names. A gate with a hardcoded roster goes stale exactly the way the
  docs it guards do.

### 7. One Copy of Each Framework Package (no `import()` of `@nestjs/*`)

- Specs and scripts import `@nestjs/*`, `@nestjs-cls/*` and `nestjs-cls`
  **statically**. Under `node --import tsx`, an `import()` of an ESM-only
  package (NestJS 12's core and common, `@nestjs/outbox`, `@nestjs/drizzle`)
  or of a package with separate ESM and CommonJS builds (the CLS packages)
  loads a second copy next to the one `src/` requires. Their classes are
  injection tokens, so the second copy fails at boot with "Nest can't
  resolve dependencies of ..." for a provider that is plainly registered.
- `import()` stays for our own modules that read the environment when they
  load, which is why specs import those inside `before()`.
- Every `NestFactory.create()` call passes its HTTP adapter,
  `new ExpressAdapter()` imported statically from `@nestjs/platform-express`.
  Given none, NestJS 12 loads `@nestjs/platform-express` with its own
  `import()`, which under tsx brings a second copy of `@nestjs/common`. The
  adapter then wraps body-parser errors in that copy's `HttpException`, which
  the exception filter does not recognise, so a body-parser 4xx (400, 413,
  415) is answered 500. `NestFactory.create()` also loads
  `@nestjs/microservices` with `import()`; the HTTP app never uses that copy,
  but `app.connectMicroservice()` would.
- `npm run lint` runs `scripts/check-static-imports.mjs`, which fails on any
  `import()` of `@nestjs/*`, `@nestjs-cls/*` or `nestjs-cls`, and on a
  `NestFactory.create()` call without an adapter, in `src/`, `test/`,
  `scripts/` or `client-smoke/`.

### 8. When In Doubt

- Ask: *"Does this make the libraries' integration clearer to a reader, and does
  it keep each library feeling like itself?"* If not, redesign until it does.
- Ask: *"Is this friction a library API gap?"* If yes, it ships upstream as its
  own PR — not as a local workaround here.

For the day-to-day validation gate, see the README's "Testing & quality gates"
section. The optional, local-only verification layers live below.

## Local Full-Mode Verification (optional infra + mutation testing)

Plain `npm test` and the main CI job run without Docker — the live-broker specs
self-skip, and forks work out of the box. CI runs both broker profiles' live
specs in their own jobs — `rabbitmq-e2e` against a RabbitMQ 4 service
container, `kafka-e2e` against the compose Redpanda — through
`test:rabbitmq:strict` and `test:kafka:strict` (`scripts/run-gated-strict.mjs`):
each fails unless every test in its spec ran, because a spec that skips itself
when its broker variable is unset turns a CI wiring mistake into a green run.
Node's summary cannot be the check — it prints `skipped 0` even when a whole
skipped suite did not run — and neither can the spec reporter's text, which
prints a skip's reason in place of the word SKIP; so the runner reads a TAP
copy of the run and fails on any `# SKIP` or `# TODO` directive. The full local
flow (`infra:up` + `test:full`) and mutation testing stay on-demand local
gates, and that is deliberate.

### Gated live-Kafka e2e (real Redpanda broker)

```bash
npm run infra:up      # disposable Redpanda broker on 127.0.0.1:19092 (compose profile `kafka`)
npm run test:full     # base suite (SQLite, in-process messaging) + the live-Kafka spec
npm run test:kafka    # just the live-Kafka spec
npm run test:kafka:platformatic  # the same spec on the @platformatic/kafka driver
npm run infra:down    # removes the broker container and volume
```

- `infra:up` starts only the `redpanda` service from `docker-compose.yml` (its
  `kafka` compose profile) and waits for its healthcheck (a few seconds), so a
  plain `docker compose up` keeps the default SQLite / in-process stack.
- `test:kafka` runs `test/integration/reliable-messaging.kafka.spec.ts` with
  `KAFKA_BROKERS=localhost:19092`, `KAFKA_TOPIC_PREFIX=reliable-e2e.` and
  `KAFKA_PAUSE_CONTAINER=nest-reference-app-redpanda` set for that spec only;
  `test:kafka:platformatic` runs it with `KAFKA_DRIVER=platformatic`. It proves
  the Kafka profile end to end: a transactional add → the outbox relay
  publishes to Kafka → the inbox consumer deduplicates → exactly one audit
  row, even after a forced redelivery; the task lifecycle's three topics, and
  a burst of 150 events, projected once each with one reminder per assignment;
  poison dead-lettered with its key, value and reason; request-reply answering
  from the database and returning a malformed question's error at once; and
  the broker container paused, during which `/health/ready` reports the
  cluster down, after which the relay and the consumers carry on without a
  restart. Before the first test it waits for every inbox consumer to
  dead-letter a warm-up record, since a new group starts at the latest offset.
- CI runs the same file in `kafka-e2e`, once per driver;
  `npm run test:kafka:strict` with `KAFKA_BROKERS`, `KAFKA_TOPIC_PREFIX`,
  `KAFKA_PAUSE_CONTAINER` and `KAFKA_DRIVER` exported is that exact check
  locally.
- **AUTH_SECRET compose interpolation.** `infra:up` / `infra:down` prefix
  `AUTH_SECRET=${AUTH_SECRET:-infra-only-placeholder}` because the app and worker
  services in `docker-compose.yml` interpolate a *required*
  `${AUTH_SECRET:?…}`. Docker Compose evaluates that interpolation while parsing
  the whole file — even though you are only starting the `redpanda` service —
  and aborts if the variable is unset. The placeholder just satisfies that
  parse-time check; it never reaches the broker.
- **Native addons after a Node upgrade.** Both `better-sqlite3` and the Kafka
  driver `@confluentinc/kafka-javascript` ship native binaries, and npm's
  allow-scripts policy leaves them unbuilt on a fresh install. After changing
  Node majors they fail with `ERR_DLOPEN_FAILED`
  (`NODE_MODULE_VERSION <old>` vs `<new>`). Fix:
  `npm rebuild better-sqlite3` and, for the Kafka driver,
  `cd node_modules/@confluentinc/kafka-javascript && npx node-pre-gyp install --update-binary`
  (a plain `npm rebuild` reports success without rebuilding it). Symptom to
  recognise: the base suite fails wholesale, or `test:kafka` fails at boot.
- Do **not** export `KAFKA_BROKERS` globally around the base `npm run test`:
  setting it flips the whole app into the Kafka messaging profile and breaks the
  in-process integration specs. `test:full` keeps the two halves isolated for
  you.

### Gated live-RabbitMQ e2e (real RabbitMQ 4 broker)

```bash
npm run infra:up         # Redpanda + RabbitMQ (compose profiles `kafka`, `rabbitmq`)
npm run test:rabbitmq    # just the live-RabbitMQ spec (RABBITMQ_URL set for it)
npm run infra:down
```

- `test:rabbitmq` runs `test/integration/reliable-messaging.rabbitmq.spec.ts`
  with `RABBITMQ_URL=amqp://app:app@localhost:56721` and
  `RABBITMQ_MANAGEMENT_URL=http://app:app@localhost:15671`. It proves the
  RabbitMQ profile end to end: a confirmed publish → exactly one audit row, and
  a forced redelivery acked as a duplicate; the task lifecycle's three topics
  on one queue projected into the feed once, with the assignment reminder
  scheduled; poison dead-lettered with its reason; a delivery on an unknown
  routing key rejected into the dead-letter exchange; and the broker dropping
  the app's connection (through the management API), after which the
  transport and both consumers carry on without a restart. It waits on the
  consumers' `InboxDeliveries` reports rather than on sleeps.
- The consumers subscribe again whenever their channel closes
  (`rabbit-subscription.ts`), not only on the connection's `connect` event: a
  channel the broker closes on its own, or a cancelled consumer, leaves the
  connection up, and a `connect`-only consumer would stop without a trace.
- CI runs the same file in `rabbitmq-e2e`; `npm run test:rabbitmq:strict` with
  both variables exported is that exact check locally.
- Do **not** export `RABBITMQ_URL` around the base `npm run test`, for the same
  reason as `KAFKA_BROKERS`.

### Mutation testing (Stryker — occasional targeted audit, local only, never in CI)

Run it **deliberately, scoped to a file whose logic you reworked** — not on
every PR (full-source mutation is a non-goal here, per Rule 3). The useful
signal is *which mutants survive* on the file you touched.

```bash
npm run test:mutation        # incremental run (cache: reports/stryker-incremental.json)
npm run test:mutation:full   # every mutant from scratch (--force)
```

- `STRYKER_MUTATE='src/modules/audit-log/**,src/config/env.ts'` —
  comma-separated globs to scope a run to the files a change touched.
- `STRYKER_WITH_INFRA=1` — each mutant also runs the live-Kafka spec (`npm run
  infra:up` first; concurrency is forced to 1 because the spec shares the one
  broker). Slow by design; use it for messaging-adjacent changes.
- Report: `reports/mutation/mutation.html`. Thresholds are advisory
  (`break: null`) — the signal is *which mutants survive*, not the score.
- Per-mutant runs use `test:mutant` / `test:kafka:mutant` (the normal commands
  plus `--test-force-exit`) so a mutant that breaks teardown dies instead of
  hanging into a timeout.

**Verify a kill without re-running Stryker — the fast path.** Hand-apply the
surviving mutation to the source, run the plain suite (or just the one spec),
confirm your new test fails, then `git checkout --` to revert. This decouples
the slow "find survivors" step from a fast "prove the kill" step. If a run times
out, `kill -9` any leftover `stryker` processes before retrying — a killed run
can leave detached test processes that starve the next one.

### AI agents working on this repo

- When Docker is available, run `npm run infra:up && npm run test:full` before
  opening a PR that touches `src/`, and report the result (including the
  live-Kafka spec) in the PR body. When Docker is not available, run `npm test`
  and state that the live-Kafka spec was skipped.
- Mutation testing is an **occasional, targeted audit — not a per-PR gate**.
  When you've reworked a file's logic, scope `STRYKER_MUTATE` to it and verify
  kills by hand-applying the mutation + running the suite; note anything found
  in the PR body. Do not run it routinely.
- Keep mutation testing and the full local flow out of CI. A live-broker spec
  runs in CI only in its own job, against one real broker, through
  `scripts/run-gated-strict.mjs` — the main `ci` job stays fast and
  Docker-free, and forks are unaffected.
