-- The low-balance setting lives in notification_setting and low_balance_watch since 0074; a new database never
-- made low_balance_alert (0025).
DROP TABLE IF EXISTS "low_balance_alert" CASCADE;
