import { NuqsAdapter } from "nuqs/adapters/next/app";

import { I18nProvider, loadLocaleResources } from "@workspace/i18n";

import { appConfig } from "~/config/app";
import { QueryClientProvider } from "~/lib/query/client";

import { AnalyticsProvider } from "./analytics";
import { ConsentProvider } from "./consent";
import { MonitoringProvider } from "./monitoring";
import { MotionProvider } from "./motion";
import { ThemeProvider } from "./theme";

import type { Appearance } from "~/lib/appearance";

interface ProvidersProps {
  readonly children: React.ReactNode;
  readonly locale: string;
  readonly defaultMode: Appearance["defaultMode"];
}

export const Providers = async ({
  children,
  locale,
  defaultMode,
}: ProvidersProps) => {
  const resources = await loadLocaleResources(locale);

  return (
    <ConsentProvider locale={locale}>
      <I18nProvider
        locale={locale}
        defaultLocale={appConfig.locale}
        resources={resources}
      >
        <QueryClientProvider>
          <NuqsAdapter>
            <AnalyticsProvider>
              <MonitoringProvider>
                <ThemeProvider defaultMode={defaultMode}>
                  <MotionProvider>{children}</MotionProvider>
                </ThemeProvider>
              </MonitoringProvider>
            </AnalyticsProvider>
          </NuqsAdapter>
        </QueryClientProvider>
      </I18nProvider>
    </ConsentProvider>
  );
};
