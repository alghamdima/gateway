import { and, eq } from "@workspace/db";
import { customer } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import type { InsertCustomer } from "@workspace/db/schema";

export const getCustomersByReferenceId = async (
  referenceId: string,
  options?: { provider?: string },
) =>
  db
    .select()
    .from(customer)
    .where(
      and(
        options?.provider ? eq(customer.provider, options.provider) : undefined,
        eq(customer.referenceId, referenceId),
      ),
    );

export const updateCustomer = (id: string, data: Partial<InsertCustomer>) => {
  return db.update(customer).set(data).where(eq(customer.id, id));
};

export const upsertCustomer = (data: InsertCustomer) => {
  return db
    .insert(customer)
    .values(data)
    .onConflictDoUpdate({
      target: [customer.externalId, customer.provider],
      set: data,
    })
    .returning();
};
