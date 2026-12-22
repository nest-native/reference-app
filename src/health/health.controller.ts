import {
  Controller,
  Get,
  Inject,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { KafkaHealthIndicator } from '@nest-native/kafka';

export interface ReadinessReport {
  status: 'ok';
  /** Present under the Kafka profile only. */
  kafka?: { status: 'up' };
}

@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  // KafkaModule is imported (globally) under the Kafka profile only, so the
  // indicator is absent in the in-process and RabbitMQ profiles.
  constructor(
    @Optional()
    @Inject(KafkaHealthIndicator)
    private readonly kafka?: KafkaHealthIndicator,
  ) {}

  /** Liveness: the process answers. It never looks at a dependency. */
  @Get()
  check(): { status: 'ok'; uptime: number; timestamp: string } {
    return {
      status: 'ok',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Readiness: under the Kafka profile, a metadata round trip to the cluster
   * (never `connect()`, which librdkafka resolves against a stopped broker),
   * answered 503 while the cluster is unreachable. The same check runs on
   * either KAFKA_DRIVER. The client's reason goes to the log, not the response:
   * it names brokers, and the endpoint is unauthenticated.
   */
  @Get('ready')
  async ready(): Promise<ReadinessReport> {
    if (!this.kafka) return { status: 'ok' };
    const { kafka } = await this.kafka.isHealthy('kafka', { timeoutMs: 3_000 });
    if (kafka.status !== 'up') {
      this.logger.warn(`Kafka is unreachable: ${String(kafka.message)}`);
      throw new ServiceUnavailableException({
        status: 'unavailable',
        kafka: { status: 'down' },
      });
    }
    return { status: 'ok', kafka: { status: 'up' } };
  }
}
