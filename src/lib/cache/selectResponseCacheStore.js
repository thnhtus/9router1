import { createResponseCacheStoreAdapter } from "@/lib/db/repos/responseCacheRepo.js";
import { createRedisResponseCacheStoreAdapter } from "./redisResponseCacheStore.js";
import { installResponseCacheStore } from "open-sse/services/responseCache.js";
import { getResponseCachePolicy } from "open-sse/config/responseCacheConfig.js";

export function applyActiveResponseCacheStore() {
  const policy = getResponseCachePolicy();
  if (policy.l2Backend === "redis" && policy.redisUrl) {
    installResponseCacheStore(createRedisResponseCacheStoreAdapter(policy.redisUrl));
  } else {
    installResponseCacheStore(createResponseCacheStoreAdapter());
  }
}
