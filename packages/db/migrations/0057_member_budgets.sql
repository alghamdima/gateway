-- Created member_budget and member_budget_change (budgets per member across the whole organization), removed on
-- 2026-12-04 (docs/platform/plans/openrouter-alignment.md, row 6): a new database never makes them. A member's
-- budget is a budget policy of a workspace (0093). An older database drops them in 0099.
SELECT 1;
