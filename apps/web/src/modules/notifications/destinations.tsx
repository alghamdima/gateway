"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { DESTINATION_ALERTS } from "@workspace/api/schema";
import { handle, isAPIError } from "@workspace/api/utils";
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
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Field, FieldDescription, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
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

import { api } from "~/lib/api/client";
import { useCopy } from "~/modules/common/hooks/use-copy";

import type { DestinationAlert } from "@workspace/api/schema";
import type { InferResponseType } from "hono/client";

type Destination = InferResponseType<
  (typeof api.notifications)[":organizationId"]["destinations"]["$get"],
  200
>[number];

const KINDS = ["slack", "webhook"] as const;
type Kind = (typeof KINDS)[number];

/**
 * Slack and webhook destinations (docs/platform/plans/notifications.md,
 * stage 4), as OpenRouter's: where the budget and model alerts also go. The
 * address is never shown again once saved; a webhook's signing secret is
 * shown once. One that keeps failing is shown switched off, with why.
 */
export const Destinations = ({
  organizationId,
}: {
  readonly organizationId: string;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const queryKey = ["notifications", organizationId, "destinations"];
  const list = useQuery({
    queryKey,
    queryFn: () =>
      handle(api.notifications[":organizationId"].destinations.$get)({
        param: { organizationId },
      }),
  });
  const [secret, setSecret] = useState<string | null>(null);
  const { copied, copy } = useCopy();
  const refresh = () => queryClient.invalidateQueries({ queryKey });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {t("organization:notifications.destinations.title")}
          <Badge variant="outline">
            {t("organization:notifications.advanced")}
          </Badge>
        </CardTitle>
        <CardDescription>
          {t("organization:notifications.destinations.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {secret && (
          <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-50 p-3 text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
            <p className="text-sm font-medium">
              {t("organization:notifications.destinations.secret.title")}
            </p>
            <p className="text-sm">
              {t("organization:notifications.destinations.secret.description")}
            </p>
            <div className="flex items-center gap-2">
              <Input
                readOnly
                dir="ltr"
                value={secret}
                className="bg-background text-foreground font-mono"
                aria-label={t(
                  "organization:notifications.destinations.secret.title",
                )}
                onFocus={(event) => event.target.select()}
              />
              <Button
                variant="outline"
                size="icon"
                className="text-foreground"
                aria-label={t("organization:keys.secret.copy")}
                onClick={() => void copy(secret)}
              >
                {copied ? (
                  <Icons.Check className="size-4" />
                ) : (
                  <Icons.Copy className="size-4" />
                )}
              </Button>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="text-foreground"
              onClick={() => setSecret(null)}
            >
              {t("organization:keys.secret.done")}
            </Button>
          </div>
        )}
        {list.isPending && <Skeleton className="h-20 w-full" />}
        {list.isError && (
          <p className="text-destructive text-sm">
            {t("organization:notifications.error.load")}
          </p>
        )}
        {list.data?.length === 0 && (
          <p className="text-muted-foreground text-sm">
            {t("organization:notifications.destinations.empty")}
          </p>
        )}
        {list.data && list.data.length > 0 && (
          <ul className="flex flex-col gap-3">
            {list.data.map((destination) => (
              <li key={destination.id}>
                <DestinationRow
                  organizationId={organizationId}
                  destination={destination}
                  onChange={refresh}
                />
              </li>
            ))}
          </ul>
        )}
        <AddDestination
          organizationId={organizationId}
          onCreated={async (signingSecret) => {
            setSecret(signingSecret);
            await refresh();
          }}
        />
      </CardContent>
    </Card>
  );
};

/** The alerts a destination may take, as checkboxes. */
const AlertChoices = ({
  idPrefix,
  value,
  onChange,
}: {
  readonly idPrefix: string;
  readonly value: DestinationAlert[];
  readonly onChange: (value: DestinationAlert[]) => void;
}) => {
  const { t } = useTranslation("organization");
  return (
    <ul className="grid gap-2 sm:grid-cols-2">
      {DESTINATION_ALERTS.map((alert) => (
        <li key={alert}>
          <label
            htmlFor={`${idPrefix}-${alert}`}
            className="flex items-center gap-3 text-sm"
          >
            <Checkbox
              id={`${idPrefix}-${alert}`}
              checked={value.includes(alert)}
              onCheckedChange={(checked) =>
                onChange(
                  checked
                    ? [...value, alert]
                    : value.filter((item) => item !== alert),
                )
              }
            />
            {t(`notifications.alerts.${alert}.title`)}
          </label>
        </li>
      ))}
    </ul>
  );
};

const DestinationRow = ({
  organizationId,
  destination,
  onChange,
}: {
  readonly organizationId: string;
  readonly destination: Destination;
  readonly onChange: () => Promise<void>;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const [alerts, setAlerts] = useState<DestinationAlert[]>(destination.alerts);
  const param = { organizationId, id: destination.id };
  const failed = () =>
    toast.add({ title: t("common:error.general"), type: "error" });

  const update = useMutation({
    mutationFn: (json: { alerts?: DestinationAlert[]; isEnabled?: boolean }) =>
      handle(api.notifications[":organizationId"].destinations[":id"].$patch)({
        param,
        json,
      }),
    onSuccess: async () => {
      await onChange();
      toast.add({
        title: t("organization:notifications.saved"),
        type: "success",
      });
    },
    onError: failed,
  });
  const test = useMutation({
    mutationFn: () =>
      handle(
        api.notifications[":organizationId"].destinations[":id"].test.$post,
      )({ param }),
    onSuccess: (result) =>
      toast.add(
        result.isDelivered
          ? {
              title: t("organization:notifications.destinations.test.sent"),
              type: "success",
            }
          : {
              title: t("organization:notifications.destinations.test.failed"),
              description: result.detail,
              type: "error",
            },
      ),
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: () =>
      handle(api.notifications[":organizationId"].destinations[":id"].$delete)({
        param,
      }),
    onSuccess: onChange,
    onError: failed,
  });
  const isOff = destination.disabledAt !== null;
  const isBusy = update.isPending || test.isPending || remove.isPending;

  return (
    <div className="bg-card space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium [overflow-wrap:anywhere]">
          {destination.name}
        </span>
        <Badge variant="outline">
          {t(
            `organization:notifications.destinations.kind.${destination.kind}`,
          )}
        </Badge>
        <Badge variant={isOff ? "outline" : "secondary"}>
          {t(`organization:keys.status.${isOff ? "disabled" : "enabled"}`)}
        </Badge>
      </div>
      <p dir="ltr" className="text-muted-foreground font-mono text-xs">
        {destination.hint}
      </p>
      {isOff && destination.disabledReason && (
        <p className="text-destructive text-sm">
          {t("organization:notifications.destinations.switchedOff", {
            reason: destination.disabledReason,
          })}
        </p>
      )}
      <AlertChoices
        idPrefix={destination.id}
        value={alerts}
        onChange={setAlerts}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={isBusy}
          onClick={() => update.mutate({ alerts })}
        >
          {t("common:save")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={isBusy}
          onClick={() => test.mutate()}
        >
          {test.isPending ? (
            <Spinner />
          ) : (
            t("organization:notifications.destinations.test.cta")
          )}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={isBusy}
          onClick={() => update.mutate({ isEnabled: isOff })}
        >
          {isOff
            ? t("organization:notifications.destinations.enable")
            : t("organization:keys.disable.cta")}
        </Button>
        <Button
          size="icon"
          variant="ghost"
          disabled={isBusy}
          aria-label={t("organization:keys.delete.cta")}
          onClick={() => {
            if (
              globalThis.confirm(
                t("organization:notifications.destinations.confirmDelete", {
                  name: destination.name,
                }),
              )
            ) {
              remove.mutate();
            }
          }}
        >
          <Icons.Trash className="size-4" />
        </Button>
      </div>
    </div>
  );
};

const AddDestination = ({
  organizationId,
  onCreated,
}: {
  readonly organizationId: string;
  readonly onCreated: (signingSecret: string | null) => Promise<void>;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const [isOpen, setIsOpen] = useState(false);
  const [kind, setKind] = useState<Kind>("slack");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [alerts, setAlerts] = useState<DestinationAlert[]>([
    "workspace_budget",
    "model_deprecation",
  ]);
  const [refusal, setRefusal] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      handle(api.notifications[":organizationId"].destinations.$post)({
        param: { organizationId },
        json: { kind, name: name.trim(), url: url.trim(), alerts },
      }),
    onSuccess: async (created) => {
      setIsOpen(false);
      setName("");
      setUrl("");
      setRefusal(null);
      await onCreated(created.signingSecret);
    },
    // the API says why in words: an address that is not https, not public, not Slack's
    onError: (error) =>
      setRefusal(
        isAPIError(error) || error instanceof Error
          ? error.message
          : t("common:error.general"),
      ),
  });

  if (!isOpen) {
    return (
      <Button variant="outline" onClick={() => setIsOpen(true)}>
        <Icons.Plus className="size-4" />
        {t("organization:notifications.destinations.add")}
      </Button>
    );
  }
  const isValid = name.trim() !== "" && url.trim().startsWith("https://");

  return (
    <form
      className="space-y-4 rounded-lg border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (isValid) create.mutate();
      }}
    >
      <Field>
        <FieldLabel>
          {t("organization:notifications.destinations.form.kind")}
        </FieldLabel>
        <Select
          items={KINDS.map((item) => ({
            value: item,
            label: t(`organization:notifications.destinations.kind.${item}`),
          }))}
          value={kind}
          onValueChange={(value) =>
            setKind(KINDS.find((item) => item === value) ?? kind)
          }
        >
          <SelectTrigger className="w-full max-w-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {KINDS.map((item) => (
              <SelectItem key={item} value={item}>
                {t(`organization:notifications.destinations.kind.${item}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field>
        <FieldLabel htmlFor="destination-name">
          {t("organization:keys.form.name.label")}
        </FieldLabel>
        <Input
          id="destination-name"
          className="max-w-md"
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="destination-url">
          {t(`organization:notifications.destinations.form.url.${kind}`)}
        </FieldLabel>
        <Input
          id="destination-url"
          dir="ltr"
          type="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
        <FieldDescription>
          {t(`organization:notifications.destinations.form.urlHint.${kind}`)}
        </FieldDescription>
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">
          {t("organization:notifications.destinations.form.alerts")}
        </legend>
        <AlertChoices idPrefix="new" value={alerts} onChange={setAlerts} />
      </fieldset>
      {refusal && <p className="text-destructive text-sm">{refusal}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={!isValid || create.isPending}>
          {create.isPending ? (
            <Spinner />
          ) : (
            t("organization:notifications.destinations.form.submit")
          )}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => setIsOpen(false)}
        >
          {t("common:cancel")}
        </Button>
      </div>
    </form>
  );
};
