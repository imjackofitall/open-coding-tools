// The Overview's page: a calm kitchen shows one quiet line and its tiles, never an alarm or an empty box.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Overview } from "./index";
import OverviewView from "./view";

const write = async () => ({ ok: true }) as never;

describe("overview view", () => {
  it("is calm when nothing needs the chef, and still shows every module", () => {
    const s: Overview = { needs: [], kpis: [], activity: null, agents: null, rest: [{ id: "git", title: "Git", tile: { label: "main", value: "clean", tone: "ok" }, badge: null, rank: 2 }] };
    const html = renderToStaticMarkup(<OverviewView section={s} write={write} />);
    expect(html).toContain("Nothing needs the executive chef.");
    expect(html).not.toMatch(/class="need |class="[^"]*\bbad\b|class="graphs"|class="kpis"/);
    expect(html).toContain('<a href="#git" class="tile ok">');
  });
});
