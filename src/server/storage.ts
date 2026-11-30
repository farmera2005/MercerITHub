import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { config } from "./config";
import { PayloadTooLargeError } from "./errors";

/**
 * File storage (decision 15): a folder on the encrypted data disk. Callers use this interface
 * only, so an S3 driver can replace it later without changing them.
 */
export interface Storage {
  /** Streams data in; enforces maxBytes; returns size and SHA-256. */
  put(key: string, data: Readable | Buffer, maxBytes: number): Promise<{ size: number; sha256: string }>;
  get(key: string): Readable;
  size(key: string): Promise<number>;
  move(from: string, to: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** A new storage key: <yyyy>/<mm>/<uuid>. */
export function newStorageKey(now = new Date()): string {
  return `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${randomUUID()}`;
}

export class DiskStorage implements Storage {
  private readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }

  private path(key: string): string {
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + sep)) throw new Error("Invalid storage key");
    return p;
  }

  async put(key: string, data: Readable | Buffer, maxBytes: number) {
    const file = this.path(key);
    await mkdir(dirname(file), { recursive: true });
    const hash = createHash("sha256");
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > maxBytes)
          return cb(new PayloadTooLargeError(`Files can be at most ${Math.round(maxBytes / 1024 / 1024)} MB.`));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    const source = Buffer.isBuffer(data) ? Readable.from([data]) : data;
    try {
      await pipeline(source, meter, createWriteStream(file, { flags: "wx", mode: 0o640 }));
    } catch (err) {
      await rm(file, { force: true });
      throw err;
    }
    return { size, sha256: hash.digest("hex") };
  }

  get(key: string): Readable {
    return createReadStream(this.path(key));
  }

  async size(key: string) {
    return (await stat(this.path(key))).size;
  }

  async move(from: string, to: string) {
    const target = this.path(to);
    await mkdir(dirname(target), { recursive: true });
    await rename(this.path(from), target);
  }

  async delete(key: string) {
    await rm(this.path(key), { force: true });
  }
}

let instance: Storage | undefined;
export function storage(): Storage {
  instance ??= new DiskStorage(config().FILES_ROOT);
  return instance;
}
