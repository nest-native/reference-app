import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { loadEnv } from '../../src/config/env';

// The env parsers (readPort / readIntFromEnv / readNonNegativeIntFromEnv) are
// the app's config-correctness logic: each has a fallback, a NaN reject, a
// range/sign reject, and a happy path. loadEnv reads process.env, so each case
// sets one variable and restores it afterward. (Scoped, on-demand mutation
// audit territory per the guidelines — these branches are worth pinning; the
// rest of src/ is deliberately pragmatic.)
const KEYS = [
  'OUTBOX_POLL_MS',
  'OUTBOX_STUCK_TIMEOUT_MS',
  'TASK_REMINDER_DELAY_MS',
  'AUTH_TTL_SECONDS',
  'PORT',
  'AUTH_SECRET',
  'NODE_ENV',
  'KAFKA_BROKERS',
  'KAFKA_DRIVER',
  'RABBITMQ_URL',
  'RABBITMQ_EXCHANGE',
];

describe('loadEnv parsing', () => {
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = {};
    for (const key of KEYS) saved[key] = process.env[key];
    process.env.AUTH_SECRET = 'env-spec-secret-at-least-32-characters-xxxx';
    delete process.env.NODE_ENV; // resolves to 'development'
    delete process.env.KAFKA_BROKERS; // stay in-process
    delete process.env.KAFKA_DRIVER;
    delete process.env.RABBITMQ_URL;
    delete process.env.RABBITMQ_EXCHANGE;
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  test('RABBITMQ_URL: absent keeps the app in-process; set turns the RabbitMQ profile on', () => {
    assert.equal(loadEnv().rabbitmq, undefined);

    process.env.RABBITMQ_URL = '  amqp://app:secret@broker:5672/prod  ';
    assert.deepEqual(loadEnv().rabbitmq, {
      enabled: true,
      url: 'amqp://app:secret@broker:5672/prod',
      exchange: 'reference-app.events',
    });

    process.env.RABBITMQ_EXCHANGE = 'acme.events';
    assert.equal(loadEnv().rabbitmq?.exchange, 'acme.events');

    process.env.RABBITMQ_URL = '   ';
    assert.equal(loadEnv().rabbitmq, undefined, 'whitespace is not a URL');
  });

  test('KAFKA_DRIVER: confluent by default, platformatic on request, a typo refused by name', () => {
    process.env.KAFKA_BROKERS = 'localhost:9092';
    assert.equal(loadEnv().kafka?.driver, 'confluent');
    process.env.KAFKA_DRIVER = ' platformatic ';
    assert.equal(loadEnv().kafka?.driver, 'platformatic');
    process.env.KAFKA_DRIVER = 'kafkajs';
    assert.throws(
      () => loadEnv(),
      /^Error: KAFKA_DRIVER must be one of confluent, platformatic; got "kafkajs"$/,
    );
  });

  test('KAFKA_BROKERS and RABBITMQ_URL together are refused — one outbox, one transport', () => {
    process.env.KAFKA_BROKERS = 'localhost:9092';
    process.env.RABBITMQ_URL = 'amqp://localhost:5672';
    assert.throws(() => loadEnv(), /both set: choose one messaging profile/);
  });

  test('readIntFromEnv: fallback when unset, parses positive, rejects NaN and non-positive', () => {
    delete process.env.OUTBOX_POLL_MS;
    assert.equal(loadEnv().outbox.pollIntervalMs, 2_000);

    process.env.OUTBOX_POLL_MS = '500';
    assert.equal(loadEnv().outbox.pollIntervalMs, 500);

    process.env.OUTBOX_POLL_MS = 'not-a-number';
    assert.throws(() => loadEnv(), /Invalid OUTBOX_POLL_MS/);

    // Zero and negatives are invalid for a poll interval (readIntFromEnv rejects
    // `<= 0`) — distinct from the reminder delay below, where zero is valid.
    process.env.OUTBOX_POLL_MS = '0';
    assert.throws(() => loadEnv(), /Invalid OUTBOX_POLL_MS/);
    process.env.OUTBOX_POLL_MS = '-5';
    assert.throws(() => loadEnv(), /Invalid OUTBOX_POLL_MS/);
  });

  test("OUTBOX_STUCK_TIMEOUT_MS: the relay's lease must outlast its publish timeout, refused by name", () => {
    delete process.env.OUTBOX_STUCK_TIMEOUT_MS;
    assert.equal(loadEnv().outbox.stuckTimeoutMs, 60_000);

    process.env.OUTBOX_STUCK_TIMEOUT_MS = '10001';
    assert.equal(loadEnv().outbox.stuckTimeoutMs, 10_001);

    // The relay would refuse these at startup, in every process, with an
    // error about relay.lease that never names the variable.
    for (const value of ['10000', '5000']) {
      process.env.OUTBOX_STUCK_TIMEOUT_MS = value;
      assert.throws(
        () => loadEnv(),
        new RegExp(`^Error: Invalid OUTBOX_STUCK_TIMEOUT_MS: ${value} \\(the outbox relay's lease must be longer than its 10000 ms publish timeout\\)$`),
      );
    }
  });

  test('readNonNegativeIntFromEnv: zero is valid (due immediately), negatives and NaN are not', () => {
    delete process.env.TASK_REMINDER_DELAY_MS;
    assert.equal(loadEnv().taskReminderDelayMs, 60_000);

    process.env.TASK_REMINDER_DELAY_MS = '0';
    assert.equal(loadEnv().taskReminderDelayMs, 0);

    process.env.TASK_REMINDER_DELAY_MS = '250';
    assert.equal(loadEnv().taskReminderDelayMs, 250);

    process.env.TASK_REMINDER_DELAY_MS = '-1';
    assert.throws(() => loadEnv(), /Invalid TASK_REMINDER_DELAY_MS/);
    process.env.TASK_REMINDER_DELAY_MS = 'abc';
    assert.throws(() => loadEnv(), /Invalid TASK_REMINDER_DELAY_MS/);
  });

  test('AUTH_TTL_SECONDS: defaults to an hour, parses a valid TTL, rejects NaN, zero and negatives', () => {
    delete process.env.AUTH_TTL_SECONDS;
    assert.equal(loadEnv().authTtlSeconds, 3_600);

    process.env.AUTH_TTL_SECONDS = '900';
    assert.equal(loadEnv().authTtlSeconds, 900);

    // A raw parseInt used to let these through: NaN silently produced tokens
    // with `exp: NaN` (never valid), and 0/negative ones expire on arrival.
    process.env.AUTH_TTL_SECONDS = 'one-hour';
    assert.throws(() => loadEnv(), /Invalid AUTH_TTL_SECONDS/);
    process.env.AUTH_TTL_SECONDS = '0';
    assert.throws(() => loadEnv(), /Invalid AUTH_TTL_SECONDS/);
    process.env.AUTH_TTL_SECONDS = '-60';
    assert.throws(() => loadEnv(), /Invalid AUTH_TTL_SECONDS/);
  });

  test('readPort: defaults to 3000, parses a valid port, rejects NaN and out-of-range', () => {
    delete process.env.PORT;
    assert.equal(loadEnv().port, 3000);

    process.env.PORT = '8080';
    assert.equal(loadEnv().port, 8080);

    process.env.PORT = 'abc';
    assert.throws(() => loadEnv(), /Invalid PORT/);
    process.env.PORT = '70000'; // > 65535
    assert.throws(() => loadEnv(), /Invalid PORT/);
    process.env.PORT = '-1';
    assert.throws(() => loadEnv(), /Invalid PORT/);
  });
});
