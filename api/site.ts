import type { ApiRequest, ApiResponse } from '../lib/server/security.ts';
import { handleSiteRoute } from '../lib/server/siteHandlers.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  await handleSiteRoute(req, res);
}
