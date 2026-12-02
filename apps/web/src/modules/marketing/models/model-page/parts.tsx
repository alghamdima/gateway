"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui-web/tabs";

import { useCopy } from "~/modules/common/hooks/use-copy";

/** Copies a text, showing a tick for a moment. */
export const CopyButton = ({
  text,
  label,
}: {
  readonly text: string;
  readonly label: string;
}) => {
  const { copied, copy } = useCopy();
  return (
    <Button
      variant="outline"
      size="icon"
      className="size-8"
      aria-label={label}
      onClick={() => void copy(text)}
    >
      {copied ? (
        <Icons.Check className="size-4" />
      ) : (
        <Icons.Copy className="size-4" />
      )}
    </Button>
  );
};

/**
 * The bar that stays under the site's header while reading: the model's name, and
 * a menu of the page's sections that scrolls to the one chosen, as OpenRouter's.
 */
export const SectionNav = ({
  name,
  sections,
}: {
  readonly name: string;
  readonly sections: readonly { id: string; label: string }[];
}) => {
  const { t } = useTranslation("marketing");
  const items = sections.map((s) => ({ value: s.id, label: s.label }));
  return (
    <div className="bg-background/95 supports-backdrop-filter:bg-background/80 sticky top-[calc(var(--banner-height,0px)+4rem)] z-20 -mx-4 flex items-center gap-3 border-b px-4 py-2 backdrop-blur">
      <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
      <Select
        items={items}
        value={null}
        onValueChange={(value) => {
          if (value)
            document
              .getElementById(String(value))
              ?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
      >
        <SelectTrigger
          className="h-9 w-44"
          aria-label={t("models.page.jumpTo")}
        >
          <SelectValue placeholder={t("models.page.jumpTo")} />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
};

/** The first request in Python, TypeScript and cURL, each copyable. */
export const CodeTabs = ({
  snippets,
}: {
  readonly snippets: readonly { id: string; label: string; code: string }[];
}) => {
  const { t } = useTranslation("marketing");
  const [current, setCurrent] = useState(snippets[0]?.id ?? "");
  return (
    <Tabs value={current} onValueChange={(value) => setCurrent(String(value))}>
      <div className="flex items-center justify-between gap-2">
        <TabsList>
          {snippets.map((s) => (
            <TabsTrigger key={s.id} value={s.id}>
              {s.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <CopyButton
          text={snippets.find((s) => s.id === current)?.code ?? ""}
          label={t("models.page.copyCode")}
        />
      </div>
      {snippets.map((s) => (
        <TabsContent key={s.id} value={s.id}>
          <pre
            dir="ltr"
            className="bg-muted overflow-x-auto rounded-lg p-4 text-sm"
          >
            <code>{s.code}</code>
          </pre>
        </TabsContent>
      ))}
    </Tabs>
  );
};
