import { formatMicroSar } from "@workspace/shared/utils";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@workspace/ui-web/accordion";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";
import {
  Section,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";
import { PlanComparison } from "~/modules/marketing/pricing/comparison";
import { comparisonRows } from "~/modules/marketing/pricing/rows";

import type {
  CellText,
  PlanComparison as PlanComparisonData,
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
  readonly data: PlanComparisonData;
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
          <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:justify-center">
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

        <PlanComparison
          featured={FEATURED}
          featureLabel={t("pricing.table.feature")}
          plans={data.plans.map((plan) => ({
            id: plan.id,
            name: plan.name,
            note: PAY_AS_YOU_GO.has(plan.id)
              ? t("pricing.plan.payAsYouGo")
              : "",
            cta: { href: CTA[plan.id].href, label: t(CTA[plan.id].label) },
          }))}
          rows={rows.map((row) => ({
            key: row.key,
            label: t(`pricing.row.${row.key}`),
            ...(row.link
              ? {
                  link: {
                    href: LINKS[row.link],
                    label: t(`pricing.link.${row.link}`),
                  },
                }
              : {}),
            cells: Object.fromEntries(
              Object.entries(row.cells).map(([id, cell]) => [
                id,
                cell.kind === "text"
                  ? { kind: "text" as const, text: say(cell.text) }
                  : cell,
              ]),
            ),
          }))}
        />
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
