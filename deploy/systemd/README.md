# The internal jobs' schedule

Each internal job (`packages/api/src/modules/reconciliation/router.ts`, `internalRouter`) runs on a systemd timer
`lemru-job-<name>.timer`, which starts `lemru-job@<name>.service`, which runs `lemru-job <name>`: a POST to
`/api/internal/<name>` with the bearer `CRON_SECRET`. A job added to the router gets its timer here in the same
change; `packages/api/src/modules/reconciliation/test/schedule.test.ts` checks that every job has exactly one.

Install or update on a server, as root, from the checkout:

```sh
sh deploy/systemd/install.sh
```

Run one by hand with `lemru-job <name>`; logs are in `journalctl -u 'lemru-job@*' -n 50`.
