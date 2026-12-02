import fs from "node:fs";
import readline from "node:readline";

const flags = JSON.parse(process.argv[2]);
const plain = new URL("../src/plain.js", import.meta.url);
const show = new URL("../src/show/index.js", import.meta.url);
const { attach } = await import(flags.plain || !fs.existsSync(show) ? plain.href : show.href);
const listeners = new Set();
const face = await attach({ on(fn) { listeners.add(fn); return () => listeners.delete(fn); } }, flags);
const events = readline.createInterface({ input: fs.createReadStream(null, { fd: 3 }) });
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (!face.show?.m.end) process.kill(process.ppid, signal);
  });
}
for await (const line of events) {
  const event = JSON.parse(line);
  if (event.type === "ask") event.reply = value => fs.writeSync(4, JSON.stringify(value) + "\n");
  for (const listener of listeners) listener(event);
}
await face.close();
