import { type Codes, handleOwner } from "../../../core/owner-code";
import { config } from "../../server";

// The codes live in this process only: a restart drops them, and `dash open` makes a new one.
const codes: Codes = new Map();

export function POST(request: Request) {
  return handleOwner(request, codes, config.repo.root);
}
