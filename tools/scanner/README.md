# npm lockfile scanner

Requires Node.js 24+. From this directory, run `npm ci`, `npm test`, and
`npm run typecheck`.

```ts
import { readFileSync } from "node:fs";
import { findPackageMatches, parsePackageLock } from "./package-lock.ts";

const installed = parsePackageLock(readFileSync("path/to/package-lock.json", "utf8"));
const matches = findPackageMatches(installed, "@br-demo/date-utils", "1.4.1");
```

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
- `dependencyChain` is one shortest known chain of installation paths from a
  root dependency to the match, or `null` when the lockfile does not provide
  enough information. A `null` version means no installed version is known
  (for example, a v1 local link); it is not included in semver matches.
