// Types for the parts of the plugin TypeScript callers use (packages/design/kit).
export function diagram(source: string, caption?: string): string;
export function drawing(source: string, caption?: string, step?: number, file?: string): string;
export function shape(page: string, headingPrefix?: string): string;
export const components: Record<string, (source: string) => string>;
export function extend<M>(md: M): M;
export default function design(config: unknown, options?: Record<string, unknown>): void;
