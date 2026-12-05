# Lockfile scanner

Requires Node.js 24+. From this directory, run `npm ci`, `npm test`, and
`npm run typecheck`.

```ts
import { findPackageMatches, parseLockfile } from "./any-lockfile.ts";

const installed = await parseLockfile("path/to/repo");
const matches = findPackageMatches(installed, "@br-demo/date-utils", "1.4.1");
```

Pass a repository directory or the exact `package-lock.json` or `pnpm-lock.yaml`
path. If both files exist, select one explicitly. For content already in memory,
use `parsePackageLock` (npm JSON) or `parsePnpmLock` (pnpm YAML).

- `parsePackageLock` accepts JSON text or a decoded object for npm lockfile
  versions 1–3. It reads no files and installs nothing. Each record includes the
  package's actual `name`, its `installName` (which can be an alias), the recorded
  `version`, and its installation `path`. The `dev` and `optional` flags come from
  the lockfile. A linked workspace is reported at its installation path with its
  target metadata; the target itself is not reported as a second install.
- `findPackageMatches` accepts an exact version, a semver range, or an array of
  either. It matches actual names, including aliased installs, and returns each
  matching path once.
- `direct` means declared by the root project or installed as a root workspace.
  For v1, pass `{ rootManifest: JSON.parse(packageJsonText) }` as the second
  argument to distinguish root declarations from hoisted transitives. Without it,
  v1 top-level installs have `direct: null` rather than a guess.
- `dependencyChain` is one known chain of installation paths from a root
  dependency to the match, or `null` when the lockfile does not provide
  enough information. npm chains prefer compatible peer edges, falling back
  to installed peers that may have been overridden. A `null` version means no installed version is known
  (for example, a v1 local link); it is not included in semver matches.
- pnpm v9 treats each workspace importer's declared dependencies as direct and
  uses snapshots to trace transitives, keeping distinct peer contexts separate.
  Virtual-store paths are logical identifiers (the encoded snapshot key);
  pnpm configuration can change the actual on-disk directory. Workspace links
  without an installed package version are reported with `version: null`.
