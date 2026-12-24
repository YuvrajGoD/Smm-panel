import { handleChildPanels } from '../lib/server/commerceHandlers.ts';
import type { ApiRequest, ApiResponse } from '../lib/server/security.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  await handleChildPanels(req, res);
}
