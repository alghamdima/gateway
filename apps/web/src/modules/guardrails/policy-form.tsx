"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { MAX_ACCESS_POLICY_NAME_LENGTH } from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Field, FieldDescription, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";

import { accessPolicies } from "~/modules/guardrails/lib/api";

import type { AccessPolicyFields } from "~/modules/guardrails/lib/api";

interface PolicyFormProps {
  readonly id: string;
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly initial?: AccessPolicyFields;
  readonly onSubmit: (values: AccessPolicyFields) => Promise<unknown>;
}

/** A list with nothing chosen restricts nothing, and is saved as no list. */
const listOrNull = (values: string[]) => (values.length > 0 ? values : null);

/**
 * An access policy's name and its two lists, with what they leave once the
 * organization's data policy is counted, before anything is saved.
 */
export const PolicyForm = ({
  id,
  organizationId,
  workspaceId,
  initial,
  onSubmit,
}: PolicyFormProps) => {
  const { t } = useTranslation("organization");
  const [name, setName] = useState(initial?.name ?? "");
  const [models, setModels] = useState(initial?.allowedModels ?? []);
  const [providers, setProviders] = useState(initial?.allowedProviders ?? []);
  const scope = { organizationId, workspaceId };
  // everything a policy can choose from: what the data policy leaves with no list
  const offered = useQuery(
    accessPolicies.queries.preview(scope, {
      allowedModels: null,
      allowedProviders: null,
    }),
  );
  const left = useQuery({
    ...accessPolicies.queries.preview(scope, {
      allowedModels: listOrNull(models),
      allowedProviders: listOrNull(providers),
    }),
    placeholderData: keepPreviousData,
  });

  return (
    <form
      id={id}
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit({
          name: name.trim(),
          allowedModels: listOrNull(models),
          allowedProviders: listOrNull(providers),
        });
      }}
    >
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>
          {t("guardrails.form.name")}
        </FieldLabel>
        <Input
          id={`${id}-name`}
          autoComplete="off"
          required
          maxLength={MAX_ACCESS_POLICY_NAME_LENGTH}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      {offered.isError ? (
        <p role="alert" className="text-destructive text-sm">
          {t("guardrails.form.unavailable")}
        </p>
      ) : (
        <>
          <PickList
            id={`${id}-models`}
            label={t("guardrails.form.models.label")}
            hint={t("guardrails.form.models.hint")}
            options={offered.data?.models ?? []}
            picked={models}
            onChange={setModels}
          />
          <PickList
            id={`${id}-providers`}
            label={t("guardrails.form.providers.label")}
            hint={t("guardrails.form.providers.hint")}
            options={offered.data?.providers ?? []}
            picked={providers}
            onChange={setProviders}
          />
        </>
      )}
      {left.data && (
        <div className="bg-muted/50 space-y-2 rounded-lg border p-3 text-sm">
          <p className="font-medium">
            {t("guardrails.form.preview.title", {
              models: left.data.models.length,
              providers: left.data.providers.length,
            })}
          </p>
          {left.data.models.length === 0 ? (
            <p role="alert" className="text-destructive">
              {t("guardrails.form.preview.nothing")}
            </p>
          ) : (
            <p className="text-muted-foreground max-h-24 overflow-y-auto [overflow-wrap:anywhere]">
              {left.data.models.map((model) => model.name).join(" · ")}
            </p>
          )}
        </div>
      )}
    </form>
  );
};

interface PickListProps {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly options: { id: string; name: string }[];
  readonly picked: string[];
  readonly onChange: (picked: string[]) => void;
}

/** Checkboxes in a box that scrolls, with a filter once the list is long. */
const PickList = ({
  id,
  label,
  hint,
  options,
  picked,
  onChange,
}: PickListProps) => {
  const { t } = useTranslation("organization");
  const [filter, setFilter] = useState("");
  // something picked earlier and no longer on offer stays visible, so it can be taken off
  const known = new Set(options.map((option) => option.id));
  const all = [
    ...options,
    ...picked
      .filter((value) => !known.has(value))
      .map((value) => ({ id: value, name: value })),
  ];
  const needle = filter.trim().toLowerCase();
  const shown = all.filter(
    (option) =>
      option.name.toLowerCase().includes(needle) ||
      option.id.toLowerCase().includes(needle),
  );

  return (
    <Field>
      <FieldLabel htmlFor={`${id}-filter`}>
        {label}
        {picked.length > 0 && (
          <span className="text-muted-foreground font-normal">
            {t("guardrails.form.picked", { count: picked.length })}
          </span>
        )}
      </FieldLabel>
      <FieldDescription>{hint}</FieldDescription>
      {all.length > 8 && (
        <Input
          id={`${id}-filter`}
          type="search"
          autoComplete="off"
          placeholder={t("guardrails.form.filter")}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      )}
      <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border p-2">
        {shown.map((option) => (
          <div
            key={option.id}
            className="flex min-h-10 items-center gap-3 px-1 sm:min-h-8"
          >
            <Checkbox
              id={`${id}-${option.id}`}
              checked={picked.includes(option.id)}
              onCheckedChange={(isOn) =>
                onChange(
                  isOn
                    ? [...picked, option.id]
                    : picked.filter((value) => value !== option.id),
                )
              }
            />
            <label
              htmlFor={`${id}-${option.id}`}
              className="min-w-0 text-sm [overflow-wrap:anywhere]"
            >
              {option.name}
            </label>
          </div>
        ))}
        {shown.length === 0 && (
          <p className="text-muted-foreground px-1 text-sm">
            {t("guardrails.form.noMatch")}
          </p>
        )}
      </div>
    </Field>
  );
};
