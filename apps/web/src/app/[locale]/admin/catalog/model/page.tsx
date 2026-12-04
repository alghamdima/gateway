import { notFound } from "next/navigation";

import { getMetadata } from "~/lib/metadata";
import { CatalogModelDetail } from "~/modules/admin/catalog/catalog-model-detail";

export const generateMetadata = getMetadata({
  title: "admin:catalog.models.header.title",
});

/** A model id carries a slash (`openai/gpt-4o`), so it comes as ?id=, not as a path segment. */
export default async function CatalogModelPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string | string[] }>;
}) {
  const { id } = await searchParams;
  if (typeof id !== "string" || !id.includes("/")) {
    return notFound();
  }
  return <CatalogModelDetail id={id} />;
}
