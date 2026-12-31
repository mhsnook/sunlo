import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import oxlint from 'eslint-plugin-oxlint'

export default [
	{
		ignores: [
			'dist/',
			'src-tauri/',
			'scripts/',
			'src/types/supabase.ts',
			'worker/worker-configuration.d.ts',
			'.flue-vite/',
		],
	},
	{
		files: ['src/**/*.{ts,tsx}'],
		languageOptions: {
			ecmaVersion: 2022,
			sourceType: 'module',
			parser: tseslint.parser,
			parserOptions: { project: ['./tsconfig.app.json'] },
			globals: { ...globals.browser },
		},
		plugins: {
			'@typescript-eslint': tseslint.plugin,
			'react-hooks': reactHooks,
			'react-refresh': reactRefresh,
		},
		rules: {
			// JavaScript recommended rules
			...js.configs.recommended.rules,

			// TypeScript recommended rules
			...tseslint.plugin.configs['recommended'].rules,
			...tseslint.plugin.configs['recommended-requiring-type-checking'].rules,

			...reactHooks.configs.recommended.rules,
			'react-refresh/only-export-components': ['off'],
			// Long-running false-positive history in inference-heavy contexts
			// (TanStack Form's useForm generics in particular). eslint --fix
			// silently strips load-bearing casts, so keep the rule off project-
			// wide rather than re-add per-line disables.
			'@typescript-eslint/no-unnecessary-type-assertion': 'off',
			'@typescript-eslint/only-throw-error': [
				'error',
				{
					allow: [
						'Redirect',
						{
							from: 'package',
							package: '@tanstack/router-core',
							name: 'NotFoundError',
						},
					],
					allowThrowingAny: false,
					allowThrowingUnknown: false,
				},
			],
		},
	},
	{
		files: ['packages/shared/**/*.ts'],
		languageOptions: {
			ecmaVersion: 2022,
			sourceType: 'module',
			parser: tseslint.parser,
			parserOptions: { project: ['./packages/shared/tsconfig.json'] },
		},
		plugins: { '@typescript-eslint': tseslint.plugin },
		rules: {
			...js.configs.recommended.rules,
			...tseslint.plugin.configs['recommended'].rules,
			...tseslint.plugin.configs['recommended-requiring-type-checking'].rules,
		},
	},
	{
		files: [
			'packages/state-atlas/**/*.ts',
			'atlas/**/*.ts',
			'packages/state-atlas-spock/**/*.ts',
			'atlas-spock/**/*.ts',
		],
		languageOptions: {
			ecmaVersion: 2023,
			sourceType: 'module',
			parser: tseslint.parser,
			globals: { ...globals.node },
		},
		plugins: { '@typescript-eslint': tseslint.plugin },
		rules: {
			...js.configs.recommended.rules,
			...tseslint.plugin.configs['recommended'].rules,
		},
	},
	{
		files: ['worker/**/*.ts', '.flue/**/*.ts'],
		languageOptions: {
			ecmaVersion: 2022,
			sourceType: 'module',
			parser: tseslint.parser,
			parserOptions: { project: ['./tsconfig.worker.json'] },
			globals: { ...globals.serviceworker },
		},
		plugins: { '@typescript-eslint': tseslint.plugin },
		rules: {
			...js.configs.recommended.rules,
			...tseslint.plugin.configs['recommended'].rules,
			...tseslint.plugin.configs['recommended-requiring-type-checking'].rules,
			// `Env` and other Workers globals come from worker-configuration.d.ts,
			// which only TypeScript sees.
			'no-undef': 'off',
		},
	},
	{
		files: ['vite.config.ts'],
		languageOptions: {
			ecmaVersion: 2022,
			sourceType: 'module',
			parser: tseslint.parser,
			parserOptions: {
				project: ['./tsconfig.node.json'],
				// tsconfigRootDir: './',
			},
		},
		plugins: {
			'@typescript-eslint': tseslint.plugin,
		},
		rules: {
			...js.configs.recommended.rules,
			...tseslint.plugin.configs['recommended'].rules,
			...tseslint.plugin.configs['recommended-requiring-type-checking'].rules,
		},
	},
	...oxlint.buildFromOxlintConfigFile('./.oxlintrc.json'),
	{
		// The coach loads on demand. A static import of anything but its preload
		// module, from an eager module, puts the whole feature in the first load.
		files: ['src/**/*.{ts,tsx}'],
		ignores: ['src/features/coach/**', 'src/routes/coach*.lazy.tsx'],
		plugins: { '@typescript-eslint': tseslint.plugin },
		rules: {
			'@typescript-eslint/no-restricted-imports': [
				'error',
				{
					patterns: [
						{
							// Everything in the feature except its preload module.
							regex: 'features/coach(/(?!preload$).*)?$',
							allowTypeImports: true,
							message:
								'Load the coach with loadCoach() from @/features/coach/preload, or import it from a coach*.lazy.tsx route.',
						},
					],
				},
			],
		},
	},
]
