import { handleAdmin } from '../lib/server/adminHandlers.ts';
import type { ApiRequest, ApiResponse } from '../lib/server/security.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  await handleAdmin(req, res);
}
