import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { ServerAddress } from '../../ports/server-accounts.ts';
import { safeRemoteFetch } from '../discovered/remote.ts';

export function davFetch(address: ServerAddress, label: string): typeof fetch {
  const base = new URL(address.url);
  const dependencies = {
    validate: async (value: string) => {
      const url = new URL(value);
      if (url.origin !== base.origin)
        throw new Error(
          `The ${label} server pointed Nod to ${url.origin}, which is not the address you entered, so Nod did not follow it.`,
        );
      if (url.username || url.password) throw new Error('Remove the sign-in from the address.');
      return { url, address: address.address };
    },
    request: httpsRequest,
    ...(base.protocol === 'http:' && address.local ? { plain: httpRequest } : {}),
  };
  return (input, init) =>
    safeRemoteFetch(input as string | URL | Request, { ...init, redirect: 'error' }, dependencies);
}

export function inside(href: string, collection: string) {
  const target = URL.parse(href);
  const base = new URL(collection);
  if (!target || target.origin !== base.origin || target.search || target.hash) return undefined;
  const directory = base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`;
  if (!target.pathname.startsWith(directory)) return undefined;
  const rest = target.pathname.slice(directory.length);
  let name: string;
  try {
    name = decodeURIComponent(rest);
  } catch {
    return undefined;
  }
  return rest && !/[/\\]/.test(name) && name !== '.' && name !== '..' ? target.href : undefined;
}
