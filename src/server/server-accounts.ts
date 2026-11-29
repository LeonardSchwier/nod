import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { ServerAddress } from '../ports/server-accounts.ts';

const privateRanges = new BlockList();
for (const [network, prefix] of [
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const)
  privateRanges.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
] as const)
  privateRanges.addSubnet(network, prefix, 'ipv6');

const roles = {
  imap: { secure: 'imaps', plain: 'imap', securePort: 993, plainPort: 143, scheme: 'imaps' },
  smtp: { secure: 'smtps', plain: 'smtp', securePort: 465, plainPort: 587, scheme: 'smtp' },
} as const;
export type ServerRole = keyof typeof roles;
export const serverRoles = Object.keys(roles) as ServerRole[];

type Resolve = (host: string) => Promise<Array<{ address: string; family: number }>>;
const resolveAll: Resolve = (host) => lookup(host, { all: true });

export async function serverAddress(
  role: ServerRole,
  typed: string,
  resolve: Resolve = resolveAll,
): Promise<ServerAddress> {
  const value = typed.trim();
  const label = role.toUpperCase();
  const rule = roles[role];
  const example = `Enter the ${label} server, such as mail.example.com, or start it with ${rule.secure}:// or ${rule.plain}://.`;
  if (!value || value.length > 2048) throw new Error(example);
  const typedScheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value)?.[1]?.toLowerCase();
  const scheme = typedScheme ?? rule.scheme;
  if (scheme !== rule.secure && scheme !== rule.plain) throw new Error(example);
  const url = URL.parse(typedScheme ? value : `${scheme}://${value}`);
  if (
    !url ||
    !url.hostname ||
    url.username ||
    url.password ||
    (url.pathname !== '' && url.pathname !== '/') ||
    url.search ||
    url.hash
  )
    throw new Error(example);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = url.port
    ? Number(url.port)
    : scheme === rule.secure
      ? rule.securePort
      : rule.plainPort;
  const family = isIP(host);
  const addresses = family
    ? [{ address: host, family }]
    : await resolve(host).catch(() => {
        throw new Error(`Nod could not find ${host}. Check the ${label} server.`);
      });
  const local =
    addresses.length > 0 &&
    addresses.every((entry) =>
      privateRanges.check(entry.address, entry.family === 6 ? 'ipv6' : 'ipv4'),
    );
  return { url: `${scheme}://${family === 6 ? `[${host}]` : host}:${port}`, local };
}
