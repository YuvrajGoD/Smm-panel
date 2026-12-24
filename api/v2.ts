import { handleApiV2 } from '../lib/server/commerceHandlers.ts';
import type { ApiRequest, ApiResponse } from '../lib/server/security.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  await handleApiV2(req, res);
}
