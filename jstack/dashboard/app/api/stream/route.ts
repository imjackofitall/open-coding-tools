import { headers, subscription } from "../../../core/stream";
import { stream } from "../../server";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return new Response(stream.open(subscription(request.url), request.signal), { headers });
}
