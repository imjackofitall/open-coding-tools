import path from "node:path";
import { serveResults } from "../../../core/results";
import { config } from "../../kitchen";

export async function GET(_request: Request, { params }: { params: Promise<{ path?: string[] }> }) {
  return serveResults(path.resolve(config.repo.root), (await params).path ?? []);
}
