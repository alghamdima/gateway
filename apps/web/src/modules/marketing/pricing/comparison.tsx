"use client";

import { useState } from "react";

import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { TurboLink } from "~/modules/common/turbo-link";

/** A plan's column head, its words already translated on the server. */
export interface ComparisonPlan {
  id: string;
  name: string;
  /** "Pay-as-you-go", or empty for the plans that are not. */
  note: string;
  cta: { href: string; label: string };
}

/** A cell: included, not included, or a value to read. */
export type ComparisonCell =
  | { kind: "yes" }
  | { kind: "no" }
  | { kind: "text"; text: string };

export interface ComparisonRow {
  key: string;
  label: string;
  link?: { href: string; label: string };
  cells: Record<string, ComparisonCell>;
}

/**
 * The plans side by side, as OpenRouter's pricing page (owner, 2026-11-29):
 * on a wide screen a table with every plan's column and its button on top; on
 * a phone a tab per plan and a two-column table for the plan picked, so
 * nothing is cut off or squeezed. The featured plan's column stands out.
 */
export const PlanComparison = ({
  plans,
  rows,
  featured,
  featureLabel,
}: {
  readonly plans: ComparisonPlan[];
  readonly rows: ComparisonRow[];
  readonly featured: string;
  readonly featureLabel: string;
}) => {
  const [picked, setPicked] = useState(featured);
  const plan = plans.find((item) => item.id === picked) ?? plans[0];

  return (
    <div className="w-full max-w-6xl">
      {/* phone: one plan at a time */}
      <div className="flex flex-col gap-4 md:hidden">
        <div
          role="tablist"
          aria-label={featureLabel}
          className="bg-muted grid grid-cols-4 gap-1 rounded-lg border p-1"
        >
          {plans.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === picked}
              onClick={() => setPicked(item.id)}
              className={cn(
                "rounded-md px-1 py-2.5 text-sm transition-colors",
                item.id === picked
                  ? "bg-background text-primary font-medium shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {item.name}
            </button>
          ))}
        </div>
        {plan && (
          <div
            role="tabpanel"
            className="bg-card overflow-hidden rounded-xl border"
          >
            <div className="grid grid-cols-2 items-center border-b">
              <span className="text-muted-foreground px-4 py-3 text-sm">
                {featureLabel}
              </span>
              <span className="flex flex-col items-center px-4 py-3 text-center">
                <span
                  className={cn(
                    "font-medium",
                    plan.id === featured && "text-primary",
                  )}
                >
                  {plan.name}
                </span>
                {plan.note && (
                  <span className="text-muted-foreground text-xs">
                    {plan.note}
                  </span>
                )}
              </span>
            </div>
            {rows.map((row) => (
              <div
                key={row.key}
                className="grid grid-cols-2 items-center border-b last:border-b-0"
              >
                <div className="flex flex-col gap-1 px-4 py-3">
                  <span className="text-sm">{row.label}</span>
                  {row.link && <RowLink link={row.link} />}
                </div>
                <div
                  className={cn(
                    "flex h-full items-center justify-center px-4 py-3 text-center",
                    plan.id === featured && "bg-muted/50",
                  )}
                >
                  <CellValue cell={row.cells[plan.id]} />
                </div>
              </div>
            ))}
            <div className="border-t p-4">
              <TurboLink
                href={plan.cta.href}
                className={cn(
                  buttonVariants({
                    variant: plan.id === featured ? "default" : "outline",
                  }),
                  "w-full",
                )}
              >
                {plan.cta.label}
              </TurboLink>
            </div>
          </div>
        )}
      </div>

      {/* wide screen: every plan side by side */}
      <div className="bg-card hidden overflow-hidden rounded-xl border md:block">
        <table className="w-full table-fixed border-collapse text-sm">
          <thead>
            <tr className="border-b">
              <th scope="col" className="w-[22%]" aria-label={featureLabel}>
                <span className="sr-only">{featureLabel}</span>
              </th>
              {plans.map((item) => (
                <th
                  key={item.id}
                  scope="col"
                  aria-labelledby={`plan-column-${item.id}`}
                  className={cn(
                    "px-3 py-5 align-top font-normal",
                    item.id === featured && "bg-muted/50",
                  )}
                >
                  <div className="flex flex-col items-center gap-1">
                    <span
                      id={`plan-column-${item.id}`}
                      className={cn(
                        "text-base font-semibold",
                        item.id === featured && "text-primary",
                      )}
                    >
                      {item.name}
                    </span>
                    <span className="text-muted-foreground min-h-4 text-xs">
                      {item.note}
                    </span>
                    <TurboLink
                      href={item.cta.href}
                      className={cn(
                        buttonVariants({
                          variant: item.id === featured ? "default" : "outline",
                          size: "sm",
                        }),
                        "mt-2 w-full max-w-44",
                      )}
                    >
                      {item.cta.label}
                    </TurboLink>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-b last:border-b-0">
                <th
                  scope="row"
                  className="px-4 py-3 text-end align-middle font-medium"
                >
                  <span className="block">{row.label}</span>
                  {row.link && <RowLink link={row.link} />}
                </th>
                {plans.map((item) => (
                  <td
                    key={item.id}
                    className={cn(
                      "px-3 py-3 text-center align-middle",
                      item.id === featured && "bg-muted/50",
                    )}
                  >
                    <CellValue cell={row.cells[item.id]} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

const RowLink = ({
  link,
}: {
  readonly link: { href: string; label: string };
}) => (
  <TurboLink
    href={link.href}
    className="text-muted-foreground hover:text-foreground text-xs underline underline-offset-2"
  >
    {link.label} →
  </TurboLink>
);

const CellValue = ({ cell }: { readonly cell: ComparisonCell | undefined }) => {
  switch (cell?.kind) {
    case "yes":
      return (
        <Icons.Check
          className="mx-auto size-4 text-green-600 dark:text-green-400"
          aria-label="✓"
        />
      );
    case "text":
      return <span className="text-sm">{cell.text}</span>;
    default:
      return (
        <Icons.Minus
          className="text-muted-foreground mx-auto size-4"
          aria-label="—"
        />
      );
  }
};
