import { handleWrite } from "../../../core/writes";
import { config, enabled } from "../../server";

export function POST(request: Request) {
  return handleWrite(request, enabled, config);
}
