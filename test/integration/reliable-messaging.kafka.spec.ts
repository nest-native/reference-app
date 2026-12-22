import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { type INestApplicationContext, ServiceUnavailableException } from '@nestjs/common';
// Static, unlike the env-reading imports in before(): under tsx an import() of
// an ESM-only @nestjs/* package loads a second copy — of @nestjs/outbox, an
// OutboxRelay that is not the class src/ registered; of @nestjs/core (ESM-only
// since NestJS 12), a NestFactory whose HttpAdapterHost nestjs-cls cannot see.
import { ContextIdFactory, NestFactory } from '@nestjs/core';
import { getDrizzleToken } from '@nestjs/drizzle';
import { OutboxRelay } from '@nestjs/outbox';

// GATED end-to-end against a LIVE broker. Skipped unless KAFKA_BROKERS is set,
// so it never runs in plain CI. To run it locally:
//
//   npm run infra:up                   # compose `redpanda` service (profile `kafka`)
//   npm run test:kafka                 # this file on Confluent's client
//   npm run test:kafka:platformatic    # this file on @platformatic/kafka
//   npm run infra:down                 # removes the broker and its volume
//
// (`npm run test:full` chains the base suite and this file on both drivers.)
//
// KAFKA_DRIVER picks the client under @nest-native/kafka, and nothing else in
// the app changes with it, so the same file proves both: the outbox relay
// publishing through the library's transport, the inbox consumers' exactly-once
// projections and dead letters, request-reply, the health check, and recovery
// from a broker that stops answering. The last one pauses the broker container
// named by KAFKA_PAUSE_CONTAINER, so pointing KAFKA_BROKERS at a shared cluster
// never touches it; the npm scripts and CI name the compose container.
const LIVE = Boolean(process.env.KAFKA_BROKERS);
const DRIVER = process.env.KAFKA_DRIVER?.trim() || 'confluent';
const PAUSE_CONTAINER = process.env.KAFKA_PAUSE_CONTAINER;

const dbPath = join(
  tmpdir(),
  `nest-native-reference-app-reliable-e2e-${process.pid}-${Date.now()}.db`,
);

type ProbeConsumer = import('@confluentinc/kafka-javascript').KafkaJS.Consumer;
type TaskSummaryAnswer = import('../../src/modules/task-summary/task-summary.contract').TaskSummaryAnswer;

let app: INestApplicationContext;
let onboarding: import('../../src/modules/onboarding/organization-onboarding.service').OrganizationOnboardingService;
let tasksService: import('../../src/modules/tasks/tasks.service').TasksService;
let summaries: import('../../src/modules/task-summary/task-summary.client').TaskSummaryClient;
let requests: import('@nest-native/kafka').KafkaRequestReplyService;
let health: import('../../src/health/health.controller').HealthController;
let relay: OutboxRelay;
let producer: import('@nest-native/kafka').KafkaProducerService;
let inspect: import('../../src/database/database').AppDatabase;
let schema: typeof import('../../src/database/schema');
let drizzleOps: typeof import('drizzle-orm');
let deadLetterProbe: ProbeConsumer | undefined;
let seededOrgId: number;
let seededAdminId: number;
let seededProjectId: number;

const TOPIC_PREFIX = process.env.KAFKA_TOPIC_PREFIX ?? '';
const prefixed = (topic: string) => `${TOPIC_PREFIX}${topic}`;
const TOPIC = prefixed('user.invited');
// The topics the inbox consumers read. Each has a `.DLQ` twin that poison is
// republished to.
const INBOX_TOPICS = ['user.invited', 'task.created', 'task.assigned', 'task.completed'].map(
  prefixed,
);
// The task topics get several partitions, so TaskActivityConsumer's
// `concurrency` has partitions to run side by side.
const TASK_TOPICS = INBOX_TOPICS.slice(1);
const TASK_TOPIC_PARTITIONS = 3;

/** A record the dead-letter probe read, decoded. */
interface DeadLetter {
  topic: string;
  key: string | undefined;
  value: string | undefined;
  error: string | undefined;
}
const deadLetters: DeadLetter[] = [];

function brokers(): string[] {
  return (process.env.KAFKA_BROKERS ?? '')
    .split(',')
    .map((broker) => broker.trim())
    .filter((broker) => broker.length > 0);
}

/**
 * Creates every topic the Kafka profile reads or writes, before the app boots.
 *
 * A consumer that subscribes to a topic that does not exist yet logs "Unknown
 * topic or partition" and learns about the topic only on a later metadata
 * refresh — so on a fresh broker, where the relay's first produce is what
 * creates `user.invited`, the consumer could miss it for minutes. In a
 * deployment, topics are provisioned before the services that use them; the
 * spec does the same. `createTopics` resolves for a topic that already exists,
 * so a rerun against a long-lived broker is fine, and so is retrying it.
 *
 * The spec's own admin and probe run on Confluent's client whatever
 * KAFKA_DRIVER says: they are test fixtures, not the code under test.
 *
 * It is retried only for ERR__DESTROY_BROKER ("Broker handle destroyed without
 * termination"). Once librdkafka learns the broker list from the cluster it
 * retires the connection it bootstrapped through, and a request still queued
 * on that connection fails with this error. librdkafka retries its own
 * metadata requests on it but not admin requests, so a CreateTopics sent right
 * after connect can lose the race: it failed main's live-broker job once.
 */
async function createTopics(): Promise<void> {
  const { KafkaJS } = await import('@confluentinc/kafka-javascript');
  const summary = await import('../../src/modules/task-summary/task-summary.contract');
  const topics = [
    ...INBOX_TOPICS,
    ...INBOX_TOPICS.map((topic) => `${topic}.DLQ`),
    prefixed(summary.TASK_SUMMARY_TOPIC),
    prefixed(summary.TASK_SUMMARY_REPLY_TOPIC),
  ];
  const admin = new KafkaJS.Kafka({ kafkaJS: { brokers: brokers() } }).admin();
  await admin.connect();
  try {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await admin.createTopics({
          topics: topics.map((topic) => ({
            topic,
            numPartitions: TASK_TOPICS.includes(topic) ? TASK_TOPIC_PARTITIONS : 1,
          })),
        });
        return;
      } catch (error) {
        const retired = KafkaJS.ErrorCodes.ERR__DESTROY_BROKER;
        if (attempt >= CREATE_TOPICS_ATTEMPTS || !everyErrorHasCode(error, retired)) {
          throw error;
        }
        await delay(250 * attempt);
      }
    }
  } finally {
    await admin.disconnect();
  }
}

const CREATE_TOPICS_ATTEMPTS = 5;

/** True when `error` aggregates per-topic errors that all carry `code`. */
function everyErrorHasCode(error: unknown, code: number): boolean {
  const errors = (error as { errors?: unknown } | null)?.errors;
  return (
    Array.isArray(errors) &&
    errors.length > 0 &&
    errors.every((item) => (item as { code?: unknown } | null)?.code === code)
  );
}

/**
 * Reads every dead-letter topic from the beginning, in a group of its own, into
 * `deadLetters`. Started before the app, so nothing the app dead-letters can
 * land before it is listening.
 */
async function startDeadLetterProbe(): Promise<ProbeConsumer> {
  const { KafkaJS } = await import('@confluentinc/kafka-javascript');
  const consumer = new KafkaJS.Kafka({ kafkaJS: { brokers: brokers() } }).consumer({
    kafkaJS: { groupId: `dlq-probe-${randomUUID()}`, fromBeginning: true },
  });
  await consumer.connect();
  await consumer.subscribe({ topics: INBOX_TOPICS.map((topic) => `${topic}.DLQ`) });
  await consumer.run({
    eachMessage: async ({ topic, message }) => {
      deadLetters.push({
        topic,
        key: message.key?.toString(),
        value: message.value?.toString(),
        error: message.headers?.['x-error']?.toString(),
      });
    },
  });
  return consumer;
}

/** Polls `check` until it holds, failing with `what` after `timeoutMs`. */
async function eventually(
  what: string,
  check: () => boolean,
  timeoutMs = 30_000,
  onEachMiss?: () => Promise<unknown>,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await onEachMiss?.();
    await delay(250);
  }
}

/** A record no projection accepts: its consumer dead-letters it under `key`. */
const sendPoison = (topic: string, key: string) =>
  producer.send({
    topic,
    messages: [{ key, value: JSON.stringify({ poison: true }), headers: { 'x-event-id': key } }],
  });

/**
 * Waits until every inbox consumer is reading its topic. A fresh consumer group
 * starts at the latest offset once it is assigned, and joining takes a few
 * seconds on a fresh broker, so a record published before that is never seen
 * by the group. Each topic gets a poison record, resent every second, until its
 * dead-letter copy shows the consumer handled it.
 */
async function waitForInboxConsumers(): Promise<void> {
  await Promise.all(
    INBOX_TOPICS.map(async (topic) => {
      const key = `warm-up-${randomUUID()}`;
      let lastSent = 0;
      await eventually(
        `the ${topic} consumer to dead-letter its warm-up record`,
        () => deadLetters.some((letter) => letter.key === key),
        60_000,
        async () => {
          if (Date.now() - lastSent < 1_000) return;
          lastSent = Date.now();
          await sendPoison(topic, key);
        },
      );
    }),
  );
}

/** Runs the relay until the outbox is empty; returns how many it published. */
async function drainOutbox(): Promise<number> {
  let published = 0;
  for (;;) {
    const report = await relay.runOnce();
    published += report.published;
    if (report.claimed === 0) return published;
  }
}

before(async () => {
  if (!LIVE) return;
  process.env.DATABASE_URL = dbPath;
  process.env.AUTH_SECRET = 'reliable-e2e-test-secret-min-32-characters-x';
  await createTopics();
  deadLetterProbe = await startDeadLetterProbe();

  const { seedDatabase } = await import('../../scripts/seed');
  const seeded = seedDatabase(dbPath);
  seededOrgId = seeded.org.id;
  seededAdminId = seeded.admin.id;
  seededProjectId = seeded.project.id;

  schema = await import('../../src/database/schema');
  drizzleOps = await import('drizzle-orm');
  const { KafkaProducerService, KafkaRequestReplyService } = await import('@nest-native/kafka');
  const { OrganizationOnboardingService } = await import(
    '../../src/modules/onboarding/organization-onboarding.service'
  );
  const { TasksService } = await import('../../src/modules/tasks/tasks.service');
  const { TaskSummaryClient } = await import('../../src/modules/task-summary/task-summary.client');
  const { HealthController } = await import('../../src/health/health.controller');
  const { AppModule } = await import('../../src/app.module');

  app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
    // Without this, Nest\'s ExceptionsZone calls process.exit(1) on a boot
    // failure and { logger: false } swallows the reason — the spec then
    // reports a bare "test failed" with no output. Rethrowing instead lets
    // the before() hook reject with the real error.
    abortOnError: false,
  });
  await app.init();
  onboarding = app.get(OrganizationOnboardingService);
  relay = app.get(OutboxRelay);
  producer = app.get(KafkaProducerService);
  requests = app.get(KafkaRequestReplyService);
  summaries = app.get(TaskSummaryClient);
  health = app.get(HealthController);
  inspect = app.get(getDrizzleToken());

  const contextId = ContextIdFactory.create();
  app.registerRequestByContextId(
    {
      authContext: {
        user: { id: seededAdminId },
        organization: { id: seededOrgId },
      },
    },
    contextId,
  );
  tasksService = await app.resolve(TasksService, contextId);

  await waitForInboxConsumers();
});

after(async () => {
  if (!LIVE) return;
  // Never leave the broker paused for whatever runs next, even when the pause
  // test failed half-way.
  if (PAUSE_CONTAINER) unpause(PAUSE_CONTAINER);
  await app?.close();
  await deadLetterProbe?.disconnect();
});

const deliveredAuditCount = (subjectId: string) =>
  inspect
    .select()
    .from(schema.auditEvents)
    .where(
      drizzleOps.and(
        drizzleOps.eq(schema.auditEvents.action, 'user.invited.delivered'),
        drizzleOps.eq(schema.auditEvents.subjectId, subjectId),
      ),
    )
    .all().length;

const inboxCount = (key: string) =>
  inspect
    .select()
    .from(schema.outboxInbox)
    .where(drizzleOps.eq(schema.outboxInbox.messageId, key))
    .all().length;

const feedFor = (projectId: number) =>
  inspect
    .select()
    .from(schema.activityEvents)
    .where(drizzleOps.eq(schema.activityEvents.projectId, projectId))
    .all();

const remindersFor = (taskIds: Set<number>) =>
  inspect
    .select()
    .from(schema.jobs)
    .where(drizzleOps.eq(schema.jobs.name, 'task.assignment-reminder'))
    .all()
    .filter((job) => taskIds.has((job.payload as { taskId?: number }).taskId ?? -1));

/** Invites a user through the outbox; returns what the consumer will key on. */
async function invite(email: string) {
  const invited = await onboarding.inviteUser({
    orgId: seededOrgId,
    invitedByUserId: seededAdminId,
    email,
    projectName: `Project for ${email}`,
    initialPassword: 'reliable-pass-1234',
  });
  return {
    invited,
    subjectId: String(invited.user.id),
    // The inbox dedups on the wire contract's first hit, `x-event-id` (the
    // outbox message id), so that is the message id it records.
    inboxKey: invited.outboxEventId,
    // The Kafka message key (and `x-idempotency-key` header) is the business
    // idempotency key.
    dedupKey: `user.invited:${seededOrgId}:${invited.user.id}:${invited.project.id}`,
  };
}

/** Creates, assigns and completes a task: three events in the outbox. */
async function runTaskLifecycle(title: string): Promise<number> {
  const created = await tasksService.createTask({ projectId: seededProjectId, title });
  await tasksService.assignTask({ id: created.id, assigneeId: seededAdminId });
  await tasksService.completeTask(created.id);
  return created.id;
}

/**
 * Asks for the seeded org's task summary until it is answered. The summary
 * consumer's group joins on its own schedule, and a request sent before it is
 * assigned is never seen, so one unanswered request proves nothing.
 */
async function askForSummary(): Promise<TaskSummaryAnswer | undefined> {
  const deadline = Date.now() + 60_000;
  let answer: TaskSummaryAnswer | undefined;
  do {
    answer = await requests
      .request<TaskSummaryAnswer>(
        {
          topic: prefixed('task.summary.query'),
          message: { value: JSON.stringify({ orgId: seededOrgId }) },
        },
        { timeoutMs: 3_000 },
      )
      .then((reply) => reply.value)
      .catch(() => undefined);
  } while (answer === undefined && Date.now() < deadline);
  return answer;
}

test(
  `[${DRIVER}] add → relay publishes to Kafka → consumer writes exactly one audit row, redelivery stays at one`,
  { skip: !LIVE },
  async () => {
    const email = 'reliable.e2e@acme.test';
    const { invited, subjectId, inboxKey, dedupKey } = await invite(email);

    // The relay publishes the pending outbox message to Kafka.
    const report = await relay.runOnce();
    assert.equal(report.claimed, 1);
    assert.equal(report.published, 1);

    await eventually('the invite to be delivered', () => deliveredAuditCount(subjectId) >= 1);
    assert.equal(deliveredAuditCount(subjectId), 1, 'consumer delivered once');
    assert.equal(inboxCount(inboxKey), 1, 'one inbox record');

    // Force a redelivery by re-publishing the same wire message the relay
    // published. The inbox must deduplicate it: the audit row count and inbox
    // row count stay 1.
    await producer.send({
      topic: TOPIC,
      messages: [
        {
          key: dedupKey,
          value: JSON.stringify({
            invitedEmail: email,
            invitedUserId: invited.user.id,
            invitedByUserId: seededAdminId,
            orgId: seededOrgId,
            projectId: invited.project.id,
          }),
          headers: { 'x-event-id': invited.outboxEventId, 'x-idempotency-key': dedupKey },
        },
      ],
    });
    // A poison record sent after it on the same partition: once it is
    // dead-lettered, the duplicate before it has been handled too.
    const marker = `after-duplicate-${randomUUID()}`;
    await sendPoison(TOPIC, marker);
    await eventually('the marker behind the duplicate', () =>
      deadLetters.some((letter) => letter.key === marker),
    );

    assert.equal(
      deliveredAuditCount(subjectId),
      1,
      'redelivery did NOT write a second audit row',
    );
    assert.equal(inboxCount(inboxKey), 1, 'still exactly one inbox record');
  },
);

test(
  `[${DRIVER}] the task lifecycle on three topics lands in the feed once, with one reminder`,
  { skip: !LIVE },
  async () => {
    const before = feedFor(seededProjectId).length;
    const taskId = await runTaskLifecycle('Ship the Kafka profile');

    assert.equal(await drainOutbox(), 3, 'created, assigned and completed published');
    await eventually('three feed rows', () => feedFor(seededProjectId).length - before >= 3);
    // Give a stray duplicate the chance to show up before counting.
    await delay(500);

    const feed = feedFor(seededProjectId);
    assert.equal(feed.length - before, 3, 'one feed row per lifecycle event');
    assert.deepEqual(
      feed.slice(-3).map((row) => row.type).sort(),
      ['task.assigned', 'task.completed', 'task.created'],
    );
    // task.assigned's projection also scheduled the reminder, in the same
    // dedup transaction.
    assert.equal(remindersFor(new Set([taskId])).length, 1, 'exactly one reminder job');
  },
);

test(
  `[${DRIVER}] a burst of 150 events across three topics is projected exactly once`,
  { skip: !LIVE },
  async () => {
    const TASKS = 50;
    const before = feedFor(seededProjectId).length;
    const ids = new Set<number>();
    for (let index = 0; index < TASKS; index += 1) {
      ids.add(await runTaskLifecycle(`Burst task ${index}`));
    }

    assert.equal(await drainOutbox(), TASKS * 3, 'every event published');
    await eventually(
      `${TASKS * 3} feed rows`,
      () => feedFor(seededProjectId).length - before >= TASKS * 3,
      60_000,
    );
    await delay(500);

    const added = feedFor(seededProjectId).slice(before);
    assert.equal(added.length, TASKS * 3, 'no event projected twice');
    for (const type of ['task.created', 'task.assigned', 'task.completed']) {
      assert.equal(
        added.filter((row) => row.type === type).length,
        TASKS,
        `${TASKS} ${type} rows`,
      );
    }
    assert.equal(remindersFor(ids).length, TASKS, 'one reminder per assigned task');
  },
);

test(
  `[${DRIVER}] poison is dead-lettered with its key, its value and the reason`,
  { skip: !LIVE },
  async () => {
    for (const topic of INBOX_TOPICS) {
      const key = `poison-${randomUUID()}`;
      await sendPoison(topic, key);
      await eventually(`the dead letter from ${topic}`, () =>
        deadLetters.some((letter) => letter.key === key),
      );
      const letter = deadLetters.find((candidate) => candidate.key === key);
      assert.deepEqual(letter, {
        topic: `${topic}.DLQ`,
        key,
        value: JSON.stringify({ poison: true }),
        error: 'payload failed validation',
      });
    }
  },
);

test(
  `[${DRIVER}] request-reply answers a task summary from the database, and rejects a malformed question at once`,
  { skip: !LIVE },
  async () => {
    const answer = await askForSummary();
    assert.ok(answer, 'the summary consumer answered');

    const counts = (status: string) =>
      inspect
        .select()
        .from(schema.tasks)
        .where(
          drizzleOps.and(
            drizzleOps.eq(schema.tasks.orgId, seededOrgId),
            drizzleOps.eq(schema.tasks.status, status as never),
          ),
        )
        .all().length;
    assert.deepEqual(answer, {
      orgId: seededOrgId,
      open: counts('open'),
      inProgress: counts('in_progress'),
      done: counts('done'),
    });
    assert.ok(answer.done >= 51, 'the lifecycle and burst tasks are counted');

    // The app's own client returns the same answer.
    assert.deepEqual(await summaries.summarize({ orgId: seededOrgId }), answer);

    // A malformed question is answered with an error reply, not left to time
    // out: the handler throws a 4xx, which commits and replies.
    const { KafkaReplyRemoteError } = await import('@nest-native/kafka');
    const started = Date.now();
    await assert.rejects(
      requests.request(
        {
          topic: prefixed('task.summary.query'),
          message: { value: JSON.stringify({ orgId: 'not-a-number' }) },
        },
        { timeoutMs: 10_000 },
      ),
      (error: unknown) => error instanceof KafkaReplyRemoteError,
    );
    assert.ok(Date.now() - started < 5_000, 'the error reply arrived well before the timeout');
  },
);

/**
 * Takes the database's write lock in another process, as the worker does
 * while it writes, and holds it for `holdMs`. Resolves once the lock is held,
 * with a promise that settles when it is released.
 */
async function holdWriteLock(holdMs: number): Promise<{ released: Promise<void> }> {
  const child = spawn(
    process.execPath,
    [
      '-e',
      `const Database = require('better-sqlite3');
       const db = new Database(process.argv[1], { timeout: 5000 });
       db.exec('BEGIN IMMEDIATE');
       process.stdout.write('locked\\n');
       setTimeout(() => { db.exec('ROLLBACK'); db.close(); }, Number(process.argv[2]));`,
      dbPath,
      String(holdMs),
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const released = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`lock holder exited with ${code}`)),
    );
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('locked')) resolve();
    });
    released.catch(reject);
  });
  return { released };
}

test(
  `[${DRIVER}] a delivery that meets a locked database is retried on the library's backoff and lands once`,
  { skip: !LIVE },
  async () => {
    const email = 'locked-database@acme.test';
    const { invited, subjectId, inboxKey, dedupKey } = await invite(email);

    // Longer than the app's 5 s busy timeout: the consumer's first attempt
    // fails with SQLITE_BUSY, a transient error the inbox rethrows. The
    // library maps it to a retry, pauses the partition, and resumes it on its
    // backoff (1 s, doubling); the attempt after the lock is gone succeeds.
    const HOLD_MS = 8_000;
    const lock = await holdWriteLock(HOLD_MS);
    const lockedAt = Date.now();
    await producer.send({
      topic: TOPIC,
      messages: [
        {
          key: dedupKey,
          value: JSON.stringify({
            invitedEmail: email,
            invitedUserId: invited.user.id,
            invitedByUserId: seededAdminId,
            orgId: seededOrgId,
            projectId: invited.project.id,
          }),
          headers: { 'x-event-id': invited.outboxEventId, 'x-idempotency-key': dedupKey },
        },
      ],
    });
    await lock.released;

    await eventually('the retried delivery', () => deliveredAuditCount(subjectId) >= 1);
    assert.equal(deliveredAuditCount(subjectId), 1, 'delivered once');
    assert.equal(inboxCount(inboxKey), 1);
    // Written once the lock was gone. A warm consumer starts its first attempt
    // well within the hold minus the 5 s busy timeout, so that attempt gave up
    // while the lock was held, and this row is a retry's.
    const [row] = inspect
      .select()
      .from(schema.auditEvents)
      .where(drizzleOps.eq(schema.auditEvents.subjectId, subjectId))
      .all()
      .filter((candidate) => candidate.action === 'user.invited.delivered');
    assert.ok(
      Date.parse(row!.createdAt) >= lockedAt + HOLD_MS - 100,
      'the delivery landed after the lock was released',
    );

    // The outbox still holds the invite's own message: the relay publishes it,
    // and the inbox drops it as the duplicate it is.
    assert.equal(await drainOutbox(), 1);
    const marker = `after-relay-${randomUUID()}`;
    await sendPoison(TOPIC, marker);
    await eventually('the marker behind the relayed duplicate', () =>
      deadLetters.some((letter) => letter.key === marker),
    );
    assert.equal(deliveredAuditCount(subjectId), 1, 'the relayed copy was a duplicate');
  },
);

function pause(container: string): void {
  execFileSync('docker', ['pause', container], { stdio: 'ignore' });
}

function unpause(container: string): void {
  try {
    execFileSync('docker', ['unpause', container], { stdio: 'ignore' });
  } catch {
    // Not paused: nothing to undo.
  }
}

test(
  `[${DRIVER}] the broker stops answering: readiness reports it, then the relay and the consumers carry on`,
  { skip: !LIVE || !PAUSE_CONTAINER },
  async () => {
    const container = PAUSE_CONTAINER as string;
    const up = await health.ready();
    assert.equal(up.kafka?.status, 'up');

    pause(container);
    try {
      await assert.rejects(health.ready(), (error: unknown) => {
        assert.ok(error instanceof ServiceUnavailableException);
        const body = error.getResponse() as { kafka?: { status?: string } };
        assert.equal(body.kafka?.status, 'down');
        return true;
      });
      // An invite made while the broker is away waits in the outbox.
      const { subjectId, inboxKey } = await invite('during-outage@acme.test');
      await delay(2_000);
      unpause(container);

      let ready = false;
      await eventually(
        'readiness to recover',
        () => ready,
        60_000,
        async () => {
          ready = await health.ready().then(
            (report) => report.kafka?.status === 'up',
            () => false,
          );
        },
      );

      // The relay publishes it now, and the consumer that sat through the
      // outage delivers it, exactly once. A publish attempt that fails while
      // the producer reconnects is retried by the relay on its backoff, so run
      // it until the message is out.
      let published = 0;
      await eventually(
        'the relay to publish the invite',
        () => published >= 1,
        60_000,
        async () => {
          published += (await relay.runOnce()).published;
          if (published === 0) await delay(1_000);
        },
      );
      await eventually(
        'the consumer to deliver the invite after the outage',
        () => deliveredAuditCount(subjectId) >= 1,
        60_000,
      );
      assert.equal(deliveredAuditCount(subjectId), 1);
      assert.equal(inboxCount(inboxKey), 1);

      // Every other consumer carried on too: the three task topics and the
      // request-reply pair.
      const before = feedFor(seededProjectId).length;
      const taskId = await runTaskLifecycle('After the outage');
      assert.equal(await drainOutbox(), 3);
      await eventually('the lifecycle after the outage', () =>
        feedFor(seededProjectId).length - before >= 3,
      );
      assert.equal(remindersFor(new Set([taskId])).length, 1);
      const answer = await askForSummary();
      assert.ok(answer, 'the summary consumer answered after the outage');
    } finally {
      unpause(container);
    }
  },
);
