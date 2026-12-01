// Marks a module that reads the sample kitchen's made-up files, so no page passes them off as real:
// "(sample)" after its name in the sidebar, heading, Overview tile and CLI, and one line atop its page.
import { lazy } from "react";
import type { ModuleDef, ViewProps } from "../../core/contract";

export function sample<M extends ModuleDef<any, any>>(m: M, note: string): M {
  const Inner = m.View;
  const View = lazy(async () => ({
    default: (props: ViewProps<unknown>) => (
      <>
        <div className="note sk callout" role="note">
          <p>
            <strong>Sample data.</strong> {note} Read it as that kitchen&rsquo;s chef: what it asks of them, it asks of you.
          </p>
        </div>
        <Inner {...props} />
      </>
    ),
  }));
  return { ...m, title: `${m.title} (sample)`, summary: `Sample data. ${m.summary}`, text: (s: unknown) => [["sample", note], ...m.text(s)], View };
}
