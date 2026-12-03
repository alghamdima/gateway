export interface CommonEmailProps {
  readonly locale?: string;
}

const AuthEmailTemplate = {
  RESET_PASSWORD: "reset-password",
  MAGIC_LINK: "magic-link",
  SIGN_IN_OTP: "sign-in-otp",
  CONFIRM_EMAIL: "confirm-email",
  DELETE_ACCOUNT: "delete-account",
  CHANGE_EMAIL: "change-email",
  ORGANIZATION_INVITATION: "organization-invitation",
} as const;

type AuthEmailTemplate =
  (typeof AuthEmailTemplate)[keyof typeof AuthEmailTemplate];

type AuthEmailVariables = Record<
  Exclude<
    AuthEmailTemplate,
    | typeof AuthEmailTemplate.ORGANIZATION_INVITATION
    | typeof AuthEmailTemplate.SIGN_IN_OTP
  >,
  { url: string }
> & {
  [AuthEmailTemplate.SIGN_IN_OTP]: { url: string; otp: string };
  [AuthEmailTemplate.CHANGE_EMAIL]: {
    url: string;
    newEmail: string;
  };
  [AuthEmailTemplate.ORGANIZATION_INVITATION]: {
    url: string;
    inviter: string;
    organization: string;
  };
};

export const EmailTemplate = {
  ...AuthEmailTemplate,
  CONTACT_FORM: "contact-form",
  RECONCILIATION_ALERT: "reconciliation-alert",
  LOW_BALANCE: "low-balance",
  MODEL_DEPRECATION: "model-deprecation",
  PRICE_DROPS: "price-drops",
  NEW_MODELS: "new-models",
  SPEND_LIMIT: "spend-limit",
  PROVIDER_ALERT: "provider-alert",
  PROVIDER_PRICE_CHANGES: "provider-price-changes",
} as const;

export type EmailTemplate = (typeof EmailTemplate)[keyof typeof EmailTemplate];

export type EmailVariables = AuthEmailVariables & {
  [EmailTemplate.CONTACT_FORM]: {
    topic: string;
    name: string;
    email: string;
    company?: string;
    message: string;
  };
  [EmailTemplate.RECONCILIATION_ALERT]: {
    url: string;
    /** The UTC day checked, YYYY-MM-DD. */
    period: string;
    status: "mismatch" | "error";
    organizations: number;
    reapedHolds: number;
    unattributed: number;
    /** Charges above their hold. */
    overHold: number;
  };
  [EmailTemplate.LOW_BALANCE]: {
    url: string;
    organization: string;
    /** Formatted amounts, e.g. "$1.20". */
    available: string;
    threshold: string;
  };
  [EmailTemplate.MODEL_DEPRECATION]: {
    url: string;
    organization: string;
    /** The model as customers name it, and as it is shown. */
    modelId: string;
    modelName: string;
    /** The day it is scheduled to be retired, written out. */
    retiresOn: string;
    /** What to move to; null when none is named. */
    replacementId: string | null;
    replacementUrl: string | null;
  };
  [EmailTemplate.PRICE_DROPS]: {
    url: string;
    organization: string;
    /** The busiest endpoints first, each with its old and new price per million tokens. */
    drops: {
      model: string;
      provider: string;
      input: { before: string; after: string } | null;
      output: { before: string; after: string } | null;
    }[];
    /** The rest, by name on one line. */
    others: string[];
  };
  [EmailTemplate.SPEND_LIMIT]: {
    url: string;
    organization: string;
    /** What has the limit: a workspace's budget, a member's budget, or a key's own limit. */
    kind: "workspace" | "member" | "key";
    /** The workspace's, member's or key's name. */
    subject: string;
    /** The share of the limit reached, in percent. */
    share: number;
    /** Formatted amounts. */
    spent: string;
    limit: string;
    window: "daily" | "weekly" | "monthly" | "lifetime";
  };
  [EmailTemplate.PROVIDER_ALERT]: {
    url: string;
    /** One line per thing that needs staff: a limit nearly used up, a refusal of our account. */
    lines: string[];
  };
  [EmailTemplate.PROVIDER_PRICE_CHANGES]: {
    url: string;
    /** One line per model whose price followed its provider: what changed, from what to what. */
    lines: string[];
  };
  [EmailTemplate.NEW_MODELS]: {
    url: string;
    organization: string;
    models: { id: string; name: string; url: string }[];
  };
};
