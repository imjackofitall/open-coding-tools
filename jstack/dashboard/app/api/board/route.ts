import { readBoardProgress } from "../../server";

export const dynamic = "force-dynamic";

export async function GET() {
  const board = await readBoardProgress();
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  if (!board) return Response.json({ status: "disabled" }, { status: 404, headers });
  return Response.json(board, { status: board.status === "available" ? 200 : 503, headers });
}
