export const REPO: string;
export function tmp(prefix?: string): string;
export function git(cwd: string, ...args: string[]): string;
export function copyFixture(parent: string): string;
export function checkout(parent?: string, opts?: { stub?: string; installed?: boolean; approved?: boolean }): { parent: string; oct: string };
export function kitchen(parent: string, name?: string, opts?: { ignore?: string }): string;
export function gitState(dir: string): string;
