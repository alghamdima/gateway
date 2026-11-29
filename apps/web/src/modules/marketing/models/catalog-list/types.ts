import type { InferResponseType } from "hono/client";
import type { api } from "~/lib/api/client";

/** What the catalog list's route answers (stage 9). */
export type CatalogListData = InferResponseType<
  (typeof api.catalog.models)["$get"],
  200
>;
export type CatalogModel = CatalogListData["models"][number];
