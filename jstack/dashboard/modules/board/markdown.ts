import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

/** Reads Markdown into its tree as the page renders it, with GitHub's tables and links: menus' documents on the
 *  server, cards' words in the page. */
export const markdown = unified().use(remarkParse).use(remarkGfm);
export type MarkdownNode = {
  type: string; depth?: number; value?: string; alt?: string | null; children?: readonly MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};
export const plain = (node: MarkdownNode): string => node.value ?? node.alt ?? node.children?.map(plain).join("") ?? "";
