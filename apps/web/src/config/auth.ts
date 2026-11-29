import { SocialProvider, authConfigSchema } from "@workspace/auth";

import env from "../../env.config";

import type { AuthConfig } from "@workspace/auth";

const SOCIAL_PROVIDERS: readonly string[] = Object.values(SocialProvider);

/** Only the providers configured on the server: a button for any other would fail. */
const oAuth = env.NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS.split(",")
  .map((provider) => provider.trim().toLowerCase())
  .filter((provider) => SOCIAL_PROVIDERS.includes(provider));

export const authConfig = authConfigSchema.parse({
  providers: {
    password: env.NEXT_PUBLIC_AUTH_PASSWORD,
    magicLink: env.NEXT_PUBLIC_AUTH_MAGIC_LINK,
    emailOtp: env.NEXT_PUBLIC_AUTH_EMAIL_OTP,
    passkey: env.NEXT_PUBLIC_AUTH_PASSKEY,
    anonymous: env.NEXT_PUBLIC_AUTH_ANONYMOUS,
    oAuth,
  },
}) satisfies AuthConfig;
