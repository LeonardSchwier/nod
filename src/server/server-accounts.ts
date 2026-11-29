import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { SavedServer, ServerAddress } from '../ports/server-accounts.ts';
import { serverLabel } from '../shared/server-labels.ts';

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
  imap: {
    secure: 'imaps',
    plain: 'imap',
    securePort: 993,
    plainPort: 143,
    scheme: 'imaps',
    web: false,
  },
  smtp: {
    secure: 'smtps',
    plain: 'smtp',
    securePort: 465,
    plainPort: 587,
    scheme: 'smtp',
    web: false,
  },
  caldav: {
    secure: 'https',
    plain: 'http',
    securePort: 443,
    plainPort: 80,
    scheme: 'https',
    web: true,
  },
  carddav: {
    secure: 'https',
    plain: 'http',
    securePort: 443,
    plainPort: 80,
    scheme: 'https',
    web: true,
  },
} as const;
export type ServerRole = keyof typeof roles;
export const serverRoles = Object.keys(roles) as ServerRole[];

type Resolve = (host: string) => Promise<Array<{ address: string; family: number }>>;
const resolveAll: Resolve = (host) => lookup(host, { all: true });

async function resolved(host: string, label: string, resolve: Resolve) {
  const family = isIP(host);
  if (family) return [{ address: host, family }];
  const addresses = await resolve(host).catch((cause: unknown) => {
    const code = String(Object(cause).code ?? '');
    throw new Error(
      ['ENOTFOUND', 'ENODATA'].includes(code)
        ? `Nod could not find ${host}. Check the ${label} server.`
        : `Nod could not look up ${host}${code ? ` (${code})` : ''}. Check the ${label} server and your network.`,
      { cause },
    );
  });
  if (!addresses.length) throw new Error(`Nod could not find ${host}. Check the ${label} server.`);
  return addresses;
}

const isPrivate = (entry: { address: string; family: number }) =>
  privateRanges.check(entry.address, entry.family === 6 ? 'ipv6' : 'ipv4');

export async function serverAddress(
  role: ServerRole,
  typed: string,
  resolve: Resolve = resolveAll,
): Promise<ServerAddress> {
  const value = typed.trim();
  const rule = roles[role];
  const label = serverLabel(role);
  const example = `Enter the ${label} server, such as ${rule.web ? 'dav.example.com' : 'mail.example.com'}, or start it with ${rule.secure}:// or ${rule.plain}://.`;
  if (!value || value.length > 2048 || /[?#]/.test(value)) throw new Error(example);
  const typedScheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value)?.[1]?.toLowerCase();
  const scheme = typedScheme ?? rule.scheme;
  if (scheme !== rule.secure && scheme !== rule.plain) throw new Error(example);
  const rest = typedScheme ? value.slice(typedScheme.length + 3) : value;
  if (rest.split('/')[0].includes('@')) throw new Error(example);
  const url = URL.parse(`${scheme}://${rest}`);
  if (!url || !url.hostname || (!rule.web && url.pathname !== '' && url.pathname !== '/'))
    throw new Error(example);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = url.port
    ? Number(url.port)
    : scheme === rule.secure
      ? rule.securePort
      : rule.plainPort;
  const addresses = await resolved(host, label, resolve);
  const local = addresses.every(isPrivate);
  if (rule.web && scheme === rule.plain && !local)
    throw new Error(`Use https for a ${label} server on the internet.`);
  const authority = `${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
  return {
    url: rule.web
      ? `${scheme}://${authority}${url.pathname.replace(/\/*$/, '/')}`
      : `${scheme}://${authority}`,
    local,
    address: addresses[0].address,
  };
}

export async function connectAddress(
  role: ServerRole,
  saved: SavedServer,
  resolve: Resolve = resolveAll,
): Promise<ServerAddress> {
  const label = serverLabel(role);
  const host = new URL(saved.url).hostname.replace(/^\[|\]$/g, '');
  const addresses = await resolved(host, label, resolve);
  if (saved.local && !addresses.every(isPrivate))
    throw new Error(
      `The ${label} server no longer resolves to your own network, so Nod did not connect. Connect the account again.`,
    );
  return { url: saved.url, local: saved.local, address: addresses[0].address };
}
