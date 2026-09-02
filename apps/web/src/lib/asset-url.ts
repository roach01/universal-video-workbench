import { apiJson } from './api';

export async function refreshAssetAccessUrl(assetId: string): Promise<string> {
  return (await apiJson<{ url: string }>(`assets/${assetId}/url`)).url;
}
