import { getMetadata } from "~/lib/metadata";
import { CatalogModelsList } from "~/modules/admin/catalog/catalog-models-list";

export const generateMetadata = getMetadata({
  title: "admin:catalog.models.header.title",
  description: "admin:catalog.models.header.description",
});

export default function CatalogModelsPage() {
  return <CatalogModelsList />;
}
