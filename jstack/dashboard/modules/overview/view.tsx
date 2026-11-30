"use client";
// One link per module, what needs the chef first. A link opens that module (the shell follows the hash).
import type { ViewProps } from "../../core/contract";
import { Badge, Missing } from "../../core/ui/ui";
import type { Overview } from "./index";
import "./overview.css";

const GROUP = ["Needs you now", "Waiting on you", "Fine"] as const;

export default function OverviewView({ section: s }: ViewProps<Overview>) {
  if (!s.rows.length) return <Missing file="dash.config.ts" why="lists no module besides overview." />;
  return (
    <>
      {([0, 1, 2] as const).map((rank) => {
        const rows = s.rows.filter((r) => r.rank === rank);
        if (!rows.length) return null;
        return (
          <section key={rank} className="overview" aria-labelledby={`overview-${rank}`}>
            <h2 id={`overview-${rank}`}>{GROUP[rank]}</h2>
            <ul>
              {rows.map((r) => (
                <li key={r.id}>
                  <a href={`#${r.id}`} className={`tile ${r.tile?.tone ?? ""}`}>
                    <span className="title">{r.title}</span>
                    {r.tile ? (
                      <span className="value">
                        <small>{r.tile.label}</small> {r.tile.value}
                      </span>
                    ) : (
                      <span className="value none">no tile</span>
                    )}
                    <Badge value={r.badge} label={`${r.title}: ${r.badge}`} />
                  </a>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}
