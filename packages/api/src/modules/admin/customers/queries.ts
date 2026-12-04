import dayjs from "dayjs";

import {
  and,
  between,
  count,
  eq,
  getOrderByFromSort,
  ilike,
  inArray,
  or,
  sql,
} from "@workspace/db";
import { customer, organization, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import type { GetCustomersInput } from "../../../schema";

export const getCustomersCount = async () =>
  db
    .select({ count: count() })
    .from(customer)
    .then((res) => res[0]?.count ?? 0);

export const getCustomers = async (input: GetCustomersInput) => {
  const offset = (input.page - 1) * input.perPage;

  const where = and(
    input.q
      ? or(
          ilike(user.name, `%${input.q}%`),
          ilike(organization.name, `%${input.q}%`),
        )
      : undefined,
    input.provider ? inArray(customer.provider, input.provider) : undefined,
    input.createdAt
      ? between(
          customer.createdAt,
          dayjs(input.createdAt[0]).startOf("day").toDate(),
          dayjs(input.createdAt[1]).endOf("day").toDate(),
        )
      : undefined,
  );

  const orderBy = input.sort
    ? input.sort.flatMap((s) => {
        const field = s.id.split(/[_.]/).pop() ?? s.id;
        if (field === "name") {
          return [
            s.desc
              ? sql`COALESCE(${user.name}, ${organization.name}) DESC`
              : sql`COALESCE(${user.name}, ${organization.name}) ASC`,
          ];
        }
        return getOrderByFromSort({ sort: [s], defaultSchema: customer });
      })
    : [sql`COALESCE(${user.name}, ${organization.name}) ASC`];

  return db.transaction(async (tx) => {
    const results = await db
      .select({
        id: customer.id,
        referenceId: customer.referenceId,
        provider: customer.provider,
        externalId: customer.externalId,
        createdAt: customer.createdAt,
        updatedAt: customer.updatedAt,
        user: {
          name: user.name,
          image: user.image,
        },
        organization: {
          name: organization.name,
          logo: organization.logo,
        },
        total: sql<number>`COUNT(*) OVER()`.mapWith(Number).as("total"),
      })
      .from(customer)
      .leftJoin(user, eq(customer.referenceId, user.id))
      .leftJoin(organization, eq(customer.referenceId, organization.id))
      .where(where)
      .limit(input.perPage)
      .offset(offset)
      .orderBy(...orderBy);

    const providerOptions = await tx
      .selectDistinct({
        provider: customer.provider,
      })
      .from(customer)
      .orderBy(sql`provider ASC`)
      .then((res) => res.map((r) => r.provider));

    const data = results.map(({ total: _total, ...rest }) => rest);
    const total = results[0]?.total ?? 0;

    return {
      data,
      total,
      options: {
        provider: providerOptions,
      },
    };
  });
};
