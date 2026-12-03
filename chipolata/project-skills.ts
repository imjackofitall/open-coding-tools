import type { FileViews } from "./files.ts";
import { Refusal } from "./refusal.ts";

declare const Bun: { YAML: { parse(text: string): unknown } };

const agents = ".agents";
const root = `${agents}/skills`;
const portableName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

type SkillMetadata = { name: string; description: string };
type Skill = SkillMetadata & { text: string; bodyStart: number };

function availableName(name: string) {
  return name !== "ponytail" && name.length <= 64 && portableName.test(name);
}

function entries(files: FileViews, path: string) {
  try {
    return files.list(path).entries;
  } catch (error) {
    if (error instanceof Refusal && error.code === "file-unavailable") return [];
    throw error;
  }
}

function skillDirectories(files: FileViews) {
  if (!entries(files, agents).some(entry => entry.path === root && entry.kind === "directory")) return [];
  return entries(files, root);
}

function readSkill(files: FileViews, directory: string, name: string): Skill | null | undefined {
  const path = `${directory}/SKILL.md`;
  if (!entries(files, directory).some(entry => entry.path === path && entry.kind === "file")) return;
  let text: string;
  try {
    text = files.readText(path);
  } catch (error) {
    if (error instanceof Refusal && error.code === "file-unavailable") return;
    throw error;
  }
  const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(text);
  if (!opening) return null;
  const end = /^---[ \t]*(?:\r?\n|$)/gm;
  end.lastIndex = opening[0].length;
  const closing = end.exec(text);
  if (!closing) return null;
  const bodyStart = end.lastIndex;
  let value: unknown;
  try {
    value = Bun.YAML.parse(text.slice(opening[0].length, closing.index));
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || !("name" in value) || value.name !== name ||
    !("description" in value) || typeof value.description !== "string") return null;
  const description = value.description.trim();
  if (!description || description.length > 1024) return null;
  return { name, description, text, bodyStart };
}

export function listProjectSkills(files: FileViews): SkillMetadata[] {
  const skills: SkillMetadata[] = [];
  // Confined listings supply one canonical entry per path and never follow links.
  for (const entry of skillDirectories(files)) {
    if (entry.kind !== "directory") continue;
    const name = entry.path.slice(root.length + 1);
    if (!availableName(name)) continue;
    const skill = readSkill(files, entry.path, name);
    if (skill) skills.push({ name: skill.name, description: skill.description });
  }
  return skills;
}

export function loadProjectSkill(files: FileViews, name: string): string | undefined {
  if (!availableName(name)) return;
  const directory = `${root}/${name}`;
  if (!skillDirectories(files).some(entry => entry.path === directory && entry.kind === "directory")) return;
  const skill = readSkill(files, directory, name);
  if (skill === null) {
    throw new Refusal("skill-invalid", "SKILL.md has invalid front matter.",
      "Fix the SKILL.md front matter: make name match its directory and provide a non-empty description of at most 1024 characters.");
  }
  return skill?.text.slice(skill.bodyStart);
}
