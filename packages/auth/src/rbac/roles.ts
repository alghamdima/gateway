import {
  adminAc,
  memberAc,
  ownerAc,
} from "better-auth/plugins/organization/access";

import { ac } from "./permissions";

/**
 * The two customer roles (SPEC B2, ORG-02), with the owner as an admin who
 * cannot be removed. A member makes and manages keys, but only their own and
 * only in the workspaces they belong to, and sees only their own activity:
 * the API narrows each of those to the caller (modules/keys, modules/activity,
 * modules/workspaces). Billing, settings and members are the admins'.
 */
const member = ac.newRole({
  apiKey: ["create", "read", "update", "delete"],
  workspace: ["read"],
  ...memberAc.statements,
});

const admin = ac.newRole({
  billing: ["create", "read"],
  apiKey: ["create", "read", "update", "delete"],
  workspace: ["create", "read", "update", "delete"],
  ...adminAc.statements,
});

const owner = ac.newRole({
  billing: ["create", "read", "update", "delete"],
  apiKey: ["create", "read", "update", "delete"],
  workspace: ["create", "read", "update", "delete"],
  ...ownerAc.statements,
});

export const roles = {
  member,
  admin,
  owner,
} as const;
