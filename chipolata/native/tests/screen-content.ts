import activitySearch from "../../../specifications/chipolata/prototypes/activity-search.json" with { type: "json" };
import { exampleMeter } from "./screen-states.ts";

const searchTarget = `${JSON.stringify(activitySearch.query)} in ${activitySearch.path}`;

function message(kind: string, text: string) {
  return { kind, text, file: null };
}

function file(action: string, path: string, tail: string, delta: { added: number; removed: number } | null = null) {
  return { kind: delta ? "Update" : "Tool", text: "", file: { action, path, tail, delta } };
}

export const contentScenes = [
  {
    name: "chipolata-reply",
    config: { access: "Proposals", kitchen: null },
    state: { meter: exampleMeter },
    blocks: [
      message("Prompt", "Where is the refusal guidance?\n"),
      message("Reply", "See notes/handbook.md.\n"),
    ],
    markers: ["Where is the refusal guidance?", "Chipolata", "See notes/handbook.md."],
  },
  {
    name: "activity",
    config: { access: "Scoped", card: "Index the refusal notes", kitchen: null, path: "~/handbook" },
    state: { meter: exampleMeter },
    blocks: [
      file("Loaded", "AGENTS.md", " for this workspace"),
      file("Listed", "notes", ""),
      file("Searched", searchTarget, ""),
      file("Read", "notes/handbook.md", ""),
    ],
    markers: [
      "Index the refusal notes", "Loaded AGENTS.md for this workspace",
      "Listed notes", `Searched ${searchTarget}`, "Read notes/handbook.md",
    ],
  },
  {
    name: "edits",
    config: { access: "Scoped", kitchen: null },
    blocks: [
      // The journal did not retain changed lines or line counts.
      file("Created", "examples/created.txt", "", { added: 1, removed: 0 }),
      message("Diff", "+created line\n"),
      file("Edited", "examples/edited.txt", "", { added: 1, removed: 1 }),
      message("Diff", "-old line\n+edited line\n"),
    ],
    markers: [
      "Created examples/created.txt [+1/−0]", "+created line", "Edited examples/edited.txt [+1/−1]", "-old line", "+edited line",
    ],
  },
  {
    name: "proposals",
    config: { access: "Proposals", kitchen: null },
    blocks: [
      file("Proposed", "examples/proposed.txt", "", { added: 2, removed: 1 }),
      message("Review", " examples/proposed.txt:1\n-original line\n+proposed line\n+second proposed line\nChecks not run\n"),
    ],
    markers: [
      "Proposed examples/proposed.txt [+2/−1]", "examples/proposed.txt:1", "-original line", "+second proposed line", "Checks not run",
    ],
  },
  {
    name: "checks",
    rows: 31,
    config: { access: "Scoped", kitchen: null },
    state: { meter: exampleMeter },
    blocks: [
      message("Grant", "Workspace access · Scoped\nWorkspace · ~/demo\nWrite scope · examples/demo.ts (file)\nAuthorised checks · default\n"),
      message("Rule", "Declare the type of count\n↻ Retrying once\n"),
      message("Lint", "examples/demo.ts:1:14 · syntax\nExpected a type after ':'\n"),
      // Local check specimen: default is the command shown with its output below.
      message("Check", "Default check passed\n"),
      message("Output", "$ grep -Fx 'const count: number = 1' examples/demo.ts\nconst count: number = 1\n\nExit status: 0\n"),
    ],
    markers: [
      "◇ Workspace grant", "Write scope · examples/demo.ts (file)", "Authorised checks · default",
      "◆ Rule guard", "↻ Retrying once", "◆ TypeScript", "examples/demo.ts:1:14 · syntax", "Expected a type after ':'",
      "◆ Verification", "Default check passed", "grep -Fx 'const count: number = 1' examples/demo.ts", "Exit status: 0",
    ],
  },
  {
    name: "questions",
    config: { access: "Executive chef", kitchen: { name: "Demo", switch: "on", working: 0, parked: 0 } },
    state: { activity: "NeedsYou", meter: exampleMeter },
    blocks: [message("Question", "Which guide should I open?\n1. Open the handbook\n2. Use the project README\nReply with a number or your own words.\n")],
    markers: ["◆ Question for you", "Which guide should I open?", "2. Use the project README", "Reply with a number or your own words."],
  },
  {
    name: "chef-tools",
    config: { access: "Executive chef", kitchen: { name: "Demo", switch: "on", working: 0, parked: 0 } },
    state: { meter: exampleMeter },
    blocks: [
      message("Prompt", "Find the refusal guide and log it.\n"),
      file("Loaded", "AGENTS.md", " for this workspace"),
      file("Listed", "notes", ""),
      file("Searched", searchTarget, ""),
      file("Read", "notes/handbook.md", ""),
      file("Ran", "git log -1 notes/handbook.md", " · exit 0"),
      file("Planned", "", "logging the guide so cooks can find it"),
      file("Recorded", "notes/handbook.md", " so cooks can find it"),
    ],
    markers: [
      "Find the refusal guide and log it.", "Read notes/handbook.md", `Searched ${searchTarget}`, "Listed notes",
      "Loaded AGENTS.md for this workspace", "Ran git log -1 notes/handbook.md · exit 0",
      "Planned logging the guide so cooks can find it", "Recorded notes/handbook.md so cooks can find it",
    ],
  },
];
