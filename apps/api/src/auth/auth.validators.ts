import { z } from 'zod';

export const credentialsSchema = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(12).max(128),
});

export type AuthCredentials = z.infer<typeof credentialsSchema>;

export function parseSessionToken(value: string | undefined) {
  return value && /^[a-zA-Z0-9_-]{43}$/.test(value) ? value : undefined;
}
