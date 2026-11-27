// Guards the public surface declared in package.json: every explicit "exports" target must exist.
// Step 3 deleted src/shacl/path.ts and shape-validator.ts while two exports still pointed at them,
// and nothing failed because tsc only covers src/ and the builds start from the entry files.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { exports: Record<string, string | Record<string, string>> }

/** Every file path an export entry points to (condition objects such as import/types are flattened). */
function targets(entry: string | Record<string, string>): string[] {
    return typeof entry === 'string' ? [entry] : Object.values(entry)
}

describe('package.json exports', () => {
    const explicit = Object.entries(pkg.exports).filter(([key]) => !key.includes('*'))
    const wildcard = Object.entries(pkg.exports).filter(([key]) => key.includes('*'))

    test.each(explicit.flatMap(([key, entry]) => targets(entry).map(target => [key, target])))('%s -> %s', (_key, target) => {
        // Entries under ./dist are produced by `npm run build`; only the source-level targets can be checked here.
        if (target.startsWith('./dist/')) {
            expect(target).toMatch(/\.(js|d\.ts)$/)
            return
        }
        expect(existsSync(join(root, target)), `${target} does not exist`).toBe(true)
    })

    test.each(wildcard)('%s matches at least one source file', (_key, entry) => {
        const target = targets(entry as string | Record<string, string>)[0]
        const dir = join(root, dirname(target))
        const ext = target.slice(target.lastIndexOf('.'))
        expect(readdirSync(dir).some(name => name.endsWith(ext))).toBe(true)
    })
})
