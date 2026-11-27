import {
  resolveScopeKeyCaseInsensitive,
  resolveScopeRequireMention,
  resolveScopeToolsPolicy,
  type GroupToolPolicyConfig,
  type ScopeTree,
} from "openclaw/plugin-sdk/channel-policy";
import type { XmppRoomConfig } from "./types.js";

function resolveXmppRoomScope(params: {
  groups?: Record<string, XmppRoomConfig>;
  target: string;
}) {
  const { "*": wildcard, ...groups } = params.groups ?? {};
  // Reads requireMention and tools; toolsBySender is not supported yet.
  const project = (entry: XmppRoomConfig) => ({
    requireMention: entry.requireMention,
    tools: entry.tools,
  });
  const tree: ScopeTree = {
    defaults: wildcard ? project(wildcard) : undefined,
    scopes: Object.fromEntries(Object.entries(groups).map(([key, entry]) => [key, project(entry)])),
  };
  // Room JIDs are case-insensitive; exact keys are checked first, then
  // case-insensitive matches.
  const key = resolveScopeKeyCaseInsensitive(tree, params.target);
  return { tree, path: key ? [key] : [] };
}

export function resolveXmppRoomMatch(params: {
  groups?: Record<string, XmppRoomConfig>;
  target: string;
}) {
  const { path } = resolveXmppRoomScope(params);
  const key = path[0];
  const groupConfig = key ? params.groups?.[key] : undefined;
  const wildcardConfig = params.groups?.["*"];
  return {
    allowed: Boolean(groupConfig ?? wildcardConfig),
    groupConfig,
    wildcardConfig,
    hasConfiguredGroups: Object.keys(params.groups ?? {}).length > 0,
  };
}

export function resolveXmppRoomRequireMention(params: {
  groups?: Record<string, XmppRoomConfig>;
  target: string;
}): boolean {
  const { tree, path } = resolveXmppRoomScope(params);
  return resolveScopeRequireMention({ tree, path });
}

export function resolveXmppRoomToolPolicy(params: {
  groups?: Record<string, XmppRoomConfig>;
  target: string;
}): GroupToolPolicyConfig | undefined {
  const { tree, path } = resolveXmppRoomScope(params);
  return resolveScopeToolsPolicy({ tree, path });
}
