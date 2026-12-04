"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import * as z from "zod";

import {
  KEY_EXPIRY_CHOICES,
  MANAGEMENT_KEY_ACCESS,
} from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmKeyDialog, SecretModal } from "~/modules/keys/key-dialogs";
import { allowedExpiries, formatExpiry } from "~/modules/keys/key-form";
import { keys } from "~/modules/keys/lib/api";
import { managementKeys } from "~/modules/management-keys/lib/api";
import { LockedFeature } from "~/modules/plans/locked-feature";
import { usePlan } from "~/modules/plans/use-plan";
import { workspaces } from "~/modules/workspaces/lib/api";

import type {
  KeyExpiryChoice,
  ManagementKeyAccess,
} from "@workspace/api/schema";
import type { KeyAction } from "~/modules/keys/key-dialogs";
import type { ManagementKeyRow } from "~/modules/management-keys/lib/api";

/** The whole organization, in the scope select. */
const WHOLE_ORGANIZATION = "organization";

/**
 * Management keys (KEYS-07, ORG-10), for the organization's owner and admins:
 * keys that make, list, change and delete API keys through /api/v1/keys, as
 * OpenRouter's, and cannot call a model. Each one is shown once, when made.
 */
export const ManagementKeysPage = ({
  organizationId,
}: {
  readonly organizationId: string;
}) => {
  const { t, i18n } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const list = useQuery(managementKeys.queries.list(organizationId));
  const workspaceList = useQuery(workspaces.queries.list(organizationId));
  const { plan, allows } = usePlan(organizationId);
  const [isCreating, setIsCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{
    action: KeyAction;
    row: ManagementKeyRow;
  } | null>(null);

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: ["management-keys", organizationId],
    });
  const create = useMutation({
    ...managementKeys.mutations.create,
    onSuccess: refresh,
  });
  const update = useMutation({
    ...managementKeys.mutations.update,
    onSuccess: refresh,
  });
  const remove = useMutation({
    ...managementKeys.mutations.delete,
    onSuccess: refresh,
  });

  const workspaceName = (id: string | null) =>
    id === null
      ? t("organization:managementKeys.scope.organization")
      : (workspaceList.data?.find((workspace) => workspace.id === id)?.name ??
        "");
  const date = (value: string) =>
    new Date(value).toLocaleDateString(i18n.language, { dateStyle: "medium" });

  const handleConfirm = async () => {
    if (!confirming) return;
    const { action, row } = confirming;
    if (action === "delete") {
      await remove.mutateAsync({ organizationId, id: row.id });
    } else {
      await update.mutateAsync({ organizationId, id: row.id, disabled: true });
    }
    setConfirming(null);
    toast.add({
      title: t(`organization:managementKeys.${action}.success`),
      type: "success",
    });
  };

  const isAllowed = allows("managementKeys");
  const rows = list.data ?? [];

  return (
    <Card className="w-full">
      <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1.5">
          <CardTitle>{t("organization:managementKeys.title")}</CardTitle>
          <CardDescription>
            {t("organization:managementKeys.description")}
          </CardDescription>
        </div>
        {isAllowed && (
          <Button onClick={() => setIsCreating(true)}>
            <Icons.Plus className="size-4" />
            {t("organization:managementKeys.create.cta")}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {!isAllowed && plan && (
          <LockedFeature plan={plan} feature="managementKeys" />
        )}
        {list.isPending && <Skeleton className="h-24 w-full" />}
        {list.isError && (
          <p className="text-destructive text-sm">
            {t("organization:managementKeys.list.error")}
          </p>
        )}
        {list.isSuccess && rows.length === 0 && (
          <p className="text-muted-foreground text-sm">
            {t("organization:managementKeys.list.empty")}
          </p>
        )}
        {rows.length > 0 && (
          <ul className="flex flex-col gap-2">
            {rows.map((row) => {
              const isExpired =
                row.expiresAt !== null && new Date(row.expiresAt) <= new Date();
              const status = isExpired
                ? "expired"
                : row.disabledAt
                  ? "disabled"
                  : "enabled";
              return (
                <li
                  key={row.id}
                  className="bg-card flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium [overflow-wrap:anywhere]">
                        {row.name}
                      </span>
                      <Badge
                        variant={status === "enabled" ? "secondary" : "outline"}
                      >
                        {t(`organization:keys.status.${status}`)}
                      </Badge>
                      <Badge variant="outline">
                        {t(`organization:managementKeys.access.${row.access}`)}
                      </Badge>
                    </div>
                    <div className="text-muted-foreground font-mono text-xs">
                      {row.prefix}…
                    </div>
                    <div className="text-muted-foreground text-xs">
                      {t("organization:managementKeys.list.details", {
                        scope: workspaceName(row.workspaceId),
                        lastUsed: row.lastUsedAt
                          ? date(row.lastUsedAt)
                          : t("organization:keys.list.never"),
                        expires: row.expiresAt
                          ? formatExpiry(new Date(row.expiresAt), i18n.language)
                          : t("organization:keys.form.expiry.neverValue"),
                      })}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    {status === "enabled" && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setConfirming({ action: "disable", row })
                        }
                      >
                        {t("organization:keys.disable.cta")}
                      </Button>
                    )}
                    {status === "disabled" && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={update.isPending}
                        onClick={() =>
                          void update
                            .mutateAsync({
                              organizationId,
                              id: row.id,
                              disabled: false,
                            })
                            .then(() =>
                              toast.add({
                                title: t(
                                  "organization:managementKeys.enable.success",
                                ),
                                type: "success",
                              }),
                            )
                        }
                      >
                        {t("organization:keys.enable.cta")}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t("organization:keys.delete.cta")}
                      onClick={() => setConfirming({ action: "delete", row })}
                    >
                      <Icons.Trash className="size-4" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>

      <CreateManagementKeyModal
        open={isCreating}
        onOpenChange={setIsCreating}
        organizationId={organizationId}
        workspaces={workspaceList.data ?? []}
        onSubmit={async (input) => {
          const created = await create.mutateAsync({
            organizationId,
            ...input,
          });
          setIsCreating(false);
          setSecret(created.key);
        }}
      />
      <SecretModal secret={secret} onClose={() => setSecret(null)} />
      <ConfirmKeyDialog
        action={confirming?.action ?? null}
        name={confirming?.row.name ?? ""}
        isPending={update.isPending || remove.isPending}
        onConfirm={() => void handleConfirm()}
        onClose={() => setConfirming(null)}
      />
    </Card>
  );
};

interface CreateInput {
  name: string;
  access: ManagementKeyAccess;
  expiry: KeyExpiryChoice;
  workspaceId?: string;
}

/** Name, access, scope and expiry: all fixed once the key is made. */
const CreateManagementKeyModal = ({
  open,
  onOpenChange,
  organizationId,
  workspaces: workspaceOptions,
  onSubmit,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly organizationId: string;
  readonly workspaces: readonly { id: string; name: string }[];
  readonly onSubmit: (input: CreateInput) => Promise<void>;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const settings = useQuery(keys.queries.settings(organizationId));
  const expiries = allowedExpiries(settings.data?.maxLifetime ?? null);
  const schema = z.object({
    name: z.string().trim().min(1).max(100),
    access: z.enum(MANAGEMENT_KEY_ACCESS),
    expiry: z.enum(KEY_EXPIRY_CHOICES),
    scope: z.string(),
  });
  const form = useForm({
    resolver: standardSchemaResolver(schema),
    values: {
      name: "",
      access: "read_write" as ManagementKeyAccess,
      expiry: expiries.includes("never")
        ? ("never" as KeyExpiryChoice)
        : (expiries.at(-1) ?? "90d"),
      scope: WHOLE_ORGANIZATION,
    },
  });

  const submit = form.handleSubmit(async ({ name, access, expiry, scope }) => {
    await onSubmit({
      name,
      access,
      expiry,
      workspaceId: scope === WHOLE_ORGANIZATION ? undefined : scope,
    }).catch(() => toast.add({ title: t("error.general"), type: "error" }));
  });

  const expiryLabel = (choice: KeyExpiryChoice) =>
    choice === "never"
      ? t("organization:keys.form.expiry.never")
      : t(`organization:keys.form.expiry.${choice}`);

  return (
    <Modal open={open} drawer={{ onOpenChange }} dialog={{ onOpenChange }}>
      <ModalContent>
        <form onSubmit={(event) => void submit(event)}>
          <ModalHeader>
            <ModalTitle>
              {t("organization:managementKeys.create.title")}
            </ModalTitle>
            <ModalDescription>
              {t("organization:managementKeys.create.description")}
            </ModalDescription>
          </ModalHeader>
          <ModalBody className="space-y-4">
            <Controller
              control={form.control}
              name="name"
              render={({ field, fieldState }) => (
                <Field>
                  <FieldLabel htmlFor="mk-name">
                    {t("organization:keys.form.name.label")}
                  </FieldLabel>
                  <Input id="mk-name" autoComplete="off" {...field} />
                  <FieldError>
                    {fieldState.error &&
                      t("organization:managementKeys.form.nameRequired")}
                  </FieldError>
                </Field>
              )}
            />
            <Controller
              control={form.control}
              name="access"
              render={({ field }) => (
                <Field>
                  <FieldLabel>
                    {t("organization:managementKeys.form.access")}
                  </FieldLabel>
                  <Select
                    items={MANAGEMENT_KEY_ACCESS.map((access) => ({
                      value: access,
                      label: t(`organization:managementKeys.access.${access}`),
                    }))}
                    value={field.value}
                    onValueChange={(value) => value && field.onChange(value)}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {MANAGEMENT_KEY_ACCESS.map((access) => (
                        <SelectItem key={access} value={access}>
                          {t(`organization:managementKeys.access.${access}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldDescription>
                    {t(
                      `organization:managementKeys.form.accessHint.${field.value}`,
                    )}
                  </FieldDescription>
                </Field>
              )}
            />
            <Controller
              control={form.control}
              name="scope"
              render={({ field }) => (
                <Field>
                  <FieldLabel>
                    {t("organization:managementKeys.form.scope")}
                  </FieldLabel>
                  <Select
                    items={[
                      {
                        value: WHOLE_ORGANIZATION,
                        label: t(
                          "organization:managementKeys.scope.organization",
                        ),
                      },
                      ...workspaceOptions.map((item) => ({
                        value: item.id,
                        label: item.name,
                      })),
                    ]}
                    value={field.value}
                    onValueChange={(value) => value && field.onChange(value)}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={WHOLE_ORGANIZATION}>
                        {t("organization:managementKeys.scope.organization")}
                      </SelectItem>
                      {workspaceOptions.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
            />
            <Controller
              control={form.control}
              name="expiry"
              render={({ field }) => (
                <Field>
                  <FieldLabel>
                    {t("organization:keys.form.expiry.label")}
                  </FieldLabel>
                  <Select
                    items={expiries.map((choice) => ({
                      value: choice,
                      label: expiryLabel(choice),
                    }))}
                    value={field.value}
                    onValueChange={(value) => value && field.onChange(value)}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {expiries.map((choice) => (
                        <SelectItem key={choice} value={choice}>
                          {expiryLabel(choice)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldDescription>
                    {t("organization:managementKeys.form.expiryFixed")}
                  </FieldDescription>
                </Field>
              )}
            />
          </ModalBody>
          <ModalFooter>
            <ModalClose
              render={
                <Button variant="outline" type="button">
                  {t("cancel")}
                </Button>
              }
            />
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? (
                <Spinner />
              ) : (
                t("organization:managementKeys.create.submit")
              )}
            </Button>
          </ModalFooter>
        </form>
      </ModalContent>
    </Modal>
  );
};
