/**
 * Storage backend contract shared by every asset driver. Keys are always
 * `users/{userId}/assets/{assetId}` regardless of the backing store.
 */
export abstract class AssetStorage {
  abstract assertConfigured(): void;
  /** Returns a URL a browser can PUT the raw file bytes to without extra auth headers. */
  abstract createUploadUrl(key: string, mimeType: string, size: number): Promise<string>;
  /** Returns a time-limited read URL; `downloadName` should hint an attachment filename. */
  abstract createReadUrl(key: string, provider?: boolean, downloadName?: string): Promise<string>;
  abstract head(key: string): Promise<{ size: number; mimeType: string | undefined; etag: string | undefined }>;
  abstract readPrefix(key: string, maxBytes?: number): Promise<Uint8Array>;
  abstract put(key: string, body: Uint8Array, mimeType: string): Promise<{ etag: string | undefined }>;
  abstract putFile(key: string, filePath: string, size: number, mimeType: string): Promise<{ etag: string | undefined }>;
  abstract downloadToFile(key: string, filePath: string): Promise<void>;
  abstract delete(key: string): Promise<void>;
}
