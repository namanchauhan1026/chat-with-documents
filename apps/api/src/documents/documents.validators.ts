import { z } from 'zod';

export const maxPdfBytes = 25 * 1024 * 1024;
const pdfSignature = Buffer.from('%PDF-');

export const fileParamsSchema = z.object({ id: z.uuid(), versionId: z.uuid() });
export const documentParamsSchema = z.object({ id: z.uuid() });

const filenameSchema = z.string()
  .transform((name) => name.split(/[/\\]/).at(-1) ?? '')
  .transform((name) => Array.from(name.replace(/\p{Cc}/gu, '').trim()).slice(0, 255).join(''))
  .pipe(z.string().min(1));

export function validatePdf(file: Express.Multer.File) {
  const filename = filenameSchema.safeParse(file.originalname);
  if (!filename.success || !file.buffer.subarray(0, pdfSignature.length).equals(pdfSignature)) {
    return undefined;
  }
  return { title: filename.data, bytes: file.buffer };
}
