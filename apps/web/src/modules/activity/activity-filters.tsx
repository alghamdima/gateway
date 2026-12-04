"use client";

import { useQuery } from "@tanstack/react-query";
import { parseAsString, useQueryState } from "nuqs";

import { useTranslation } from "@workspace/i18n";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import { authClient } from "~/lib/auth/client";
import { workspaces } from "~/modules/workspaces/lib/api";
import { useCanManageWorkspaces } from "~/modules/workspaces/workspaces-page";

/** Whose activity a page shows, in the URL so a filtered page can be shared (SPEC B2). */
export interface ActivityFilter {
  workspace?: string;
  member?: string;
}

const ALL = "all";

/** The workspace and member filters, as the API takes them: absent means everything. */
export const useActivityFilter = (): ActivityFilter & {
  setWorkspace: (value: string | null) => void;
  setMember: (value: string | null) => void;
} => {
  const [workspace, setWorkspace] = useQueryState("workspace", parseAsString);
  const [member, setMember] = useQueryState("member", parseAsString);
  return {
    ...(workspace ? { workspace } : {}),
    ...(member ? { member } : {}),
    setWorkspace: (value) => void setWorkspace(value),
    setMember: (value) => void setMember(value),
  };
};

/**
 * A workspace filter for everyone (a member's own keys, in one of their
 * workspaces), and a member filter for the owner and admins, who see every
 * key. A member's own scope is enforced by the API, not by this control.
 */
export const ActivityFilters = ({
  organizationId,
}: {
  readonly organizationId: string;
}) => {
  const { t } = useTranslation("organization");
  const filter = useActivityFilter();
  const canManage = useCanManageWorkspaces();
  const workspaceList = useQuery(workspaces.queries.list(organizationId));
  const members = useQuery({
    queryKey: ["activity", organizationId, "members"],
    enabled: canManage,
    queryFn: async () =>
      (
        await authClient.organization.listMembers({
          query: { organizationId, limit: 500 },
          fetchOptions: { throw: true },
        })
      ).members,
  });

  const workspaceItems = [
    { value: ALL, label: t("activity.filter.allWorkspaces") },
    ...(workspaceList.data ?? []).map((workspace) => ({
      value: workspace.id,
      label: workspace.name,
    })),
  ];
  const memberItems = [
    { value: ALL, label: t("activity.filter.allMembers") },
    ...(members.data ?? []).map((member) => ({
      value: member.userId,
      label: member.user.name,
    })),
  ];

  return (
    <div className="flex flex-wrap gap-2">
      {workspaceItems.length > 2 && (
        <FilterSelect
          label={t("activity.filter.workspace")}
          items={workspaceItems}
          value={filter.workspace ?? ALL}
          onChange={(value) =>
            filter.setWorkspace(value === ALL ? null : value)
          }
        />
      )}
      {canManage && memberItems.length > 2 && (
        <FilterSelect
          label={t("activity.filter.member")}
          items={memberItems}
          value={filter.member ?? ALL}
          onChange={(value) => filter.setMember(value === ALL ? null : value)}
        />
      )}
    </div>
  );
};

const FilterSelect = ({
  label,
  items,
  value,
  onChange,
}: {
  readonly label: string;
  readonly items: { value: string; label: string }[];
  readonly value: string;
  readonly onChange: (value: string) => void;
}) => (
  <Select
    items={items}
    value={value}
    onValueChange={(next) => next && onChange(next)}
  >
    <SelectTrigger className="h-8 w-48" aria-label={label}>
      <SelectValue />
    </SelectTrigger>
    <SelectContent>
      {items.map((item) => (
        <SelectItem key={item.value} value={item.value}>
          {item.label}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
);
