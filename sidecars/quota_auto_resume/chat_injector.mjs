// CDP chat injector facade: combines the browser widget runtime (cdp/widget_runtime.mjs)
// and CDP WebSocket client (cdp/client.mjs), sharing styling/timer helpers from widget_shared.mjs.

import { buildWidgetSharedScript } from './widget_shared.mjs';
import {
  buildChatRuntimeBundle as buildRuntimeBundleInternal,
  classifyDomQuotaBanner,
} from './cdp/widget_runtime.mjs';
import { createComposerOriginResolver, startChatInjector } from './cdp/client.mjs';

export function buildChatRuntimeBundle(owner) {
  return buildRuntimeBundleInternal(owner, { sharedCode: buildWidgetSharedScript() });
}

export { classifyDomQuotaBanner, createComposerOriginResolver, startChatInjector };
