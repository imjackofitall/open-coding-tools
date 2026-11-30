// What `yaml` is in the browser build (next.config.ts). Only a module's derive parses YAML, and derive
// runs on the server; the page imports the modules for their names, icons and views. This keeps about
// 30 KB gzip of parser out of the page. If the browser ever calls it, it says so.
export function parse(): never {
  throw new Error("yaml is parsed on the server only: a derive ran in the browser");
}
