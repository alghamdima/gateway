import { formatMicroSar } from "@workspace/shared/utils";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@workspace/ui-web/accordion";
import { Badge } from "@workspace/ui-web/badge";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";
import {
  Section,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";
import { comparisonRows } from "~/modules/marketing/pricing/rows";

import type {
  Cell,
  CellText,
  PlanComparison,
} from "~/modules/marketing/pricing/rows";

/** Where each plan's button goes: sign up for the self-serve plans, talk to us for the rest. */
const CTA = {
  free: { href: pathsConfig.auth.register, label: "pricing.cta.free" },
  standard: { href: pathsConfig.auth.register, label: "pricing.cta.standard" },
  business: {
    href: pathsConfig.marketing.contact,
    label: "pricing.cta.business",
  },
  enterprise: {
    href: pathsConfig.marketing.contact,
    label: "pricing.cta.enterprise",
  },
} as const;

const QUESTIONS = [
  "charged",
  "fee",
  "failed",
  "balance",
  "expiry",
  "refund",
  "storage",
  "workspaces",
  "change",
] as const;

/**
 * The plans side by side, as OpenRouter's pricing page (PLANS-07; owner,
 * 2026-11-29): a column per plan, the comparison table and the questions.
 * Every value is read from what staff set; what is not built yet says so.
 */
export const PricingPage = async ({
  data,
}: {
  readonly data: PlanComparison;
}) => {
  const { t, i18n } = await getTranslation({ ns: "marketing" });
  const locale = i18n.language;
  const percent = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 2,
  }).format(data.fee.bps / 100);
  const minimum = formatMicroSar(data.fee.minMicroSar, locale);
  const rows = comparisonRows(data, (fee) =>
    t("pricing.feeLine", {
      percent: new Intl.NumberFormat(locale, {
        maximumFractionDigits: 2,
      }).format(fee.bps / 100),
      minimum: formatMicroSar(fee.minMicroSar, locale),
    }),
  );
  const say = (value: CellText) => t(`pricing.cell.${value.key}`, value.params);
  const { refundWindowHours, creditExpiryDays } = data.creditTerms;
  const answer = (question: (typeof QUESTIONS)[number]) => {
    switch (question) {
      case "fee":
        return t("pricing.faq.fee.answer", { percent, minimum });
      case "expiry":
        return creditExpiryDays === null
          ? t("pricing.faq.expiry.never")
          : t("pricing.faq.expiry.answer", { count: creditExpiryDays });
      case "refund":
        return refundWindowHours === 0
          ? t("pricing.faq.refund.off")
          : t("pricing.faq.refund.answer", { count: refundWindowHours });
      default:
        return t(`pricing.faq.${question}.answer`);
    }
  };

  return (
    <>
      <Section id="pricing">
        <SectionHeader>
          <SectionTitle as="h1">{t("pricing.title")}</SectionTitle>
          <SectionDescription>{t("pricing.description")}</SectionDescription>
        </SectionHeader>

        <ul className="grid w-full max-w-6xl gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {data.plans.map((plan) => (
            <li
              key={plan.id}
              className="bg-card flex flex-col gap-4 rounded-xl border p-6"
            >
              <div className="space-y-1">
                <h2 className="text-xl font-semibold tracking-tight">
                  {plan.name}
                </h2>
                <p className="text-muted-foreground text-sm">
                  {plan.id === "free"
                    ? t("pricing.plan.free")
                    : plan.id === "enterprise"
                      ? t("pricing.plan.enterprise")
                      : t("pricing.plan.payAsYouGo", { percent })}
                </p>
              </div>
              <p className="text-muted-foreground grow text-sm text-pretty">
                {plan.description}
              </p>
              <TurboLink
                href={CTA[plan.id].href}
                className={buttonVariants({
                  variant: plan.id === "standard" ? "default" : "outline",
                })}
              >
                {t(CTA[plan.id].label)}
              </TurboLink>
            </li>
          ))}
        </ul>

        <div className="w-full max-w-6xl overflow-x-auto rounded-xl border">
          <Table className="min-w-[44rem]">
            <TableHeader>
              <TableRow>
                <TableHead className="bg-card sticky left-0 w-1/4">
                  <span className="sr-only">{t("pricing.table.feature")}</span>
                </TableHead>
                {data.plans.map((plan) => (
                  <TableHead key={plan.id} className="font-semibold">
                    {plan.name}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.key}>
                  <TableCell className="bg-card sticky left-0 font-medium whitespace-normal">
                    {t(`pricing.row.${row.key}`)}
                  </TableCell>
                  {data.plans.map((plan) => (
                    <TableCell key={plan.id} className="whitespace-normal">
                      <CellValue
                        cell={row.cells[plan.id]}
                        soon={t("pricing.soon")}
                        say={say}
                      />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <p className="text-muted-foreground max-w-3xl text-center text-sm text-pretty">
          {t("pricing.table.note")}
        </p>
      </Section>

      <Section id="pricing-faq" className="lg:flex-row lg:items-start">
        <SectionHeader className="grow basis-0 lg:items-start">
          <SectionTitle className="lg:text-left">
            {t("pricing.faq.title")}
          </SectionTitle>
          <TurboLink
            href={pathsConfig.marketing.contact}
            className={buttonVariants({ variant: "outline" })}
          >
            {t("pricing.cta.enterprise")}
            <Icons.ArrowRight className="ml-1 size-4 rtl:rotate-180" />
          </TurboLink>
        </SectionHeader>
        <Accordion multiple className="grow basis-0">
          {QUESTIONS.map((question) => (
            <AccordionItem key={question} value={question}>
              <AccordionTrigger className="text-base">
                {t(`pricing.faq.${question}.question`)}
              </AccordionTrigger>
              <AccordionContent className="text-base">
                {answer(question)}
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </Section>
    </>
  );
};

const CellValue = ({
  cell,
  soon,
  say,
}: {
  readonly cell: Cell;
  readonly soon: string;
  readonly say: (value: CellText) => string;
}) => {
  switch (cell.kind) {
    case "yes":
      return (
        <Icons.Check
          className="size-4 text-green-600 dark:text-green-400"
          aria-label="✓"
        />
      );
    case "no":
      return (
        <Icons.Minus className="text-muted-foreground size-4" aria-label="—" />
      );
    case "text":
      return <span>{say(cell.text)}</span>;
    case "soon":
      return (
        <span className="flex flex-wrap items-center gap-1.5">
          {cell.text && (
            <span className="text-muted-foreground">{say(cell.text)}</span>
          )}
          <Badge variant="outline">{soon}</Badge>
        </span>
      );
  }
};
