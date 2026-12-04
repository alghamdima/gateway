import { getMetadata } from "~/lib/metadata";
import { Plans } from "~/modules/admin/plans/plans";

export const generateMetadata = getMetadata({
  title: "admin:plans.header.title",
  description: "admin:plans.header.description",
});

export default function PlansPage() {
  return <Plans />;
}
