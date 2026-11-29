import { getMetadata } from "~/lib/metadata";
import { AppearanceSettings } from "~/modules/admin/appearance/appearance";

export const generateMetadata = getMetadata({
  title: "admin:appearance.header.title",
  description: "admin:appearance.header.description",
});

export default function AppearancePage() {
  return <AppearanceSettings />;
}
