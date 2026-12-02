import { z } from 'zod';

// Request contracts. Every route validates its input against one of these before any logic runs.

const email = z.string().trim().toLowerCase().email('Enter a valid email address').max(254);
const password = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(128, 'Password must be 128 characters or fewer');
const name = z.string().trim().min(1, 'Name cannot be empty').max(80, 'Name must be 80 characters or fewer');
const title = z.string().trim().min(1, 'Title cannot be empty').max(200, 'Title must be 200 characters or fewer');
const role = z.enum(['viewer', 'editor'], { message: 'Role must be viewer or editor' });
const token = z.string().min(20).max(200);

export const register = z.object({ name, email, password }).strict();
export const login = z.object({ email, password: z.string().min(1, 'Enter your password').max(128) }).strict();
export const resetRequest = z.object({ email }).strict();
export const resetConfirm = z.object({ token, password }).strict();
export const verifyEmail = z.object({ token }).strict();
export const updateProfile = z.object({ name }).strict();
export const changePassword = z.object({ currentPassword: z.string().min(1).max(128), newPassword: password }).strict();
// Password accounts confirm with their password; Google-only accounts confirm by typing their email.
export const deleteAccount = z
  .object({ password: z.string().min(1).max(128).optional(), confirmEmail: z.string().max(254).optional() })
  .strict()
  .refine((b) => b.password || b.confirmEmail, { message: 'Confirm with your password or your email address' });
export const googleStart = z.object({ returnTo: z.string().max(200).optional() });
export const googleCallback = z.object({
  code: z.string().max(2048).optional(),
  state: z.string().max(200).optional(),
  error: z.string().max(200).optional(),
});

export const createDocument = z.object({ title: title.optional(), content: z.string().optional() }).strict();
export const updateDocument = z
  .object({
    title: title.optional(),
    content: z.string().optional(),
    version: z.number().int().positive().optional(),
    keepCurrentAsVersion: z.boolean().optional(),
  })
  .strict()
  .refine((b) => b.title !== undefined || b.content !== undefined, { message: 'Nothing to update' })
  .refine((b) => b.content === undefined || b.version !== undefined, {
    message: 'A version number is required when saving content',
    path: ['version'],
  });

export const listDocuments = z.object({
  view: z.enum(['all', 'owned', 'shared', 'starred', 'recent', 'trash']).default('all'),
  q: z.string().trim().max(100).optional(),
  sort: z.enum(['updated', 'title', 'created', 'opened']).default('updated'),
  order: z.enum(['asc', 'desc']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const star = z.object({ starred: z.boolean() }).strict();
export const share = z.object({ email, role: role.default('viewer') }).strict();
export const transfer = z.object({ userId: z.number().int().positive() }).strict();
export const exportQuery = z.object({ format: z.enum(['txt', 'md', 'html', 'docx']) });

export const docParams = z.object({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[\w-]+$/, 'Invalid document id'),
});
export const idParam = (key) => z.object({ [key]: z.coerce.number().int().positive() });
export const emailParam = z.object({ email });
export const sessionParam = z.object({ sessionId: z.string().uuid() });

/** Express middleware: validates the named request parts and exposes the parsed values on req.valid. */
export function validate(shapes) {
  return (req, res, next) => {
    req.valid = { ...req.valid };
    for (const [part, schema] of Object.entries(shapes)) {
      req.valid[part] = schema.parse(req[part] ?? {});
    }
    next();
  };
}
