import { resolveDshPackageDir } from '../../dsh-agy-mode/test/resolve-dsh-root.mjs'

process.env.DSH_RUNTIME_ROOT = resolveDshPackageDir()
