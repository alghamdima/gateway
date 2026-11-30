import { getMetadata } from "~/lib/metadata";
import { NotificationDefaults } from "~/modules/admin/notification-defaults/notification-defaults";

export const generateMetadata = getMetadata({
  title: "admin:notificationDefaults.header.title",
  description: "admin:notificationDefaults.header.description",
});

export default function NotificationDefaultsPage() {
  return <NotificationDefaults />;
}
