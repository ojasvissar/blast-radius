# Blast Radius demo targets

`@br-demo/date-utils` is a zero-dependency ESM package for Node 24. All versions are harmless: no install hooks, filesystem or environment access, or network requests.

| Version | Demo role |
| --- | --- |
| `1.4.0` | Clean baseline; accepts a string separator in `formatDateRange`. |
| `1.4.1` | Same API with an inert `DEMO_ADVISORY_MARKER` export representing the fictional compromise. |
| `1.4.2` | Removes the marker and requires an options object in place of the string separator. |

The five standalone targets match the fixture answer key. Their directories under `repos/` are the roots of the corresponding GitHub repositories.

| Target | Manager | Pin | Expected remediation |
| --- | --- | --- | --- |
| `payments-api` | npm | `1.4.1` | Upgrade the pin to `1.4.2`; tests stay green. |
| `legacy-billing` | npm | `1.4.1` | Frozen during the demo; a pin-only upgrade would pass. |
| `invoice-worker` | pnpm | `1.4.1` | Upgrade the pin and pass `{ separator: " - " }` to `formatDateRange`. |
| `customer-portal` | pnpm | `1.4.0` | Unaffected; already on the clean version. |
| `reporting-api` | npm | `1.4.2` | Unaffected; already on the fixed version with the new API. |

## Verify locally

With Node 24, npm 10, and pnpm 12.21.0 on your PATH, run from the repository root:

```sh
node demo/scripts/verify.mjs
```

The verifier packs all three versions and serves them on a temporary loopback registry. It checks the committed lockfiles, installs and tests disposable copies of the five targets, and exercises the upgrades without publishing packages or modifying the source repos. To regenerate the checked-in lockfiles with npm and pnpm, run `node demo/scripts/generate-lockfiles.mjs`.

## Publish and spin out the targets

1. From an npm account authorized to publish to `@br-demo`, publish all three versions from the repository root. These commands are unnecessary for local verification.

   ```sh
   npm publish ./demo/packages/date-utils/1.4.0 --access public
   npm publish ./demo/packages/date-utils/1.4.1 --access public --tag demo-affected
   npm publish ./demo/packages/date-utils/1.4.2 --access public
   ```

2. With access to the `blast-radius-demo` GitHub organization, create or use the five repositories named above. Copy the **contents** of each target directory, including its dotfiles and lockfile, to the root of its corresponding GitHub repository. Commit and push those files using the organization’s normal branch workflow; do not copy `node_modules/`. Each target's workflow runs its frozen install and service tests using Node 24.
