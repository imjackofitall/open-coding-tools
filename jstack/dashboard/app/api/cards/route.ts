import { cardsGet } from "../../../core/cards/plans-client";
import { config } from "../../server";

export const dynamic = "force-dynamic";

export const GET = cardsGet(config.repo.root);
