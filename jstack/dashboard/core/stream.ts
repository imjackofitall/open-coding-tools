// Server-sent events from the sampler (DASH-3). A reader subscribes to the badges plus one module and
// is sent only those. A full frame holds every badge and its module's section; `event: patch` holds
// only the keys that changed; `: ping` means nothing it sees changed. A failed read errors every
// stream, so the page shows Reconnecting and never stale data as live; a reconnect starts fresh.
// Framework free: a Next route is `new Response(stream.open(subscription(req.url), req.signal), { headers })`.
import type { Subscription } from "./contract";
import type { Sampler, Snapshot } from "./sampler";

export const headers = { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" };

/** `?module=<id>&updates=patch`, as the page asks for it. */
export function subscription(url: string): Subscription {
  const query = new URL(url).searchParams;
  return { module: query.get("module") ?? undefined, patches: query.get("updates") === "patch" };
}

const encoder = new TextEncoder();
const ping = encoder.encode(": ping\n\n");

// Values are JSON text already, so a frame is joined, never parsed and serialised again.
const object = (fields: Record<string, string>) =>
  `{${Object.entries(fields).map(([key, value]) => `${JSON.stringify(key)}:${value}`).join(",")}}`;

export function createStream(sampler: Sampler) {
  type Reader = { sub: Subscription; full: boolean; send: (data: Uint8Array) => void; fail: (error: unknown) => void };
  const readers = new Set<Reader>();

  const sectionOf = (reader: Reader, s: Snapshot) => {
    const id = reader.sub.module;
    return id !== undefined && id in s.sections ? { [id]: s.sections[id]! } : {};
  };

  const full = (reader: Reader) => {
    reader.full = true;
    const s = sampler.current();
    return encoder.encode(`data: {"badges":${object(s.badges)},"sections":${object(sectionOf(reader, s))}}\n\n`);
  };

  const listener = {
    change(changes: Snapshot) {
      for (const reader of readers) {
        if (!reader.full) {
          reader.send(full(reader));
          continue;
        }
        const sections = sectionOf(reader, changes);
        const fields: string[] = [];
        if (Object.keys(changes.badges).length) fields.push(`"badges":${object(changes.badges)}`);
        if (Object.keys(sections).length) fields.push(`"sections":${object(sections)}`);
        if (!fields.length) reader.send(ping);
        else if (reader.sub.patches) reader.send(encoder.encode(`event: patch\ndata: {${fields.join(",")}}\n\n`));
        else reader.send(full(reader));
      }
    },
    fail(error: unknown) {
      for (const reader of [...readers]) reader.fail(error);
    },
  };

  /** One reader's stream. It ends when `signal` aborts or the reader cancels; the last one out stops the sampler. */
  function open(sub: Subscription, signal?: AbortSignal): ReadableStream<Uint8Array> {
    let stop = () => {};
    return new ReadableStream<Uint8Array>({
      start(controller) {
        const abort = () => {
          stop();
          controller.close();
        };
        const reader: Reader = {
          sub,
          full: false,
          send: (data) => controller.enqueue(data),
          fail: (error) => {
            stop();
            controller.error(error);
          },
        };
        stop = () => {
          readers.delete(reader);
          signal?.removeEventListener("abort", abort);
          if (!readers.size && sampler.running()) sampler.stop();
        };
        if (signal?.aborted) return abort();
        signal?.addEventListener("abort", abort, { once: true });
        readers.add(reader);
        if (sampler.running()) reader.send(full(reader));
        else sampler.start(listener);
      },
      cancel() {
        stop();
      },
    });
  }

  return { open };
}
