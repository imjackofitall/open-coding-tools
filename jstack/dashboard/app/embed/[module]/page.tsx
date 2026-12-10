// One module alone, without the display's top bar or sidebar: Play Pen shows the Board at /embed/board. Display
// answers 404 for a module the kitchen does not show; it checks there, in the browser's bundle, because a server page
// that imported the kitchen would put every module's View in this page's first JS.
import { Display } from "../../display";

export default async function Embed({ params }: { params: Promise<{ module: string }> }) {
  return <Display only={(await params).module} />;
}
