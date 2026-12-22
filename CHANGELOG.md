# Changelog

All notable changes to this reference app are documented here. Runtime
`dependencies` additions must be justified inline below or in the PR that
added them.

## [Unreleased]

### Added — the Kafka profile on `@platformatic/kafka`, on `@nest-native/kafka` 0.8.0

- `@nest-native/kafka` moves to `^0.8.0`. `KAFKA_DRIVER=platformatic` passes
  `@nest-native/kafka/platformatic`'s `createPlatformaticDriver` as the
  module's `driverFactory`, so the Kafka profile runs on `@platformatic/kafka`,
  a client with no native addon; unset (or `confluent`) it stays on Confluent's
  client. Nothing else in the app changes with it. Any other value fails
  startup by name.
- Runtime dependency `@platformatic/kafka` `^2.23.0`: the client the new driver
  loads, only when `KAFKA_DRIVER=platformatic`. Pure JavaScript, no install
  scripts, Apache-2.0 and MIT. It needs Node.js `>=22.22`, above the app's
  floor, so the driver is opt-in rather than the default.
- `GET /health/ready`: under the Kafka profile, `KafkaHealthIndicator`'s
  metadata round trip, answered 503 while the cluster is unreachable. `/health`
  stays a liveness check.
- `TaskActivityConsumer` handles up to three partitions at once
  (`concurrency: 3`). Its projections are appends keyed by each event's dedup
  key, so order across partitions does not matter.
- The live-Kafka spec runs on both drivers (`test:kafka`,
  `test:kafka:platformatic`, and a `kafka-e2e` CI matrix) and grows from one
  case to seven: the invite's exactly-once delivery; the task lifecycle on
  three partitioned topics; a burst of 150 events projected once each; poison
  dead-lettered with its key, value and reason; request-reply, including a
  malformed question answered with an error at once; a delivery that meets a
  database locked by another process, retried on the library's backoff and
  landing once; and the broker container paused, with `/health/ready`
  reporting it down, after which the relay and every consumer carry on.

### Changed — `@nestjs/outbox` 1.0.0, on `@nest-native/kafka` 0.7.1

- `@nestjs/outbox` moves from 0.1.4 to 1.0.0, still pinned exactly. Its type
  declarations, exports, peer ranges and engines are the same as 0.1.4's. At
  runtime it now awaits a handler before checking for an Observable, refuses
  `@OnOutboxMessage()` on a transient provider at startup (both of the app's
  handlers are singletons), and fixes a MariaDB claim the app does not use. Its
  store contract suite decides the commit-order case before the first
  transaction commits; `SqliteOutboxStore` passes both 1.0.0 contract suites.
- `@nest-native/kafka` moves to `^0.7.1`, the first release whose optional
  `@nestjs/outbox` peer admits 1.x. With 0.7.0 the tree carried a peer conflict.

### Security — the audit gate passes again, with one dated waiver

- `npm audit fix` (lockfile only) moves `cross-spawn` to 7.1.2 (a critical
  Windows command-injection advisory) and `qs` to 6.17.1, inside the existing
  ranges.
- `tar` stays on 7.5.24 with a high advisory: every fixed release is 8.x, and
  tar 8 breaks `@mapbox/node-pre-gyp` 2.0.x (which requires `^7`), so the
  optional Kafka driver would fail its install and silently go missing. Only
  `node-pre-gyp` and `@confluentinc/kafka-javascript` use it, at install time,
  to unpack the driver's prebuilt binary from Confluent's GitHub release.
- `security:audit` now runs `scripts/security-audit.mjs`: it still fails on
  any high or critical advisory, except a waiver that names the package, says
  why it cannot reach the running app, and expires (tar's on 2027-01-06). An
  expired waiver fails, and so does a waived package that stops being an
  optional dependency or no longer needs the waiver.

### Changed — the Kafka profile relays through `@nest-native/kafka`'s outbox transport

- `@nest-native/kafka` moves to `^0.7.0`, whose new `@nest-native/kafka/outbox`
  entrypoint ships a `KafkaOutboxTransport` for the official `@nestjs/outbox`
  relay. The app's own transport class is gone: `createKafkaOutboxTransport()`
  builds the library's transport with a `toRecord` that writes the same wire as
  before (the topic prefix, the business key as the record key, the
  `x-event-id` and `x-idempotency-key` headers first, the JSON payload as the
  value), so the consumers are unchanged.
- What the library adds: a failure no retry can fix (librdkafka's
  `ERR_MSG_SIZE_TOO_LARGE`, `ERR_TOPIC_EXCEPTION`,
  `ERR_TOPIC_AUTHORIZATION_FAILED` or `ERR_INVALID_RECORD`) is thrown as
  `NonRetryableMessageError`, so the relay dead-letters the message at once
  instead of retrying it until `maxAttempts`.

### Changed — the project assistant streams with the AI SDK directly, and the roster is six libraries

- `@nest-native/ai-sdk` was retired on 2026-11-21 in favour of the official
  `@nestjs/ai`, and the app no longer depends on it. `@nestjs/ai` 0.0.2 peers
  NestJS `^12` only and the app stays on 11 until the shared flip trigger
  fires, so the assistant takes the "NestJS 11 without a library" path of the
  package's migration guide, and moves to `@nestjs/ai` with NestJS 12.
- `ProjectAssistantController` takes the response with `@Res()` in place of
  `@AiStream()`. It reads the project and its feed and picks the model before
  it writes anything, so a 401, 400 or 404 is still a plain HTTP error, then
  pipes `streamText()`'s UI-message stream through the AI SDK's
  `pipeUIMessageStreamToResponse()`. An `AbortController` replaces
  `@AiAbortSignal()`: a client that disconnects before the response finishes
  aborts the model call, also when it left before the handler got to the
  model. The in-stream error frame keeps the AI SDK's default text,
  `An error occurred.`
- `AiModule.forRoot()` is gone, and with it the `x-powered-by: nest-native-ai`
  header it set on the stream.
- `createOfflineModel()` (`src/modules/assistant/offline-model.ts`) replaces
  `createMockLanguageModel()` from `@nest-native/ai-sdk/testing`. It streams
  the digest as word deltas and stops when the call's abort signal fires, as a
  hosted provider does.
- The roster is now six nest-native libraries: the `package.json`
  description, the README's badge, chapter table and Compatibility table
  (which gains an `ai` row), the Pages site, `docs/architecture.md`,
  GUIDELINES, SECURITY.md and the issue and PR templates say so.

### Fixed — the HTTP app passes its Express adapter, so body-parser errors keep their 4xx status on NestJS 12

- `createApp()` and the client smoke pass `new ExpressAdapter()` to
  `NestFactory.create()`. Given no adapter, NestJS 12's `NestFactory` loads
  `@nestjs/platform-express` with `import()`, and under tsx that brings a
  second copy of `@nestjs/common`. NestJS 12's adapter wraps body-parser
  errors in that copy's `HttpException`, which the exception filter does not
  recognise, so they were answered 500: a compressed body got 500 instead of
  415, and invalid JSON 500 instead of 400. That is what kept the NestJS 12
  Dependabot group red once the specs imported NestJS statically. The built
  app under plain `node` loads one copy and was not affected, and nothing
  changes on NestJS 11.
- It is the fourth time this two-copies problem has appeared, so GUIDELINES
  §7 states the rule and `scripts/check-static-imports.mjs`, in
  `npm run lint`, also fails on a `NestFactory.create()` call without an
  adapter, and now scans `client-smoke/` too.

### Fixed — specs import NestJS statically, so NestJS 12 boots one copy of it

- Five integration specs loaded `@nestjs/common`, `@nestjs/core` and
  `@nestjs/drizzle` with `import()` inside `before()`. NestJS 12 ships core
  and common as ESM-only, and under tsx an `import()` of an ESM-only package
  loads a second copy next to the one `src/` requires. The specs' `NestFactory`
  then registered a different `HttpAdapterHost` class from the one
  `nestjs-cls`'s `ClsRootModule` injects, and every non-HTTP boot failed with
  "Nest can't resolve dependencies of the ClsRootModule". That is what kept
  the NestJS 12 Dependabot group red. The imports are static now, which
  changes nothing on NestJS 11.
- It is the third time this two-copies problem has appeared, after
  `nestjs-cls` and `@nestjs/outbox`, so GUIDELINES §7 states the rule and
  `npm run lint` enforces it with `scripts/check-static-imports.mjs`.

### Fixed — the live Kafka e2e retries topic creation on a retired connection

- `createSubscribedTopics()` in `test/integration/reliable-messaging.kafka.spec.ts`
  retries `createTopics` up to five times when every per-topic error is
  librdkafka's `ERR__DESTROY_BROKER` ("Broker handle destroyed without
  termination"). Once librdkafka learns the broker list from the cluster it
  retires the connection it bootstrapped through and fails the requests still
  queued on it. It retries its own metadata requests on that error, but not
  admin requests, so a CreateTopics sent right after connect can lose the
  race: it failed main's live-broker job once on 2026-10-22 and passed on a
  rerun. Creating a topic that already exists succeeds, so the retry is safe.

### Security — the advisories published on 2026-10-25 are cleared

- `npm audit --audit-level=high` failed on five packages published as
  vulnerable that day: body-parser 2.3.0 (denial of service through bytes
  trailing a compressed body), multer 2.4.0 (a pending async `fileFilter`
  after teardown), undici 7.30.0 (three issues), fast-uri 3.1.8 (four URI
  parsing issues, moderate) and zod 4.6.5 (memory exhaustion on oversized
  constrained collections). The lockfile now resolves body-parser 2.4.0,
  undici 7.30.1 and fast-uri 3.1.9 within the existing ranges; the `multer`
  override moves to `^2.5.0`, and the exact `zod` pin to 4.6.7.

### Changed — compressed request bodies are refused, and the image pulls its base

- The HTTP app is created by `src/create-app.ts`, shared by `main.ts`, the
  smoke script and the e2e tests. It registers the JSON and urlencoded body
  parsers with `inflate: false`, so a `Content-Encoding: br`, gzip or deflate
  body is answered 415 and never reaches Node's zlib before a guard has run.
  Node's Brotli decoder carried a remote code execution fix in its
  2026-10-21 security release (CVE-2026-111497, fixed in 22.23.4 / 24.22.1 /
  26.12.1); the image runs whatever Node it was built from, so the rebuild is
  the first defence and this is the second. Nothing sends compressed bodies
  to this API (`test/e2e/compressed-body.spec.ts` pins the 415 and the plain
  control).
- `docker compose build` now pulls `node:22-bookworm-slim` (`pull: true`),
  and the Dockerfile header says `docker build --pull`: the tag floats, and a
  cached base image would keep rebuilding on a Node that missed its security
  releases. SECURITY.md states the floor as `>=22.12`, like `package.json`.

### Changed — reliable messaging moves to the official `@nestjs/outbox`

- NestJS shipped its own transactional outbox, `@nestjs/outbox` (0.0.1 on
  2026-09-25, 0.1.2 on 2026-10-12), and it covers what this app used
  `@nest-native/messaging` for. **Runtime dependency added: `@nestjs/outbox`
  `0.1.2`** — the official transactional outbox, replacing
  `@nest-native/messaging`, which is being retired in its favour. It is pinned
  exactly, like `@nestjs/drizzle`, because its store contract is 0.x; it
  brings `@nestjs/store-kit` (every peer optional), and neither package runs
  an install script from the registry. Like `@nestjs/drizzle` it is ESM-only
  and loads through `require(esm)`. The roster is now seven nest-native
  libraries.
- `OutboxModule.forRoot()` (`forRootAsync()` when a broker transport needs
  its client) replaces `MessagingModule` in all three profiles:
  - Producers pass their transaction to `Outbox.add(tx, …)`; the business key
    rides in the `x-idempotency-key` header, and message ids are UUIDv7. A
    task's messages share an ordering key (`task:<org>:<task>`), so the relay
    publishes them in commit order and holds the later ones back while an
    earlier one is retried; the old claimer gave no order at all.
  - In-process, the handlers are `@OnOutboxMessage()` methods run by the
    module's `local` transport, each behind its own inbox (`invite-email`,
    `activity-feed`), which the old registry handlers did not have. The
    activity handler records its inbox entry in the projection's own
    transaction, through the same `TaskActivityProjections` the broker
    consumers use.
  - Over Kafka and RabbitMQ the wire is unchanged: the same keys, values and
    properties, and the two contract headers in the same order (a header a
    producer adds would follow them). The module ships no
    transport over `@nest-native/kafka` or amqplib, so the app carries what
    messaging provided: the wire contract, `KafkaOutboxTransport`, the
    confirm-channel `RabbitOutboxTransport` (the relay's abort signal
    replaces its confirm timeout), and the `KafkaInbox` and `RabbitInbox`
    engines, which now record deliveries with
    `OutboxInbox.processInTransaction()` under the same consumer names.
- The module stores messages on PostgreSQL and MySQL; for SQLite the app
  implements its public `OutboxStore` and `OutboxInboxStore` contracts in
  `SqliteOutboxStore`, synchronous like better-sqlite3, on tables of its own
  (`outbox_messages`, `outbox_dead_letters`, `outbox_inbox`). It passes the
  module's own contract suites (`@nestjs/outbox/testing`), run under
  node:test on the app's migrations, except the three cases that need a
  second transaction open on one connection. A cross-process spec runs two
  of them against a second process instead (commit order, and two
  deliveries of a message meeting at the inbox key) and shows a claim
  waiting for that process's lock; the third, producers and relays racing,
  rests on the same single writer. A batch or an id list larger than one
  statement can bind (32,766 variables: from 3,641 messages, or from 32,767
  ids for a release, a requeue or a purge) is split across statements in
  one transaction.
- Migrations: 0007 adds the new tables; 0008 carries the unpublished events
  (pending, or claimed by a worker that never finished) over with their ids,
  the events the old worker gave up on as dead letters (`exhausted` when they
  ran out of attempts, `rejected` otherwise, with the time they failed), and
  the consumers' inbox records with their names; 0009 drops `outbox_events`
  and `inbox_events`. drizzle's migrator applies them in one transaction.
  **Upgrading: stop the old worker before migrating**, or a carried-over
  event can be published twice. The Kafka and RabbitMQ consumers
  deduplicate it on their carried-over inboxes. In-process, the old
  handlers kept no inbox, so a carried-over event the old worker had already
  handled is handled again: its invite email is sent again, and its feed row
  written again under the feed's new key.
- Behaviour that changes with the module:
  - A published message is deleted, so the outbox is no longer a delivery
    history.
  - A message that keeps failing moves to a dead-letter table
    (`OutboxDeadLetters` lists, requeues and purges them) instead of staying
    as a `failed` row. A malformed payload is dead-lettered at once
    (`NonRetryableMessageError`); the old handlers threw plain errors and
    spent all ten attempts on it.
  - A topic with no handler is retried, where it used to fail at once.
  - The retry budget stays at 10 attempts, waits doubling from 1 s to at most
    1 min, now module-wide rather than per message. The module's equal jitter
    puts each wait between half and all of that, where the old one added up
    to 1 s: a message is dead-lettered 2 to 4 minutes after its first failure
    instead of about 4.
  - Claims are leases, each with its own fencing token. `OUTBOX_STUCK_TIMEOUT_MS`
    is the lease, and since a publish gets 10 s, a lease of 10 s or less now
    fails startup, with an error that names the variable. `OUTBOX_WORKER_ID`
    only names the jobs runner.
  - Producer-side dedup on `idempotency_key` is gone, and with it the refusal
    of every repeated transition: assigning a task to its assignee again, or
    back to an earlier one, and completing it twice all failed with
    `UNIQUE constraint failed: outbox_events.idempotency_key`, a 500, and
    rolled back. The consumers' inboxes deduplicate on the message id
    (`x-event-id`), which every `add()` makes new, so they drop redeliveries,
    not a second message with the same business key. So a transition that
    changes nothing (assigning a task to the user working on it, completing a
    done task) is now refused with a 409, and every other one is an event of
    its own: the feed keys its row on the business key and the message id,
    and the assignment reminder its `uniqueKey`, so a task assigned back to an
    earlier assignee, or reopened and completed again, gets a feed row each
    time and each assignment a reminder.
  - `tasks.create` refuses a title holding U+0000 or a lone UTF-16 surrogate
    with a 400. The title goes into the `task.created` payload, which
    `Outbox.add()` refuses, so the request ended in a 500 inside the
    transaction; the old outbox stored such a title.
  - The in-process handlers now keep an inbox, and nothing in the module
    prunes one. A nightly jobs schedule (`nightly-outbox-inbox-prune`, 03:30
    UTC) calls `OutboxInbox.prune('30d')` in every profile.
- `scripts/start-worker.ts` starts the official relay next to the jobs loop;
  `AppModule` keeps the relay off in every process, and the tests flush it
  with `relay.runOnce()`. A SIGTERM or SIGINT stops the relay at once, as the
  old worker's single abort signal stopped both loops, while the jobs loop
  finishes the job it is running; closing the app then waits for the relay:
  in-flight publishes settle and the leases on unstarted messages are
  released.
- Node `>=22.12` everywhere it is stated: `.nvmrc` moves from 20 to 22 and
  CONTRIBUTING from `>=20` to `>=22.12`, the floor `package.json` already
  declared. Under Node 20, `require('@nestjs/outbox')` and
  `require('@nestjs/drizzle')` fail with `ERR_REQUIRE_ESM`. `docs:check` now
  holds `.nvmrc`, CONTRIBUTING, the README and the Dockerfile to
  `engines.node`.
- npm dropped two orphaned `@ai-sdk/*` entries and a stray root dependency
  line that an earlier Dependabot update had left in `package-lock.json`.

### Fixed — the API's transactions wait for the worker's write lock

- `createTask`, `assignTask`, `completeTask` and `inviteUser` open with
  `BEGIN IMMEDIATE`, and the invite hashes the password before its
  transaction, so the lock is not held across scrypt. Each reads before its
  first write, and SQLite cannot make a deferred transaction that has read
  wait for the write lock: while the worker held it, the call failed at once
  with `SQLITE_BUSY` (`SQLITE_BUSY_SNAPSHOT` once the worker had committed),
  where the 5 s busy timeout was meant to apply. In a probe of 600
  back-to-back invites against the worker, 7 failed at the default 2 s poll
  and about one in six at 100 ms, on `main` as with the official outbox; none
  fail now. The worker's side already waited: its handlers and inbox engines
  write first, and its claims open with `BEGIN IMMEDIATE` (the messaging
  0.8.3 change below, which the app's SQLite store keeps).

### Changed — persistence moves to the official `@nestjs/drizzle`

- NestJS shipped its own Drizzle module, `@nestjs/drizzle` (0.0.1,
  2026-09-23), and it covers what this app used `@nest-native/drizzle` for.
  The app now runs on it, so the roster is eight nest-native libraries:
  - `DatabaseModule` registers the database with `DrizzleModule.forRoot({ db })`.
    The module closes the better-sqlite3 client on shutdown itself, replacing
    the old `shutdown` callback.
  - `getDrizzleClientToken()` becomes `getDrizzleToken()`. It is the token
    messaging, jobs, lockout and cache are given as `drizzleInstanceToken`, and
    all four run on it unchanged.
  - Repositories lose `@DrizzleRepository()` and are listed in their module's
    `providers`; `DrizzleModule.forFeature([...])` is gone. `@InjectDrizzle()`
    keeps its name. Transactions were already `@nestjs-cls/transactional`'s.
- Node `>=22.12`. `@nestjs/drizzle` is ESM-only, and this CommonJS app loads it
  through `require(esm)`, unflagged from 22.12.0. The Dockerfile's default
  `NODE_VERSION` moves from 20 to 22. It was already wrong: better-sqlite3 13
  requires Node 22.
- The Postgres recipe in `docs/architecture.md` now gives every pool client an
  `error` listener. drizzle-orm's node-postgres `transaction()` checks a client
  out without one, so a connection dropped mid-transaction ends the process
  (drizzle-orm#6437). `@nest-native/drizzle` 0.5.1 added that listener itself;
  the official module does not. The recipe's stale step about a
  `SyncDrizzleTransactionalAdapter` is gone, since that adapter was removed
  long ago.
- `proxy-addr` 2.0.8 (through Express) fixes GHSA-jqcg-44mw-7w3h (critical:
  IP spoofing through an IPv4-mapped IPv6 trusted subnet), published
  2026-10-05.

### Changed — messaging 0.8.3 and jobs 0.5.2: the worker's claims wait for the API

- `@nest-native/messaging` `^0.8.3` and `@nest-native/jobs` `^0.5.2`: the
  SQLite outbox and job claims open with `BEGIN IMMEDIATE`. The API and the
  worker are two processes on one SQLite file. A claim used to read first and
  ask for the write lock at its UPDATE, and when the API held that lock SQLite
  failed the claim at once with "database is locked": the worker logged
  `outbox tick failed` or `jobs tick failed` and picked the rows up on a later
  poll. The claim now waits for the lock like any other writer.
- `createDatabase()` passes better-sqlite3's `timeout` explicitly (5 s, its
  default), since both claims now wait on it.
- In-range updates: `ai` 7.0.127, `@ai-sdk/openai` 4.0.83, `@trpc/server` and
  `@trpc/client` 11.19.0, `drizzle-orm` 0.45.3, `drizzle-kit` 0.31.11 (no
  migration drift: `db:generate` finds nothing, `drizzle-kit check` passes),
  `zod` 4.6.5, `@types/node` 26.6.4 and `@biomejs/biome` 2.5.15 (the three
  Biome configs move to its schema). NestJS 12 and TypeScript 7 stay out, as
  in the libraries.
- `npm run lint:fix` runs `biome lint --write .`; it still called ESLint,
  which the Biome change below removed.

### Changed — Biome replaces ESLint (repo tooling)

- `npm run lint` and the cognitive-complexity gate run on Biome, as the
  libraries' complexity gates now do. ESLint was here for three core rules
  (`no-console` allowing `warn`/`error`, `prefer-const`, `eqeqeq`) plus
  `sonarjs/cognitive-complexity`, with `@typescript-eslint/parser` only to parse
  TypeScript, and that parser refuses TypeScript 7. Biome carries the same
  rules (`noConsole`, `useConst`, `noDoubleEquals` with `ignoreNull: false`, and
  `noExcessiveCognitiveComplexity` at 15 on `src/`), has no TypeScript
  dependency, and drops the ESLint toolchain. Its complexity metric scores
  slightly higher than SonarJS at identical code; `complexity:report` lists
  every function scoring 2 or more.

### Changed — jobs 0.5, drizzle 0.5.1, and the remaining advisories

- `@nest-native/jobs` `^0.5.0`: a job's outcome is recorded only under the
  claim that took it, so a worker whose claim was taken over records
  nothing, and the job counts in the new `TickReport.lost`. The worker's tick
  log now prints `lost` for both loops (messaging 0.8 reports it too), and
  `OUTBOX_WORKER_ID` passes straight through: both libraries treat an unset
  value as "keep the default" now.
- `@nest-native/drizzle` `^0.5.1` guards node-postgres pools against a
  dropped connection inside `@Transactional()`. The app runs on SQLite, so
  that changes nothing here.
- `npm audit` is clean: drizzle-kit 0.31 still loads configs through
  `@esbuild-kit`, which pins esbuild 0.18 (GHSA-67mh-4wv8-2f99, its dev
  server); a scoped override moves it to the esbuild 0.25 drizzle-kit itself
  uses (`db:generate` and `drizzle-kit check` still run). The `multer` and
  `qs` override floors rise to their first fixed releases.

### Changed — messaging 0.8, jobs 0.4 and `@nestjs-cls/transactional` 4

- `@nest-native/messaging` `^0.8.1` and `@nest-native/jobs` `^0.4.0`: outbox
  and job claims are exclusive across workers (`FOR UPDATE SKIP LOCKED`), and a
  dropped Postgres connection no longer crashes a claim. The app's stores are
  SQLite, a single writer, so those fixes change nothing here.
- `nestjs-cls` `^7.0.1`, `@nestjs-cls/transactional` `^4.0.1` and
  `@nestjs-cls/transactional-adapter-drizzle-orm` `^2.0.1`, together:
  transactional 4 needs the other two (supersedes Dependabot's #119, which
  bumped transactional alone). These now ship separate ESM and CommonJS
  builds, so the two in-memory Kafka specs import them statically: a dynamic
  `import()` loaded the ESM copy while `src/` required the CommonJS one, and
  the two copies' injection tokens never matched.
- `npm audit fix` clears three high advisories (`@nestjs/microservices`
  11.2.7, `brace-expansion` 5.0.12, `undici` 7.30.0) that failed
  `security:audit`, all inside the existing ranges.

### Added — the Kafka profile's live e2e runs in CI

- A `kafka-e2e` job starts the compose Redpanda and runs
  `reliable-messaging.kafka.spec.ts` through the new `test:kafka:strict`
  (`scripts/run-gated-strict.mjs`), which fails unless every test in the spec
  ran: it checks a TAP copy of the run, because Node's summary prints
  `skipped 0` for a skipped suite and the spec reporter prints a skip's reason
  in place of SKIP. The spec could not run in CI before: against a fresh
  broker it failed about half its runs (the consumers subscribed before their
  topics existed), which #124 fixed by creating the topics first.

### Added — the RabbitMQ messaging profile

- `RABBITMQ_URL` turns on a third messaging profile, dogfooding
  `@nest-native/messaging/rabbitmq`: the outbox relays through
  `RabbitOutboxTransport` to one topic exchange (`RABBITMQ_EXCHANGE`, default
  `reference-app.events`), where a row counts as sent only once the broker has
  acked it on a confirm channel and not returned it, and `RabbitInboxConsumer`
  subscribers run the same read-sides as the Kafka profile — the invite audit
  and the task activity feed, with the assignment reminder scheduled in the
  same dedup transaction. The app declares its topology at startup (durable
  quorum queues, each with a dead-letter exchange, routing key and queue); the
  task lifecycle's three topics share one queue and the consumer picks the
  projection by routing key. Poison is dead-lettered with its reason. The
  consumers subscribe again whenever their channel closes, so a dropped
  connection, a channel the broker closed or a cancelled consumer does not
  stop them, and the connection carries the name `reference-app` on the
  broker. `KAFKA_BROKERS` and `RABBITMQ_URL` together are refused at startup.
  **Runtime dependency added: `amqplib` `^2.2.0`** — the RabbitMQ client the
  adapter builds on; `@nest-native/messaging` keeps it an optional peer, so
  the app, which runs the profile, depends on it directly.
- The broker profiles' side effects are shared, not copied: `user.invited`'s
  audit row (`userInvitedDelivered`) and the task lifecycle projections
  (`TaskActivityProjections`) are now used by the Kafka consumers and the
  RabbitMQ consumers alike.
- CI gains a `rabbitmq-e2e` job: the gated
  `reliable-messaging.rabbitmq.spec.ts` runs against a RabbitMQ 4 service
  container through `test:rabbitmq:strict` (`scripts/run-gated-strict.mjs`),
  which fails unless every test in it ran; it checks a TAP copy of the run, so
  a skip given a reason fails it too. The spec also has the broker drop the
  app's connection through the management API and proves the profile carries
  on. Locally, `npm run infra:up` now starts RabbitMQ (management API on
  `127.0.0.1:15671`) next to Redpanda and `npm run test:rabbitmq` runs the
  spec.

### Added — local full-mode verification & mutation testing (repo tooling)

- The `redpanda` service in `docker-compose.yml` is now first-class (gated
  behind the `kafka` compose profile, so plain `docker compose up` still
  means SQLite + in-process messaging): `npm run infra:up`/`infra:down`
  start/remove a disposable broker on `127.0.0.1:19092`, `npm run test:kafka`
  runs the gated reliable-messaging e2e against it, and `npm run test:full`
  chains the base suite plus that spec. Stryker mutation testing is available
  via `npm run test:mutation` (incremental) / `test:mutation:full`, with
  `STRYKER_MUTATE` scoping and `STRYKER_WITH_INFRA=1` for broker-inclusive
  runs. All of it is opt-in and local-only — CI is unchanged and Docker-free.
  Details in README "Testing & quality gates".

### Changed — official better-sqlite3 transaction support

- Bumped `@nestjs-cls/transactional-adapter-drizzle-orm` to `^1.3.0` and
  removed the local `SyncDrizzleTransactionalAdapter` workaround. The
  official adapter now supports synchronous Drizzle drivers via its
  `transactionMode` option (defaults to `'auto'`, detects `better-sqlite3`
  and runs in sync mode) — upstreamed in
  [nestjs-cls#572](https://github.com/Papooch/nestjs-cls/pull/572).
  `AppModule` now wires the official `TransactionalAdapterDrizzleOrm`.

### Added — landing page on nest-native.dev/reference-app

- `docs/index.html` and `docs/styles.css` mirror the org landing site's
  visual language (`nest-native.github.io`). Contents: hero + stack
  panel, eight-milestone status grid, link-out section to the GitHub
  repo / architecture doc / releases / library docs.
- `docs/_config.yml` minimal Jekyll config (no theme, `baseurl:
  /reference-app`, excludes top-level project metadata files from being
  published).
- `docs/architecture.md` in-repo links rewritten to absolute
  `https://github.com/nest-native/reference-app/blob/main/…` URLs so the
  page renders correctly from `nest-native.dev/reference-app/architecture.html`
  as well as from the GitHub blob view.
- Removed `nest-trpc-handover.md`. The `nest-trpc-native` bug it
  described was fixed and shipped in `0.4.3`; the file was archival-only.

### Pages enablement (post-merge, one-time)

GitHub Pages is not yet enabled for this repo. After this PR merges,
enable it from `main:/docs` once so the org-domain auto-route picks
the site up:

```
gh api -X POST repos/nest-native/reference-app/pages \
  -f source[branch]=main -f source[path]=/docs
```

After ~1 minute, `https://nest-native.dev/reference-app/` will resolve.

### Added (milestone 8 — polish)

- `client-smoke/`: a typed tRPC client workspace per brief §5. Imports
  `AppRouter` from `src/@generated/server.ts`, boots the app in-process,
  and exercises one query (`ping`), one mutation (`auth.login`), and one
  auth-protected query (`users.me`) against a live local server using
  `@trpc/client`'s `createTRPCClient` + `httpBatchLink`. Own
  `tsconfig.json` (no workspaces). `npm run client-smoke` runs it;
  `npm run client-smoke:typecheck` is now part of `npm run ci`.
- `Dockerfile`: multi-stage production build. Stage 1 installs full deps
  (including a C++ toolchain so `better-sqlite3`'s prebuild fallback
  succeeds in slim images), generates the tRPC schema, runs `tsc`. Stage
  2 ships `dist/` + production deps + migrations + scripts on a slim
  Node base, with a `/data` volume for SQLite persistence. Default
  command runs the API; override `node dist/scripts/start-worker.js`
  to run the outbox worker off the same image.
- `docker-compose.yml`: two-process stack (api + worker) on a shared
  SQLite volume with an HTTP healthcheck and a 15s `stop_grace_period`
  on the worker. A Postgres service section is committed as a recipe
  (commented) for the production swap path described in
  `docs/architecture.md`.
- `docs/architecture.md`: one-sitting tour — module graph, request
  lifecycle (auth middleware + tRPC + request-scoped DI), the central
  `@Transactional` workflow, why the custom `SyncDrizzleTransactionalAdapter`
  exists, outbox flow, worker process, layout map, test map, production
  deployment recipe.
- README finalized to reflect the v0.1 state across all eight
  milestones; status badge bumped from `bootstrap` to `v0.1`.

### Runtime dependency justifications (milestone 8)

- `@trpc/client`: devDep, consumed only by `client-smoke/`. Not pulled
  into the app's runtime bundle. Required to demonstrate that the
  generated `AppRouter` is consumable by a typed client.

### Added (milestone 7 — outbox worker process)

- `scripts/start-worker.ts`: long-running worker process. Boots a Nest
  application context (no HTTP), resolves `OutboxClaimer` from DI, runs
  `tick()` on an interval (default 2s, configurable via `OUTBOX_POLL_MS`),
  and traps `SIGTERM`/`SIGINT` for graceful shutdown — the in-flight tick
  drains, the Nest container closes, then the process exits cleanly.
  Errors from individual ticks are logged and the loop continues; per-event
  retry/backoff/failure is the claimer's responsibility (from milestone 6).
- The loop body is exported as `runWorkerLoop(claimer, { pollIntervalMs,
  claimer, signal })` so tests can drive it with an `AbortController`
  without spawning a child process.
- `src/config/env.ts` exposes a typed `outbox` block with
  `pollIntervalMs`, `batchSize`, `stuckTimeoutMs`, and `workerInstanceId`
  read from `OUTBOX_POLL_MS`, `OUTBOX_BATCH_SIZE`,
  `OUTBOX_STUCK_TIMEOUT_MS`, and `OUTBOX_WORKER_ID`. Defaults match brief
  §8 (poll 2s, stuck timeout 60s, batch 32).
- `npm run start:worker` script entry point.
- Tests in `test/integration/outbox-worker.spec.ts`:
  - **drain**: a freshly-invited user's `user.invited` outbox row flips to
    `completed`, claimed by the configured worker id, and
    `FakeEmailTransport` records exactly one matching email.
  - **prompt abort**: with a 30s poll interval, an `AbortController.abort()`
    mid-wait returns the loop within 5 seconds (asserted), confirming the
    delay is signal-cancellable.
  - **tick failure resilience**: a synthetic throw from the first
    `claimer.tick()` is logged and the loop keeps polling; on the next
    iteration `tick()` runs normally.

### Added (milestone 6 — audit log + outbox + transactional workflow)

- `nestjs-cls`, `@nestjs-cls/transactional`, and
  `@nestjs-cls/transactional-adapter-drizzle-orm` wired in `AppModule` via
  `ClsModule.forRoot({ plugins: [new ClsPluginTransactional(...)] })`.
- `src/database/sync-drizzle-transactional-adapter.ts`: custom CLS
  transactional adapter that keeps the inner Drizzle callback synchronous.
  Required because the official `@nestjs-cls/transactional-adapter-drizzle-orm`
  wraps the callback in `async`, which silently breaks `better-sqlite3`
  (its `client.transaction(fn)` is synchronous and sees the async callback
  return a Promise immediately, committing an empty tx). The custom
  adapter still returns a Promise from `wrapWithTransaction` to satisfy
  the plugin contract.
- `src/modules/memberships/`: `MembershipsRepository` (single-table repo
  used by the onboarding workflow; uses `@InjectTransaction()` so writes
  participate in the active `@Transactional()` scope).
- `src/modules/audit-log/`: `AuditLogService.record()` — inserts an
  `audit_events` row inside the active tx, via `@InjectTransaction()`.
- `src/modules/outbox/`:
  - `OutboxProducer.enqueue()` writes a pending `outbox_events` row inside
    the active tx.
  - `OutboxRegistry` is a per-topic handler registry (`register(topic, fn)`).
  - `FakeEmailTransport` records `send()` calls for assertable tests.
  - `UserInvitedHandler` registers a handler for the `user.invited` topic
    on module init and dispatches to `FakeEmailTransport`.
  - `OutboxClaimer.tick()` atomically claims pending events (or stuck
    `processing` events past a stuck-timeout — `BEGIN IMMEDIATE` shape per
    brief §8), dispatches to the registered handler, marks `completed`
    on success, retries with exponential backoff + jitter on failure, and
    marks `failed` when `attempts >= maxAttempts`.
- `src/modules/onboarding/`: `OrganizationOnboardingService.inviteUser()` —
  the central `@Transactional()` workflow described in brief §7. Inside
  one transaction: upserts a user (with scrypt hash), inserts the
  membership, inserts a starter project, records a `user.invited` audit
  event, and enqueues a `user.invited` outbox event with an idempotency
  key of the form `user.invited:{orgId}:{userId}:{projectId}`.
- `users.invite` tRPC mutation (`@UseGuards(AuthGuard)`) calls the
  onboarding service; reads `currentOrganization` from the auth context.
- **Three §7 mandatory tests in
  `test/integration/invite-user.workflow.spec.ts`** — all pass on local CI:
  - **Happy path**: invite persists 5 rows (`users`, `memberships`,
    `projects`, `audit_events`, `outbox_events`); a subsequent
    `OutboxClaimer.tick()` marks the row `completed` and records exactly
    one email through `FakeEmailTransport`.
  - **Rollback safety**: forces a `throw` from `ProjectsRepository.create`
    between steps 3 and 4; asserts no rows of any kind from this
    transaction persist and no email is recorded.
  - **Worker crash recovery**: inserts an outbox row directly with
    `status='processing'`, stale `claimed_at`, and a dead `claimed_by`;
    asserts the next `tick()` re-claims (under the configurable
    stuck-timeout), processes exactly once, and an immediate follow-up
    tick is a no-op.

### Runtime dependency justifications (milestone 6)

- `nestjs-cls`: ALS-backed request-scoped state used by
  `@nestjs-cls/transactional`'s `TransactionHost`. Brief §4 lists it.
- `@nestjs-cls/transactional`: the `@Transactional()` decorator used by
  the central workflow. Brief §4 lists it.
- `@nestjs-cls/transactional-adapter-drizzle-orm`: kept as a dep because
  brief §4 lists it, even though this app uses a local sync adapter
  for `better-sqlite3` (see above). Future apps that switch to libsql or
  postgres can drop the custom adapter and use the official one.

### Added (milestone 5 — core modules)

- `src/modules/organizations/` (repository, service, router, module):
  `organizations.current` and `organizations.list` queries. List joins
  through `memberships` to return only orgs the current user belongs to;
  current reads from the request-scoped `CURRENT_ORGANIZATION` provider.
- `src/modules/users/` (repository, service, router, module): `users.me`
  query and `users.list` (returns members of the current org with their
  role and join date).
- `src/modules/projects/` (repository, service, router, module):
  `projects.list`, `projects.get`, and `projects.create` — all scoped to
  the current organization; `create` records the current user as
  `created_by`. `get` returns 404 (`NotFoundException`) for ids outside
  the current org (no cross-tenant lookup leak).
- All three feature modules use `DrizzleModule.forFeature([Repo])` per
  the `nest-drizzle-native` primary API, and gate every procedure with
  `@UseGuards(AuthGuard)` at the class level.
- Tests: 10 e2e procedures cover the read paths, the create+list+get
  round-trip, the 404 path, and 401 on unauthenticated calls. The
  request-scoped `CURRENT_USER`/`CURRENT_ORGANIZATION` providers from
  milestone 4 are exercised end-to-end.

### Added (milestone 4 — auth + request context)

- `src/auth/` module: JWT helpers (`signJwt`/`verifyJwt` using `node:crypto`
  HMAC-SHA256, real 3-part JWT format), scrypt password hash/verify
  (`hashPassword`/`verifyPassword`), `AuthService.login()` (verify password +
  mint JWT, picks first membership as active org), `AuthService.resolve()`
  (verify JWT + parse to `AuthContext`).
- `AuthMiddleware` (Express): extracts Bearer token from `Authorization`,
  populates `req.authContext` on success, silently passes on missing/invalid
  token (`AuthGuard` rejects later).
- `AuthGuard` (Nest): works for both HTTP and tRPC procedures
  (`switchToHttp` and `getArgs()[1]` fall-throughs).
- `AuthRouter` tRPC procedures: `auth.login` mutation and `auth.me` query
  (`@UseGuards(AuthGuard)`).
- `RequestContextModule` exposes request-scoped `CURRENT_USER` and
  `CURRENT_ORGANIZATION` providers for any HTTP-path service that needs them
  via DI (milestone 5+).
- HTTP-only `@CurrentUser`/`@CurrentOrganization` param decorators for use
  in REST controllers; tRPC procedures use `@TrpcContext('authContext')`.
- `src/config/env.ts` now reads `AUTH_SECRET` (min 32 chars; required in
  production; deterministic insecure default in dev/test) and
  `AUTH_TTL_SECONDS` (default 3600).
- Seed refactored to import `hashPassword` from `src/auth/password.ts` — no
  duplication of the scrypt format.
- Tests: 6 JWT tests (roundtrip, tamper, expiry, wrong secret, malformed,
  unsupported alg), 5 password tests (positive, negative, malformed, salt
  uniqueness), 5 e2e auth-flow tests (login, wrong password → 401, me
  without token → 401, me with token, me with bad token → 401).

### Added

- All five remaining schema files (`users`, `memberships`, `projects`,
  `audit_events`, `outbox_events`) per brief §5. Foreign keys, the
  `memberships (org_id, user_id)` unique index, the outbox partial unique
  index on `idempotency_key`, and the `(status, available_at)` outbox
  worker-claim index are all expressed in Drizzle and emitted into a new
  drizzle-kit migration `0001_add_core_schema.sql`.
- Seed script populates one org (`acme`), one admin user
  (`admin@acme.test`), the matching admin membership, and one
  `Starter Project`. Idempotent on re-run via SELECT-then-INSERT. Password
  hash uses Node's built-in `scrypt` (no new runtime dep) with format
  `scrypt$<salt-hex>$<hash-hex>` for milestone-4 auth to verify against.
- Integration tests for the five new tables: unique constraints, foreign
  key enforcement, JSON metadata round-trip, outbox partial-unique
  semantics (multiple NULLs allowed, single non-null enforced).
- Seed idempotency test: running seed twice yields stable row IDs.

## [0.0.1-scaffold] - 2026-05-24

Initial bootstrap. Foundation only — no domain modules yet.

### Added

- Repo skeleton: `package.json`, `tsconfig.{base,build,spec}.json`, ESLint
  flat configs (lint + complexity report + complexity gate at 15),
  `drizzle.config.ts`, `.gitignore`, `.nvmrc`.
- Governance files: `LICENSE` (MIT), `README.md`, `CONTRIBUTING.md`,
  `SECURITY.md`.
- `.github/` layout: PR template, bug/feature issue templates, dependabot
  config, CI workflow on Node 20 + 22 running `npm run ci`.
- Nest scaffold: `main.ts`, `AppModule`, `/health` endpoint.
- `nest-drizzle-native` wired with `better-sqlite3` against an ephemeral
  SQLite file. One schema file (`organizations`) and one drizzle-kit
  migration. A smoke integration test asserts the table is queryable.
- `nest-trpc-native` wired with a single root-level `ping` procedure that
  returns `'pong'`. Generated `AppRouter` schema written to
  `src/@generated/server.ts`.

### Runtime dependency justifications

- `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`,
  `reflect-metadata`, `rxjs`: Nest runtime essentials.
- `nest-drizzle-native`, `drizzle-orm`, `better-sqlite3`: the Drizzle layer
  this repo exists to exercise.
- `nest-trpc-native`, `@trpc/server`: the tRPC layer this repo exists to
  exercise.
- `zod`: validation primitive for tRPC procedure schemas; used by the brief
  for the workflow modules in subsequent milestones.
