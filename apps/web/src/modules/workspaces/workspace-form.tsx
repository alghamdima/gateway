"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { Controller, useForm } from "react-hook-form";

import { workspaceFieldsSchema } from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";

import type { WorkspaceFields } from "~/modules/workspaces/lib/api";

/** "Research & Dev" → "research-dev"; empty when the name has no Latin letters or digits. */
export const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

interface WorkspaceFormProps {
  readonly id: string;
  readonly initial?: WorkspaceFields;
  readonly disabled?: boolean;
  readonly onSubmit: (values: WorkspaceFields) => Promise<unknown>;
  /** Shown under the fields; the create modal puts its buttons in its footer instead. */
  readonly submitLabel?: string;
}

/** A workspace's name, slug and description (SPEC B2, ORG-14). */
export const WorkspaceForm = ({
  id,
  initial,
  disabled,
  onSubmit,
  submitLabel,
}: WorkspaceFormProps) => {
  const { t } = useTranslation("organization");
  const form = useForm({
    resolver: standardSchemaResolver(workspaceFieldsSchema),
    values: initial ?? { name: "", slug: "", description: "" },
  });
  const isDisabled = disabled || form.formState.isSubmitting;

  return (
    <form
      id={id}
      noValidate
      className="space-y-6"
      onSubmit={form.handleSubmit(async (values) => {
        await onSubmit(values);
        if (!initial) form.reset();
      })}
    >
      <Controller
        name="name"
        control={form.control}
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid}>
            <FieldLabel htmlFor={`${id}-name`}>
              {t("workspaces.form.name.label")}
            </FieldLabel>
            <Input
              id={`${id}-name`}
              autoComplete="off"
              placeholder={t("workspaces.form.name.placeholder")}
              {...field}
              onChange={(event) => {
                // a new workspace's slug follows its name until someone edits the slug
                if (!initial && !form.getFieldState("slug").isDirty) {
                  form.setValue("slug", slugOf(event.target.value));
                }
                field.onChange(event);
              }}
              aria-invalid={fieldState.invalid}
              disabled={isDisabled}
            />
            {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
          </Field>
        )}
      />
      <Controller
        name="slug"
        control={form.control}
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid}>
            <FieldLabel htmlFor={`${id}-slug`}>
              {t("workspaces.form.slug.label")}
            </FieldLabel>
            <Input
              id={`${id}-slug`}
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              placeholder="research"
              {...field}
              aria-invalid={fieldState.invalid}
              disabled={isDisabled}
            />
            <FieldDescription>
              {t("workspaces.form.slug.description")}
            </FieldDescription>
            {fieldState.invalid && (
              <FieldError
                errors={[{ message: t("workspaces.form.slug.invalid") }]}
              />
            )}
          </Field>
        )}
      />
      <Controller
        name="description"
        control={form.control}
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid}>
            <FieldLabel htmlFor={`${id}-description`}>
              {t("workspaces.form.description.label")}
            </FieldLabel>
            <Textarea
              id={`${id}-description`}
              rows={3}
              {...field}
              aria-invalid={fieldState.invalid}
              disabled={isDisabled}
            />
            {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
          </Field>
        )}
      />
      {submitLabel && (
        <Button type="submit" disabled={isDisabled}>
          {form.formState.isSubmitting ? <Spinner /> : submitLabel}
        </Button>
      )}
    </form>
  );
};
