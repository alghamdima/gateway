const ADMIN_PREFIX = "/admin";
const AUTH_PREFIX = "/auth";
const BLOG_PREFIX = "/blog";
const DASHBOARD_PREFIX = "/dashboard";
const LEGAL_PREFIX = "/legal";

const API_PREFIX = "/api";

const pathsConfig = {
  index: "/",
  admin: {
    index: ADMIN_PREFIX,
    users: {
      index: `${ADMIN_PREFIX}/users`,
      user: (id: string) => `${ADMIN_PREFIX}/users/${id}`,
    },
    organizations: {
      index: `${ADMIN_PREFIX}/organizations`,
      organization: (slug: string) => `${ADMIN_PREFIX}/organizations/${slug}`,
    },
    customers: {
      index: `${ADMIN_PREFIX}/customers`,
    },
    pricing: {
      index: `${ADMIN_PREFIX}/pricing`,
    },
    keySettings: {
      index: `${ADMIN_PREFIX}/key-settings`,
    },
    notificationDefaults: {
      index: `${ADMIN_PREFIX}/notification-defaults`,
    },
    accountSettings: {
      index: `${ADMIN_PREFIX}/account-settings`,
    },
    catalog: {
      index: `${ADMIN_PREFIX}/catalog`,
      /** A model id carries a slash, so it is a query parameter. */
      model: (id: string) =>
        `${ADMIN_PREFIX}/catalog/model?id=${encodeURIComponent(id)}`,
    },
    catalogSettings: {
      index: `${ADMIN_PREFIX}/catalog-settings`,
    },
    catalogApps: {
      index: `${ADMIN_PREFIX}/catalog-apps`,
    },
    plans: {
      index: `${ADMIN_PREFIX}/plans`,
    },
    appearance: {
      index: `${ADMIN_PREFIX}/appearance`,
    },
    siteSettings: {
      index: `${ADMIN_PREFIX}/site-settings`,
    },
    contactRequests: {
      index: `${ADMIN_PREFIX}/contact-requests`,
      request: (id: number | string) =>
        `${ADMIN_PREFIX}/contact-requests/${id}`,
    },
    modelPrices: {
      index: `${ADMIN_PREFIX}/model-prices`,
    },
    payments: {
      index: `${ADMIN_PREFIX}/payments`,
    },
    promoCodes: {
      index: `${ADMIN_PREFIX}/promo-codes`,
      new: `${ADMIN_PREFIX}/promo-codes/new`,
      code: (id: string) => `${ADMIN_PREFIX}/promo-codes/${id}`,
    },
    providers: {
      index: `${ADMIN_PREFIX}/providers`,
      /** A provider's name is lowercase letters, digits, - and _. */
      provider: (name: string) =>
        `${ADMIN_PREFIX}/providers/${encodeURIComponent(name)}`,
    },
    audit: {
      index: `${ADMIN_PREFIX}/audit`,
    },
    requests: {
      index: `${ADMIN_PREFIX}/requests`,
    },
    reconciliation: {
      index: `${ADMIN_PREFIX}/reconciliation`,
    },
  },
  marketing: {
    pricing: "/pricing",
    contact: "/contact",
    models: {
      index: "/models",
      // a model id is provider/name; each part is encoded on its own
      model: (id: string) =>
        `/models/${id.split("/").map(encodeURIComponent).join("/")}`,
    },
    providers: {
      index: "/providers",
      provider: (id: string) => `/providers/${encodeURIComponent(id)}`,
    },
    blog: {
      index: BLOG_PREFIX,
      post: (slug: string) => `${BLOG_PREFIX}/${slug}`,
    },
    legal: (slug: string) => `${LEGAL_PREFIX}/${slug}`,
  },
  auth: {
    login: `${AUTH_PREFIX}/login`,
    register: `${AUTH_PREFIX}/register`,
    join: `${AUTH_PREFIX}/join`,
    forgotPassword: `${AUTH_PREFIX}/password/forgot`,
    updatePassword: `${AUTH_PREFIX}/password/update`,
    error: `${AUTH_PREFIX}/error`,
  },
  onboarding: "/onboarding",
  dashboard: {
    user: {
      index: DASHBOARD_PREFIX,
      settings: {
        index: `${DASHBOARD_PREFIX}/settings`,
        security: `${DASHBOARD_PREFIX}/settings/security`,
      },
    },
    organization: (slug: string) => ({
      index: `${DASHBOARD_PREFIX}/${slug}`,
      settings: {
        index: `${DASHBOARD_PREFIX}/${slug}/settings`,
      },
      members: `${DASHBOARD_PREFIX}/${slug}/members`,
      /** A member's profile (SPEC ORG-07). */
      member: (userId: string) =>
        `${DASHBOARD_PREFIX}/${slug}/members/${encodeURIComponent(userId)}`,
      keys: `${DASHBOARD_PREFIX}/${slug}/keys`,
      key: (id: string) => `${DASHBOARD_PREFIX}/${slug}/keys/${id}`,
      /** KEYS-07: owners and admins. */
      managementKeys: `${DASHBOARD_PREFIX}/${slug}/management-keys`,
      /** Owners and admins (ORG-09). */
      notifications: `${DASHBOARD_PREFIX}/${slug}/notifications`,
      workspaces: `${DASHBOARD_PREFIX}/${slug}/workspaces`,
      workspace: (id: string) => `${DASHBOARD_PREFIX}/${slug}/workspaces/${id}`,
      /** A workspace's access policies: owners and admins. */
      guardrails: (id: string) =>
        `${DASHBOARD_PREFIX}/${slug}/workspaces/${id}/guardrails`,
      credits: `${DASHBOARD_PREFIX}/${slug}/credits`,
      activity: `${DASHBOARD_PREFIX}/${slug}/activity`,
      dataPolicy: `${DASHBOARD_PREFIX}/${slug}/data-policy`,
    }),
  },
} as const;

export {
  pathsConfig,
  DASHBOARD_PREFIX,
  ADMIN_PREFIX,
  BLOG_PREFIX,
  AUTH_PREFIX,
  API_PREFIX,
  LEGAL_PREFIX,
};
