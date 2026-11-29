import { formatMicroSar } from "@workspace/shared/utils";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@workspace/ui-web/accordion";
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

/** Where each plan's button goes: sign up for the self-serve plans, talk to us for Enterprise. */
const CTA = {
  free: { href: pathsConfig.auth.register, label: "pricing.cta.free" },
  standard: { href: pathsConfig.auth.register, label: "pricing.cta.standard" },
  business: { href: pathsConfig.auth.register, label: "pricing.cta.business" },
  enterprise: {
    href: pathsConfig.marketing.contact,
    label: "pricing.cta.enterprise",
  },
} as const;

/** The plans that pay as they go, as the column headers say. */
const PAY_AS_YOU_GO = new Set(["standard", "business"]);

/** The column OpenRouter's page draws attention to. */
const FEATURED = "standard";

const LINKS = {
  models: pathsConfig.marketing.models.index,
  providers: pathsConfig.marketing.providers.index,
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
  const rows = comparisonRows(data);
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
          <p className="text-primary text-xs font-semibold tracking-[0.2em] uppercase">
            {t("pricing.eyebrow")}
          </p>
          <SectionTitle as="h1">{t("pricing.title")}</SectionTitle>
          <SectionDescription>{t("pricing.description")}</SectionDescription>
          <div className="flex flex-wrap justify-center gap-3">
            <TurboLink
              href={pathsConfig.auth.register}
              className={buttonVariants()}
            >
              {t("pricing.cta.standard")}
            </TurboLink>
            <TurboLink
              href={pathsConfig.marketing.contact}
              className={buttonVariants({ variant: "outline" })}
            >
              {t("pricing.cta.sales")}
            </TurboLink>
          </div>
        </SectionHeader>

        <div className="bg-card w-full max-w-6xl overflow-x-auto rounded-xl border">
          <Table className="min-w-[52rem] table-fixed">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="bg-card sticky left-0 z-10 w-[22%]">
                  <span className="sr-only">{t("pricing.table.feature")}</span>
                </TableHead>
                {data.plans.map((plan) => (
                  <TableHead
                    key={plan.id}
                    className={`h-auto py-5 text-center align-top ${plan.id === FEATURED ? "bg-muted/50" : ""}`}
                  >
                    <div className="flex flex-col items-center gap-1">
                      <span
                        className={`text-base font-semibold ${plan.id === FEATURED ? "text-primary" : ""}`}
                      >
                        {plan.name}
                      </span>
                      <span className="text-muted-foreground min-h-5 text-xs font-normal">
                        {PAY_AS_YOU_GO.has(plan.id)
                          ? t("pricing.plan.payAsYouGo")
                          : ""}
                      </span>
                      <TurboLink
                        href={CTA[plan.id].href}
                        className={`${buttonVariants({
                          variant: plan.id === FEATURED ? "default" : "outline",
                          size: "sm",
                        })} mt-2 w-full max-w-44`}
                      >
                        {t(CTA[plan.id].label)}
                      </TurboLink>
                    </div>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.key} className="hover:bg-transparent">
                  <TableCell className="bg-card sticky left-0 z-10 text-end font-medium whitespace-normal">
                    <span className="block">{t(`pricing.row.${row.key}`)}</span>
                    {row.link && (
                      <TurboLink
                        href={LINKS[row.link]}
                        className="text-muted-foreground text-xs underline underline-offset-2"
                      >
                        {t(`pricing.link.${row.link}`)} →
                      </TurboLink>
                    )}
                  </TableCell>
                  {data.plans.map((plan) => (
                    <TableCell
                      key={plan.id}
                      className={`text-center whitespace-normal ${plan.id === FEATURED ? "bg-muted/50" : ""}`}
                    >
                      <CellValue cell={row.cells[plan.id]} say={say} />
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
  say,
}: {
  readonly cell: Cell;
  readonly say: (value: CellText) => string;
}) => {
  switch (cell.kind) {
    case "yes":
      return (
        <Icons.Check
          className="mx-auto size-4 text-green-600 dark:text-green-400"
          aria-label="✓"
        />
      );
    case "no":
      return (
        <Icons.Minus
          className="text-muted-foreground mx-auto size-4"
          aria-label="—"
        />
      );
    case "text":
      return <span className="text-sm">{say(cell.text)}</span>;
  }
};
