import type { Article } from '@/api/types'

export const articleText = (a: Pick<Article, 'shortText1' | 'shortText2'>) => [a.shortText1, a.shortText2].filter(Boolean).join(', ')
