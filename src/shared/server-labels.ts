const labels: Record<string, string> = {
  imap: 'IMAP',
  smtp: 'SMTP',
  caldav: 'CalDAV',
  carddav: 'CardDAV',
};
const addresses = new Set(['caldav', 'carddav']);

export const serverLabel = (role: string) => labels[role] ?? role.toUpperCase();

export const serverField = (role: string) =>
  `${serverLabel(role)} ${addresses.has(role) ? 'address' : 'server'}`;
