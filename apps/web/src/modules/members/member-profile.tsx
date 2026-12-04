"use client";

import { useQuery } from "@tanstack/react-query";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

import { MEMBER_PROFILE_DAYS } from "@workspace/api/schema";
import { toMemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Avatar, AvatarFallback, AvatarImage } from "@workspace/ui-web/avatar";
import { Badge } from "@workspace/ui-web/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@workspace/ui-web/chart";
import { Icons } from "@workspace/ui-web/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { formatMicroSar, MICRO_SAR } from "~/modules/keys/money";
import { members } from "~/modules/members/lib/api";

import type { ChartConfig } from "@workspace/ui-web/chart";
import type { MemberProfile as Profile } from "~/modules/members/lib/api";

interface MemberProfileProps {
  readonly organizationId: string;
  readonly organizationSlug: string;
  readonly userId: string;
}

/**
 * A member's profile (SPEC ORG-07): their usage, their keys and workspaces
 * and the organization's layer of model access. The owner and admins see anyone's; a member sees
 * their own (the API enforces both).
 */
export const MemberProfile = ({
  organizationId,
  organizationSlug,
  userId,
}: MemberProfileProps) => {
  const { t, i18n } = useTranslation(["common", "organization"]);
  const { t: tCommon } = useTranslation("common");
  const [days, setDays] = useQueryState(
    "days",
    parseAsStringLiteral(MEMBER_PROFILE_DAYS).withDefault("30"),
  );
  const profile = useQuery(
    members.queries.profile({ organizationId, userId, days }),
  );
  const paths = pathsConfig.dashboard.organization(organizationSlug);

  if (profile.isError) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("organization:members.profile.unavailable")}
      </p>
    );
  }
  if (!profile.data) {
    return <Skeleton className="h-96 w-full" />;
  }
  const data = profile.data;
  const money = (microSar: number) => formatMicroSar(microSar, i18n.language);
  const date = (value: string | Date) =>
    new Date(value).toLocaleDateString(i18n.language);

  return (
    <div className="flex w-full flex-col gap-6">
      <TurboLink
        href={paths.members}
        className="text-muted-foreground text-sm hover:underline"
      >
        ← {t("organization:members.profile.back")}
      </TurboLink>

      <div className="flex items-center gap-4">
        <Avatar className="size-12">
          <AvatarImage
            src={data.member.image ?? undefined}
            alt={data.member.name}
          />
          <AvatarFallback>
            <Icons.UserRound className="w-6" />
          </AvatarFallback>
        </Avatar>
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold">{data.member.name}</h1>
            <Badge variant="outline">
              {tCommon(toMemberRole(data.member.role))}
            </Badge>
            {data.member.isYou && (
              <Badge variant="outline">{tCommon("you")}</Badge>
            )}
          </div>
          <p className="text-muted-foreground text-sm">
            {data.member.email} ·{" "}
            {t("organization:members.profile.joined", {
              date: date(data.member.joinedAt),
            })}
          </p>
        </div>
      </div>

      <UsageCard
        data={data}
        days={days}
        onDays={(value) => void setDays(value)}
        activityHref={`${paths.activity}?member=${encodeURIComponent(userId)}`}
      />

      <div className="grid gap-6 2xl:grid-cols-2">
        <Card className="w-full min-w-0">
          <CardHeader>
            <CardTitle>
              {t("organization:members.profile.keys.title")}
            </CardTitle>
            <CardDescription>
              {t("organization:members.profile.keys.description")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {data.keys.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("organization:members.profile.keys.none")}
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tCommon("name")}</TableHead>
                    <TableHead>
                      {t("organization:members.profile.keys.workspace")}
                    </TableHead>
                    <TableHead className="text-right">
                      {t("organization:members.profile.keys.limit")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.keys.map((key) => (
                    <TableRow key={key.id}>
                      <TableCell>
                        <div className="font-medium">{key.name}</div>
                        <div className="text-muted-foreground font-mono text-xs">
                          {key.prefix}…
                          {key.disabledAt &&
                            ` · ${t("organization:members.profile.keys.disabled")}`}
                        </div>
                      </TableCell>
                      <TableCell>{key.workspaceName}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {key.limitMicroSar === null
                          ? "—"
                          : money(key.limitMicroSar)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <div className="flex flex-col gap-6">
          <Card className="w-full min-w-0">
            <CardHeader>
              <CardTitle>
                {t("organization:members.profile.workspaces.title")}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {data.workspaces.map((workspace) => (
                <TurboLink
                  key={workspace.id}
                  href={paths.workspace(workspace.id)}
                >
                  <Badge variant="outline">{workspace.name}</Badge>
                </TurboLink>
              ))}
            </CardContent>
          </Card>

          <Card className="w-full min-w-0">
            <CardHeader>
              <CardTitle>
                {t("organization:members.profile.access.title")}
              </CardTitle>
              <CardDescription>
                {t("organization:members.profile.access.description")}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {data.modelAccess === null ? (
                <p className="text-muted-foreground text-sm">
                  {t("organization:members.profile.access.unavailable")}
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        {t("organization:members.profile.access.layer")}
                      </TableHead>
                      <TableHead className="text-right">
                        {t("organization:members.profile.access.available")}
                      </TableHead>
                      <TableHead className="text-right">
                        {t("organization:members.profile.access.partial")}
                      </TableHead>
                      <TableHead className="text-right">
                        {t(
                          "organization:members.profile.access.unavailableModels",
                        )}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow>
                      <TableCell>
                        <TurboLink
                          href={paths.dataPolicy}
                          className="hover:underline"
                        >
                          {t(
                            "organization:members.profile.access.organization",
                          )}
                        </TurboLink>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {data.modelAccess.organization.available}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {data.modelAccess.organization.partial}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {data.modelAccess.organization.unavailable}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              )}
              <p className="text-muted-foreground mt-3 text-xs">
                {t("organization:members.profile.access.layersLater")}
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
};

/** Spend, requests and tokens over the window, by day, and the top models. */
const UsageCard = ({
  data,
  days,
  onDays,
  activityHref,
}: {
  readonly data: Profile;
  readonly days: (typeof MEMBER_PROFILE_DAYS)[number];
  readonly onDays: (value: (typeof MEMBER_PROFILE_DAYS)[number]) => void;
  readonly activityHref: string;
}) => {
  const { t, i18n } = useTranslation(["common", "organization"]);
  const money = (microSar: number) => formatMicroSar(microSar, i18n.language);
  const count = (value: number) =>
    new Intl.NumberFormat(i18n.language).format(value);
  const dayLabel = new Intl.DateTimeFormat(i18n.language, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const { totals } = data.activity;
  const chartConfig = {
    spend: { label: t("organization:activity.spend"), color: "var(--chart-1)" },
  } satisfies ChartConfig;
  const periods = MEMBER_PROFILE_DAYS.map((value) => ({
    value,
    label: t(`organization:members.figures.period.${value}`),
  }));
  const topModels = [...data.activity.byModel]
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 5);
  const cards = [
    { label: t("organization:activity.spend"), value: money(totals.spend) },
    {
      label: t("organization:activity.requests"),
      value:
        totals.requests === null
          ? t("organization:activity.notAvailable")
          : count(totals.requests),
    },
    {
      label: t("organization:members.profile.usage.tokens"),
      value: count(totals.promptTokens + totals.completionTokens),
    },
  ];

  return (
    <Card className="w-full min-w-0">
      <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1.5">
          <CardTitle>{t("organization:members.profile.usage.title")}</CardTitle>
          <CardDescription>
            <TurboLink href={activityHref} className="hover:underline">
              {t("organization:members.profile.usage.openActivity")}
            </TurboLink>
          </CardDescription>
        </div>
        <Select
          items={periods}
          value={days}
          onValueChange={(value) =>
            onDays(MEMBER_PROFILE_DAYS.find((item) => item === value) ?? "30")
          }
        >
          <SelectTrigger
            className="w-40"
            aria-label={t("organization:members.figures.periodLabel")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {periods.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {cards.map((card) => (
            <div key={card.label} className="rounded-lg border p-4">
              <div className="text-muted-foreground text-sm">{card.label}</div>
              <div className="text-xl font-semibold tabular-nums">
                {card.value}
              </div>
            </div>
          ))}
        </div>
        <ChartContainer config={chartConfig} className="h-56 w-full">
          <BarChart
            accessibilityLayer
            data={data.activity.byDay.map((day) => ({
              day: day.day,
              spend: day.spend / MICRO_SAR,
            }))}
          >
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="day"
              tickLine={false}
              axisLine={false}
              minTickGap={24}
              tickFormatter={(value: string) =>
                dayLabel.format(new Date(value))
              }
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={64}
              // small amounts keep two significant digits instead of being cut off
              tickFormatter={(value: number) =>
                new Intl.NumberFormat(i18n.language, {
                  maximumSignificantDigits: 2,
                }).format(value)
              }
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(value) =>
                    dayLabel.format(new Date(String(value)))
                  }
                  formatter={(value) => money(Number(value) * MICRO_SAR)}
                />
              }
            />
            <Bar dataKey="spend" fill="var(--color-spend)" radius={4} />
          </BarChart>
        </ChartContainer>
        <div className="space-y-2">
          <h3 className="text-sm font-medium">
            {t("organization:members.profile.usage.topModels")}
          </h3>
          {topModels.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("organization:members.profile.usage.noModels")}
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {topModels.map((model) => (
                <li
                  key={`${model.provider}/${model.model}`}
                  className="flex justify-between gap-4 px-4 py-2 text-sm"
                >
                  <span className="font-mono text-xs">
                    {model.provider}/{model.model}
                  </span>
                  <span className="tabular-nums">{money(model.spend)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
};
