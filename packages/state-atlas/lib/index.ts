export type * from './types.ts'
export { check } from './check.ts'
export { hammer } from './hammer.ts'

import type { Adapter } from './types.ts'
export const defineAdapter = (adapter: Adapter) => adapter
