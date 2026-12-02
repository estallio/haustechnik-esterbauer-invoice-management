const env = import.meta.env;

export const FIRST_COLUMN = `${env.VITE_COMPANY_NAME ?? ''}
${env.VITE_COMPANY_ADDRESS ?? ''}
${env.VITE_COMPANY_PLACE ?? ''}`;

export const SECOND_COLUMN = `${env.VITE_COMPANY_TEL ?? ''}
${env.VITE_COMPANY_EMAIL ?? ''}
${env.VITE_COMPANY_WEBSITE ?? ''}`;

export const THIRD_COLUMN = `IBAN: ${env.VITE_COMPANY_IBAN ?? ''}
BIC: ${env.VITE_COMPANY_BIC ?? ''}
UID: ${env.VITE_COMPANY_UID ?? ''}`;
