import { ConsentBanner, ConsentDialog, ConsentRoot } from "@c15t/nextjs";
import { resolveConsent } from "@c15t/nextjs/server";

interface ConsentProviderProps {
  readonly children: React.ReactNode;
  readonly locale: string;
}

export const ConsentProvider = async ({
  children,
  locale,
}: ConsentProviderProps) => {
  return (
    <ConsentRoot
      state={resolveConsent({ language: locale })}
      options={{
        i18n: {
          locale,
          detectBrowserLanguage: false,
        },
        streamBanner: false,
      }}
    >
      {children}
      {/* opposite the sign-in form and the dashboard's menu, which it covered at the left; a set
          position is not mirrored, so a right-to-left language needs bottom-left here */}
      <ConsentBanner
        hideBranding
        position="bottom-right"
        legalLinks={["privacyPolicy", "cookiePolicy"]}
        layout={["customize", ["reject", "accept"]]}
      />
      <ConsentDialog
        hideBranding
        legalLinks={["privacyPolicy", "cookiePolicy"]}
      />
    </ConsentRoot>
  );
};
