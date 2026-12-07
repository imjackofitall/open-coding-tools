import { Missing } from "../../core/ui/ui";
import type { FactoryProgressSource } from "./factory-progress";

const states: Record<string, string> = {
  fixture: "Proven in a fixture", verified: "Verified on the installed path", ready: "Ready", running: "In progress",
  waiting: "Waiting", blocked: "Blocked", unknown: "Unknown",
};

export function FactoryProgressPanel({ progress }: { progress?: FactoryProgressSource }) {
  if (!progress) return null;
  if (!progress.ok) return <Missing file={progress.file} why={progress.why} />;
  const { title, owner, items } = progress.value;
  return <section aria-labelledby="board-factory-progress">
    <h3 id="board-factory-progress">{title}</h3>
    <p>{owner}</p>
    <ul>{items.map(item => <li key={item.id}>
      <details>
        <summary>{item.title} · {states[item.state]}</summary>
        {item.reason && <p>{item.reason}</p>}
        {item.evidence && <p>{item.evidence}</p>}
        {item.menus.length > 0 && <p>Menus: {item.menus.map(menu => <a key={menu} href={`#board/${encodeURIComponent(menu)}`}>{menu} </a>)}</p>}
      </details>
    </li>)}</ul>
  </section>;
}
