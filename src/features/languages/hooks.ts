import { useEffect } from 'react'
import { eq, gt, multiply, useLiveQuery } from '@tanstack/react-db'

import type { UseLiveQueryResult } from '@/types/main'
import supabase from '@/lib/supabase-client'
import { bindRows } from '@/lib/collections/realtime'
import { LanguageSchema, type LanguageType, type LangTagType } from './schemas'
import { languagesCollection, langTagsCollection } from './collections'

export const useLanguageMeta = (
	lang: string
): UseLiveQueryResult<LanguageType> =>
	useLiveQuery({
		query: (q) =>
			q
				.from({ language: languagesCollection })
				.where(({ language }) => eq(language.lang, lang))
				.findOne(),
	})

export const useLanguageTags = (
	lang: string
): UseLiveQueryResult<LangTagType[]> => {
	return useLiveQuery({
		query: (q) =>
			q
				.from({ langTag: langTagsCollection })
				.where(({ langTag }) => eq(langTag.lang, lang)),
	})
}

/** All languages, no order applied. */
export const useAllLanguages = (): UseLiveQueryResult<LanguageType[]> =>
	useLiveQuery((q) => q.from({ lang: languagesCollection }))

/** All languages, sorted by `learners` desc. */
export const useLanguagesSortedByLearners = (): UseLiveQueryResult<
	LanguageType[]
> =>
	useLiveQuery((q) =>
		q
			.from({ lang: languagesCollection })
			.orderBy(({ lang }) => lang.learners, 'desc')
	)

/**
 * Languages that have at least one phrase to learn,
 * sorted by `phrases_to_learn` desc.
 */
export const useLanguagesWithPhrases = (): UseLiveQueryResult<LanguageType[]> =>
	useLiveQuery((q) =>
		q
			.from({ lang: languagesCollection })
			.where(({ lang }) => gt(lang.phrases_to_learn, 0))
			.orderBy(({ lang }) => lang.phrases_to_learn, 'desc')
	)

/**
 * The most popular languages: learners × phrases_to_learn, highest first,
 * ties by name. Used to seed the language picker's shortcut tiles for
 * signed-out / new users.
 */
export const useTopLanguages = (
	limit: number
): UseLiveQueryResult<LanguageType[]> =>
	useLiveQuery({
		query: (q) =>
			q
				.from({ lang: languagesCollection })
				.orderBy(
					({ lang }) => multiply(lang.learners, lang.phrases_to_learn),
					'desc'
				)
				.orderBy(({ lang }) => lang.name, 'asc')
				.limit(limit),
	})

/**
 * Streams every change to the `language` rows, whose counts triggers keep,
 * into languagesCollection. Mounted in the `_user` layout for everyone,
 * signed in or not.
 */
export const useLanguagesRealtime = () => {
	useEffect(() => {
		const channel = bindRows(
			supabase.channel('languages-realtime'),
			'language',
			undefined,
			languagesCollection,
			(row) => LanguageSchema.parse(row)
		)
		channel.subscribe()
		return () => {
			void supabase.removeChannel(channel)
		}
	}, [])
}

/** All language tags across all languages. */
export const useAllLangTags = (): UseLiveQueryResult<LangTagType[]> =>
	useLiveQuery((q) => q.from({ tag: langTagsCollection }))
