// What a claim's evidence points at, from its text alone: a web link, a commit, or a file in the repo.
// Pure, so the page and the server agree on it.

export type Evidence =
  | { kind: "url"; href: string; image: boolean }
  | { kind: "commit"; sha: string }
  | { kind: "file"; path: string; image: boolean };

export const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg)$/i;

/** A URL, a commit (7 to 40 hex digits, `commit:` optional), or else a repo-relative file path. */
export function evidenceOf(text: string): Evidence {
  const t = text.trim();
  if (/^https?:\/\//i.test(t)) return { kind: "url", href: t, image: IMAGE.test(new URL(t, "http://x").pathname) };
  const sha = /^(?:commit:)?([0-9a-f]{7,40})$/i.exec(t)?.[1];
  if (sha) return { kind: "commit", sha };
  return { kind: "file", path: t, image: IMAGE.test(t) };
}
