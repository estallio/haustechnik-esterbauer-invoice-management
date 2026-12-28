// Text from outside (mails, files, servers) made safe to store.

/** Removes NUL and lone surrogates – PostgreSQL refuses them in `text` and `jsonb`. */
export const storable = (text: string): string => text.replaceAll('\u0000', '').replace(/\p{Surrogate}/gu, '\uFFFD')
