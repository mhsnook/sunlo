import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The installed package's folder, whether this runs from source or from the built files. */
export const packageRoot = (() => {
	let dir = dirname(fileURLToPath(import.meta.url))
	while (!existsSync(join(dir, 'package.json'))) dir = dirname(dir)
	return dir
})()
