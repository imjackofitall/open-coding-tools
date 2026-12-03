/** The data line of a complete first-frame event (not a ping, patch, or truncated reply). */
export function dataOf(text) {
  if (!text.endsWith("\n\n") || text.startsWith(":")) return;
  const lines = text.slice(0, -2).split("\n");
  if (lines.some((line) => line.startsWith("event:") && line !== "event: message")) return;
  return lines.find((line) => line.startsWith("data: "))?.slice(6);
}

/** The retained event text is also the wire input to the offline report. */
export async function* events(url, signal, headers) {
  try {
    const res = await fetch(url, { signal, headers });
    if (!res.ok || !res.body) throw new Error(`${url} answered ${res.status} for its stream`);
    const text = new TextDecoder();
    let buf = "";
    for await (const chunk of res.body) {
      buf += text.decode(chunk, { stream: true });
      for (let end = buf.indexOf("\n\n"); end >= 0; end = buf.indexOf("\n\n")) {
        const event = buf.slice(0, end + 2);
        buf = buf.slice(end + 2);
        yield event;
      }
    }
    if (buf) throw new Error(`${url} ended in a partial stream event`);
  } catch (error) {
    if (!signal.aborted || signal.reason?.name !== "AbortError") throw error;
  }
}
