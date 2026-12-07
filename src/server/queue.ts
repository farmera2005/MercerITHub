import "server-only";
import { Queue, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import { z } from "zod";
import { config } from "./config";

/**
 * Background job queues (BullMQ on Redis). Each queue has a zod schema for its job data;
 * `enqueue()` validates before adding. Processors live in src/worker/jobs.
 */
export const queues = {
  files: {
    description: "Virus-scan uploaded files",
    jobs: {
      scan: z.object({ attachmentId: z.uuid() }),
      rescanPending: z.object({}).optional(),
    },
  },
  imports: {
    description: "BookStack and NinjaOne imports, and pulling NinjaOne tickets",
    jobs: {
      bookstack: z.object({ importJobId: z.uuid() }),
      ninjaone: z.object({ importJobId: z.uuid() }),
      ninjaonePull: z.object({ force: z.boolean().optional() }).optional(), // force: Admin → NinjaOne's Pull now
    },
  },
  exports: {
    description: "PDF, HTML and Markdown exports",
    jobs: {
      render: z.object({ exportId: z.uuid() }),
    },
  },
  sync: {
    description: "Entra ID user and group sync",
    jobs: {
      entraUsers: z.object({}).optional(),
    },
  },
  tickets: {
    description: "Service desk: SLA warnings and breaches, auto-close, holiday dates",
    jobs: {
      slaSweep: z.object({}).optional(),
      autoClose: z.object({}).optional(),
      refreshHolidays: z.object({}).optional(),
    },
  },
  email: {
    description: "The help desk mailbox: reading new mail, sending",
    jobs: {
      poll: z.object({}).optional(),
      send: z.object({ emailId: z.uuid() }),
    },
  },
  ai: {
    description: "The AI layer: indexing the docs, embeddings",
    jobs: {
      indexPage: z.object({ pageId: z.uuid() }),
      embedPending: z.object({}).optional(),
      reindexAll: z.object({}).optional(),
      ticketCreated: z.object({ ticketId: z.uuid() }),
      ticketResolved: z.object({ ticketId: z.uuid() }),
      ticketSummary: z.object({ ticketId: z.uuid() }),
      evalRun: z.object({ runId: z.uuid() }),
      digest: z.object({}).optional(),
    },
  },
  teams: {
    description: "Microsoft Teams: messages and cards sent by the bot",
    jobs: {
      test: z.object({ userId: z.uuid() }), // Admin → Teams' "Send me a test message"
      ticketCard: z.object({ ticketId: z.uuid() }), // a ticket's cards, updated in place
      ticketReply: z.object({ commentId: z.uuid() }), // IT's public reply, as a message
      // notify()'s Teams channel: a short card in the person's chat
      notify: z.object({
        userId: z.uuid(),
        event: z.string().max(60),
        title: z.string().max(300),
        body: z.string().max(500).optional(),
        link: z.string().max(500).optional(),
        ticketId: z.uuid().optional(),
      }),
      approvalCard: z.object({ approvalId: z.uuid(), userId: z.uuid() }), // an approval, to decide in Teams
    },
  },
  maintenance: {
    description: "Housekeeping: purges, reports, permission checks",
    jobs: {
      purgeRecycleBin: z.object({}).optional(),
      purgeAuditEvents: z.object({}).optional(),
      purgeExpiredExports: z.object({}).optional(),
      purgeDeletedFiles: z.object({}).optional(),
      verifyPermissions: z.object({}).optional(),
      reviewReminders: z.object({}).optional(),
    },
  },
} as const;

export type QueueName = keyof typeof queues;
export type JobName<Q extends QueueName> = keyof (typeof queues)[Q]["jobs"] & string;
export type JobData<Q extends QueueName, J extends JobName<Q>> = z.input<
  (typeof queues)[Q]["jobs"][J] extends z.ZodType ? (typeof queues)[Q]["jobs"][J] : never
>;

/** Redis key the worker refreshes every 15 s; /api/health/deep checks its age. */
export const WORKER_HEARTBEAT_KEY = "ithub:worker:heartbeat";

/** Default retry policy: 5 attempts with exponential backoff; keep failures for inspection. */
export const defaultJobOptions: JobsOptions = {
  attempts: 5,
  backoff: { type: "exponential", delay: 10_000 },
  removeOnComplete: { age: 7 * 24 * 3600, count: 1000 },
  removeOnFail: { age: 30 * 24 * 3600 },
};

let sharedConnection: Redis | undefined;

/** One Redis connection for producers. Workers create their own (blocking commands). */
export function redis(): Redis {
  sharedConnection ??= createRedis();
  return sharedConnection;
}

export function createRedis(opts: { forWorker?: boolean } = {}): Redis {
  return new Redis(config().REDIS_URL, {
    // BullMQ workers require null (retry forever); producers give up after a few tries.
    maxRetriesPerRequest: opts.forWorker ? null : 3,
    connectTimeout: 5_000,
  });
}

const queueCache = new Map<QueueName, Queue>();

export function getQueue(name: QueueName): Queue {
  let q = queueCache.get(name);
  if (!q) {
    q = new Queue(name, { connection: redis(), defaultJobOptions });
    queueCache.set(name, q);
  }
  return q;
}

export async function enqueue<Q extends QueueName, J extends JobName<Q>>(
  queue: Q,
  job: J,
  data: JobData<Q, J>,
  opts?: JobsOptions,
): Promise<string | undefined> {
  const schema = (queues[queue].jobs as Record<string, z.ZodType>)[job];
  if (!schema) throw new Error(`Unknown job ${queue}/${job}`);
  const parsed = schema.parse(data) ?? {};
  const added = await getQueue(queue).add(job, parsed, opts);
  return added.id;
}

export async function closeQueues(): Promise<void> {
  await Promise.all([...queueCache.values()].map((q) => q.close()));
  queueCache.clear();
  if (sharedConnection) {
    await sharedConnection.quit().catch(() => undefined);
    sharedConnection = undefined;
  }
}
