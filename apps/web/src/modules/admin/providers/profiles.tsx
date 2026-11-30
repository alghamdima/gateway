"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Field, FieldDescription, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Switch } from "@workspace/ui-web/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { admin } from "~/modules/admin/lib/api";
import { useStaffPermission } from "~/modules/admin/lib/use-staff-permission";
import { ProviderLogo } from "~/modules/common/provider-logo";

/** A logo's ceiling, as the API's (MAX_CATALOG_PROVIDER_LOGO_BYTES). */
const MAX_LOGO_BYTES = 200 * 1024;

/**
 * How each provider appears in the public catalog (SPEC C10): its name, logo,
 * headquarters and links. Its data terms are per key, in the card below.
 */
export const ProviderProfiles = () => {
  const { t } = useTranslation(["common", "admin"]);
  const accounts = useQuery(admin.queries.providers.getAccounts());
  const profiles = useQuery(admin.queries.providers.getProfiles());
  const canEdit = useStaffPermission({ providers: ["update"] });
  const [editing, setEditing] = useState<string | null>(null);

  const profileOf = new Map(
    (profiles.data ?? []).map((profile) => [profile.id, profile]),
  );
  const names = [
    ...new Set([
      ...(accounts.data ?? []).map((account) => account.name),
      ...profileOf.keys(),
    ]),
  ].sort();

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("admin:providers.profile.title")}</CardTitle>
        <CardDescription>
          {t("admin:providers.profile.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {(accounts.isPending || profiles.isPending) && (
          <Skeleton className="h-24 w-full" />
        )}
        {names.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("admin:providers.profile.provider")}</TableHead>
                <TableHead>
                  {t("admin:providers.profile.headquarters")}
                </TableHead>
                <TableHead>{t("admin:providers.profile.links")}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {names.map((name) => {
                const profile = profileOf.get(name);
                return (
                  <TableRow key={name}>
                    <TableCell>
                      <span className="flex items-center gap-2">
                        <ProviderLogo
                          url={profile?.logoUrl ?? null}
                          name={profile?.displayName ?? name}
                        />
                        <span className="font-medium">
                          {profile?.displayName ?? name}
                        </span>
                        <span className="text-muted-foreground font-mono text-xs">
                          {name}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      {profile?.headquarters
                        ? countryName(profile.headquarters)
                        : "—"}
                    </TableCell>
                    <TableCell className="text-xs">
                      {[
                        profile?.termsUrl && t("admin:providers.profile.terms"),
                        profile?.privacyUrl &&
                          t("admin:providers.profile.privacy"),
                      ]
                        .filter(Boolean)
                        .join(", ") || "—"}
                    </TableCell>
                    <TableCell className="text-end">
                      {canEdit && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setEditing(name)}
                        >
                          {t("common:edit")}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {editing && (
          <ProfileEditor
            key={editing}
            provider={editing}
            onDone={() => setEditing(null)}
          />
        )}
      </CardContent>
    </Card>
  );
};

const countryName = (code: string) => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};

/** One provider's profile and logo, with its history. */
export const ProfileEditor = ({
  provider,
  onDone,
}: {
  readonly provider: string;
  /** Called after a save or a cancel, where the editor can be closed. */
  readonly onDone?: () => void;
}) => {
  const { t } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const profile = useQuery(admin.queries.providers.getProfile(provider));
  const [draft, setDraft] = useState<Draft | null>(null);
  const current: Draft | null =
    draft ??
    (profile.data
      ? {
          displayName: profile.data.displayName,
          description: profile.data.description,
          headquarters: profile.data.headquarters ?? "",
          termsUrl: profile.data.termsUrl ?? "",
          privacyUrl: profile.data.privacyUrl ?? "",
          acceptsByok: profile.data.acceptsByok,
        }
      : null);

  const refresh = async (title: string) => {
    // the profile also feeds the provider's readiness
    await queryClient.invalidateQueries({ queryKey: ["admin", "providers"] });
    toast.add({ title, type: "success" });
  };
  const save = useMutation({
    ...admin.mutations.providers.saveProfile,
    onSuccess: async () => {
      await refresh(t("admin:providers.profile.saved"));
      onDone?.();
    },
  });
  const setLogo = useMutation({
    ...admin.mutations.providers.setLogo,
    onSuccess: () => refresh(t("admin:providers.profile.logoSaved")),
  });
  const removeLogo = useMutation({
    ...admin.mutations.providers.removeLogo,
    onSuccess: () => refresh(t("admin:providers.profile.logoRemoved")),
  });

  if (!current) {
    return <Skeleton className="h-48 w-full" />;
  }
  const set = (change: Partial<Draft>) => setDraft({ ...current, ...change });
  const headquarters = current.headquarters.trim().toUpperCase();
  const isValid =
    current.displayName.trim().length > 0 &&
    (headquarters === "" || /^[A-Z]{2}$/.test(headquarters)) &&
    [current.termsUrl, current.privacyUrl].every(
      (url) => url.trim() === "" || url.trim().startsWith("https://"),
    );

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_LOGO_BYTES) {
      toast.add({
        title: t("admin:providers.profile.error.logoSize"),
        type: "error",
      });
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    setLogo.mutate({ provider, data: btoa(binary) });
  };

  const field = (
    key: "displayName" | "headquarters" | "termsUrl" | "privacyUrl",
    help?: string,
  ) => (
    <Field>
      <FieldLabel htmlFor={`provider-${key}`}>
        {t(`admin:providers.profile.fields.${key}`)}
      </FieldLabel>
      <Input
        id={`provider-${key}`}
        value={current[key]}
        onChange={(event) => set({ [key]: event.target.value })}
      />
      {help && <FieldDescription>{help}</FieldDescription>}
    </Field>
  );

  return (
    <div className="flex flex-col gap-4 rounded-lg border p-4">
      <h3 className="font-medium">
        {t("admin:providers.profile.editing", { provider })}
      </h3>
      <div className="flex flex-wrap items-center gap-3">
        <ProviderLogo
          url={profile.data?.logoUrl ?? null}
          size={48}
          name={provider}
        />
        {/* a file input is as wide as its own text: it must be told it may shrink */}
        <label className="min-w-0 flex-1 text-sm">
          <span className="sr-only">
            {t("admin:providers.profile.fields.logo")}
          </span>
          <input
            type="file"
            className="min-h-10 w-full max-w-full min-w-0"
            accept="image/png,image/webp,image/svg+xml"
            disabled={setLogo.isPending}
            onChange={(event) => onFile(event.target.files?.[0])}
          />
        </label>
        {profile.data?.logoUrl && (
          <Button
            size="sm"
            variant="ghost"
            disabled={removeLogo.isPending}
            onClick={() => removeLogo.mutate({ provider })}
          >
            {t("admin:providers.profile.removeLogo")}
          </Button>
        )}
      </div>
      <p className="text-muted-foreground text-xs">
        {t("admin:providers.profile.logoHelp")}
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        {field("displayName")}
        {field(
          "headquarters",
          headquarters && /^[A-Z]{2}$/.test(headquarters)
            ? countryName(headquarters)
            : t("admin:providers.profile.headquartersHelp"),
        )}
        {field("termsUrl")}
        {field("privacyUrl")}
      </div>
      <Field>
        <FieldLabel htmlFor="provider-description">
          {t("admin:providers.profile.fields.description")}
        </FieldLabel>
        <Textarea
          id="provider-description"
          value={current.description}
          onChange={(event) => set({ description: event.target.value })}
        />
      </Field>
      <Field orientation="horizontal">
        <Switch
          id="provider-byok"
          checked={current.acceptsByok}
          onCheckedChange={(acceptsByok) => set({ acceptsByok })}
        />
        <FieldLabel htmlFor="provider-byok">
          {t("admin:providers.profile.fields.acceptsByok")}
        </FieldLabel>
      </Field>
      <p className="text-muted-foreground text-xs">
        {t("admin:providers.profile.byokHelp")}
      </p>
      <div className="flex gap-2">
        <Button
          disabled={!isValid || save.isPending}
          onClick={() =>
            save.mutate({
              provider,
              displayName: current.displayName.trim(),
              description: current.description.trim(),
              headquarters: headquarters || null,
              termsUrl: current.termsUrl.trim() || null,
              privacyUrl: current.privacyUrl.trim() || null,
              acceptsByok: current.acceptsByok,
            })
          }
        >
          {t("common:save")}
        </Button>
        {onDone && (
          <Button variant="ghost" onClick={onDone}>
            {t("common:cancel")}
          </Button>
        )}
      </div>
      {profile.data && profile.data.changes.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer">
            {t("admin:providers.profile.history", {
              count: profile.data.changes.length,
            })}
          </summary>
          <ul className="mt-2 space-y-1 text-xs">
            {profile.data.changes.map((change, i) => (
              <li key={i} className="text-muted-foreground">
                {new Date(change.changedAt).toLocaleString()} —{" "}
                {changedFields(change.before, change.after).join(", ")}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
};

interface Draft {
  displayName: string;
  description: string;
  headquarters: string;
  termsUrl: string;
  privacyUrl: string;
  acceptsByok: boolean;
}

/** The fields a change touched: all of them when the profile was made. */
const changedFields = (
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
) =>
  Object.keys(after).filter(
    (key) =>
      before === null ||
      JSON.stringify(after[key]) !== JSON.stringify(before[key]),
  );
