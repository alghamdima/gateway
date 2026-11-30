-- Reverses 0070: the paid plans go back to migration 0069's rate limits, where they still hold 0070's. Run by hand,
-- then remove the 0070 row from drizzle.__drizzle_migrations.
UPDATE "plan" p SET "requests_per_second" = v.rps, "requests_per_minute" = v.rpm
  FROM (VALUES ('standard', 10, 600, 10, 300), ('business', 50, 3000, 30, 1000), ('enterprise', 100, 6000, 100, 3000))
       AS v(id, new_rps, new_rpm, rps, rpm)
 WHERE p."id" = v.id AND p."requests_per_second" = v.new_rps AND p."requests_per_minute" = v.new_rpm;
