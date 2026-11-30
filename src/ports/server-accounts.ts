import type { appServerProtocols } from '../shared/app-definitions.ts';
import type { DiscoveredTool } from './discovered.ts';

export type ServerProtocol = (typeof appServerProtocols)[number];

export interface SavedServer {
  url: string;
  local: boolean;
}

export interface ServerAddress extends SavedServer {
  address: string;
}

export interface ServerLogin {
  username: string;
  password: string;
}

export interface ServerAccountCredentials extends ServerLogin {
  logins?: Record<string, ServerLogin>;
}

export interface ServerAccountProvider {
  protocol: ServerProtocol;
  servers: readonly string[];
  tools: DiscoveredTool[];
  instructions?: string;
  verify(
    servers: Record<string, ServerAddress>,
    credentials: ServerAccountCredentials,
    signal?: AbortSignal,
  ): Promise<void>;
  call(
    servers: Record<string, ServerAddress>,
    credentials: ServerAccountCredentials,
    tool: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>;
}
