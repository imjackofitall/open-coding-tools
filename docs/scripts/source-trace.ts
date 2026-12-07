import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { frontMatter, SOURCE_TRACE } from "@open-coding-tools/design/kit/header.ts";

export function checkSourceTrace(root: string, page: string): void {
  const trace = frontMatter(readFileSync(page, "utf8")).data[SOURCE_TRACE];
  if (trace === undefined) return;
  if (!Array.isArray(trace) || trace.length === 0) throw new Error(`${page}: sourceTrace must list spec and code references`);

  const file = (ref: unknown): string => {
    if (typeof ref !== "string" || ref.includes("\\") || ref.split("/").some(part => !part || part === "." || part === ".." || part === ".git")) {
      throw new Error(`${page}: invalid repository-relative source reference ${JSON.stringify(ref)}`);
    }
    const target = path.join(root, ref);
    if (!existsSync(target) || !realpathSync(target).startsWith(root + path.sep) || !statSync(target).isFile()) {
      throw new Error(`${page}: source reference is not a file in this repository: ${ref}`);
    }
    return target;
  };

  for (const entry of trace) {
    if (!entry || typeof entry !== "object" || Object.keys(entry).length !== 2 ||
      typeof entry.spec !== "string" || !Array.isArray(entry.files) || entry.files.length === 0) {
      throw new Error(`${page}: each sourceTrace needs a spec requirement and at least one repository file`);
    }
    const anchor = /^(specifications\/[^#]+\.md)#(REQ-[A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(entry.spec);
    if (!anchor || !readFileSync(file(anchor[1]), "utf8").split(/\r?\n/).includes(`Requirement: ${anchor[2]}`)) {
      throw new Error(`${page}: no matching specification requirement: ${entry.spec}`);
    }
    for (const ref of entry.files) file(ref);
  }
}
