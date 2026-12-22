import { Inject, Injectable } from '@nestjs/common';
import {
  KafkaConsumer,
  KafkaContext,
  KafkaCtx,
  KafkaHandler,
  KafkaHeaders,
  KafkaMessage,
} from '@nest-native/kafka';
import { loadEnv } from '../../config/env';
import {
  OUTBOX_TOPIC_TASK_ASSIGNED,
  OUTBOX_TOPIC_TASK_COMPLETED,
  OUTBOX_TOPIC_TASK_CREATED,
} from '../outbox/outbox.constants';
import type { WireHeaderValue } from '../outbox/wire-contract';
import { KafkaInbox } from './kafka-inbox';
import {
  type TaskActivityProjection,
  TaskActivityProjections,
} from './task-activity.projections';

// Topics/group resolved from env at class-definition time (like UserInvitedConsumer):
// the decorators take static strings, and this consumer is only registered under
// the Kafka profile, as a provider of TaskActivityInboxModule.
const kafkaEnv = loadEnv().kafka;
const TOPIC_PREFIX = kafkaEnv?.topicPrefix ?? '';
const GROUP_ID = kafkaEnv?.groupId ?? 'reference-app';

const TASK_CREATED_TOPIC = `${TOPIC_PREFIX}${OUTBOX_TOPIC_TASK_CREATED}`;
const TASK_ASSIGNED_TOPIC = `${TOPIC_PREFIX}${OUTBOX_TOPIC_TASK_ASSIGNED}`;
const TASK_COMPLETED_TOPIC = `${TOPIC_PREFIX}${OUTBOX_TOPIC_TASK_COMPLETED}`;

/**
 * Kafka-profile consumer that projects the task lifecycle topics into the
 * activity feed — the consumer half mirroring {@link UserInvitedConsumer}, but
 * grouping three topics on one class (no class-level topic; each `@KafkaHandler`
 * names its own). Every handler delegates to the app's {@link KafkaInbox}
 * engine, which runs broker work outside the dedup tx and the exactly-once
 * `sideEffect` (synchronous + DB-only) inside it. The side effects are the
 * shared {@link TaskActivityProjections} — the RabbitMQ profile's consumer
 * applies the very same ones. `dlqTopic`/`consumer` are derived per topic
 * exactly as the single-topic consumer derives them.
 */
@Injectable()
// `concurrency: 3` handles up to three partitions of these topics at once;
// records within one partition still run in order, and an offset commits only
// after its handler returns. That is safe here because every projection is an
// append keyed by its event's dedup key, so two events on different partitions
// may land in either order. One partition per topic (the default for a topic
// the producer creates) leaves it at one at a time.
@KafkaConsumer(undefined, { groupId: GROUP_ID, concurrency: 3 })
export class TaskActivityConsumer {
  constructor(
    @Inject(KafkaInbox) private readonly inbox: KafkaInbox,
    @Inject(TaskActivityProjections)
    private readonly projections: TaskActivityProjections,
  ) {}

  @KafkaHandler(TASK_CREATED_TOPIC)
  async onTaskCreated(
    @KafkaMessage() payload: unknown,
    @KafkaHeaders() headers: Record<string, WireHeaderValue>,
    @KafkaCtx() context: KafkaContext,
  ): Promise<void> {
    await this.project(TASK_CREATED_TOPIC, payload, headers, context, this.projections.taskCreated);
  }

  @KafkaHandler(TASK_ASSIGNED_TOPIC)
  async onTaskAssigned(
    @KafkaMessage() payload: unknown,
    @KafkaHeaders() headers: Record<string, WireHeaderValue>,
    @KafkaCtx() context: KafkaContext,
  ): Promise<void> {
    await this.project(TASK_ASSIGNED_TOPIC, payload, headers, context, this.projections.taskAssigned);
  }

  @KafkaHandler(TASK_COMPLETED_TOPIC)
  async onTaskCompleted(
    @KafkaMessage() payload: unknown,
    @KafkaHeaders() headers: Record<string, WireHeaderValue>,
    @KafkaCtx() context: KafkaContext,
  ): Promise<void> {
    await this.project(TASK_COMPLETED_TOPIC, payload, headers, context, this.projections.taskCompleted);
  }

  // Shared engine call: dedup-scope + DLQ derived from the topic, the payload
  // narrowed by `validate` (a failure dead-letters), and `apply` — the topic's
  // synchronous projection write — run exactly once inside the dedup transaction.
  private async project<T>(
    topic: string,
    payload: unknown,
    headers: Record<string, WireHeaderValue>,
    context: KafkaContext,
    projection: TaskActivityProjection<T>,
  ): Promise<void> {
    await this.inbox.consume<T>({
      consumer: `${topic}:${GROUP_ID}`,
      context,
      headers,
      payload,
      validate: (value): value is T => projection.validate(value),
      sideEffect: (value, dedupKey) => projection.apply(value, dedupKey),
      dlqTopic: `${topic}.DLQ`,
    });
  }
}
