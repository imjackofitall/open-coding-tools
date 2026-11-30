// The charts must never draw or say "NaN", must say "no data yet" when there is nothing, and their
// words for screen readers must carry the same numbers the shapes show.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Bars, Kpi, Sparkline, Split } from "./charts";

const DAY = 86_400_000;
const label = (html: string) => [...html.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]);

describe("charts", () => {
  it("say a quiet 'no data yet' for empty or unusable input, and never NaN", () => {
    const cases = [
      <Sparkline points={[]} label="Deploys" />,
      <Sparkline points={[{ t: 1, v: Number.NaN }, { t: Number.NaN, v: 3 }]} label="Deploys" />,
      <Bars bars={[]} label="Runs" />,
      <Split parts={[]} label="Agents" />,
      <Kpi label="Lead time" value={Number.NaN} trend={[]} />,
    ];
    for (const el of cases) {
      const html = renderToStaticMarkup(el);
      expect(html).toContain("no data yet");
      expect(html).not.toMatch(/NaN|Infinity|<svg/);
    }
    // A flat series, a lone point, points that share one time and an all-zero split still draw finite shapes.
    const odd = renderToStaticMarkup(
      <>
        <Sparkline points={[{ t: 0, v: 5 }, { t: DAY, v: 5 }]} label="a" />
        <Sparkline points={[{ t: 0, v: 5 }]} label="b" />
        <Sparkline points={[{ t: 7, v: 1 }, { t: 7, v: 2 }]} label="c" />
        <Split parts={[{ label: "ok", value: 0, tone: "ok" }]} label="d" />
        <Bars bars={[{ label: "x", value: 0 }, { label: "y", value: Number.NaN }]} label="e" />
      </>,
    );
    expect(odd).not.toMatch(/NaN|Infinity/);
  });

  it("state their numbers in the text equivalent", () => {
    const series = [{ t: 14 * DAY, v: 12 }, { t: 0, v: 8 }, { t: 7 * DAY, v: 5 }];
    expect(label(renderToStaticMarkup(<Sparkline points={series} label="Deploys a week" good="up" />))).toEqual([
      "Deploys a week: 12 now, up 4 from 8 over 14 days; low 5, high 12, 3 readings.",
    ]);
    const kpi = renderToStaticMarkup(<Kpi label="Lead time" value={3.25} unit="h" trend={series} good="down" />);
    expect(label(kpi)).toEqual(["Lead time: 12 h now, up 4 h from 8 h over 14 days; low 5 h, high 12 h, 3 readings."]);
    expect(kpi).toContain('<b class="warn">↑ 4</b>');
    expect(label(renderToStaticMarkup(<Bars bars={[{ label: "build", value: 1240 }, { label: "test", value: 0.5 }]} label="Run time" unit="s" />))).toEqual([
      "Run time: build 1,240 s, test 0.5 s.",
    ]);
    const split = [
      { label: "working", value: 3, tone: "ok" as const },
      { label: "stuck", value: 1, tone: "bad" as const },
      { label: "idle", value: 0, tone: "idle" as const },
    ];
    expect(label(renderToStaticMarkup(<Split parts={split} label="Agents" />))).toEqual(["Agents: 4 in all; working 3 (75%), stuck 1 (25%), idle 0 (0%)."]);
  });
});
