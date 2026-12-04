import { getMetadata } from "~/lib/metadata";
import { CatalogAppsList } from "~/modules/admin/catalog/catalog-apps-list";

export const generateMetadata = getMetadata({
  title: "admin:catalog.apps.header.title",
  description: "admin:catalog.apps.header.description",
});

export default function CatalogAppsPage() {
  return <CatalogAppsList />;
}
