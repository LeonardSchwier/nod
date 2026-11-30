const labels: Record<string, string> = { imap: 'IMAP', smtp: 'SMTP' };

export const serverLabel = (role: string) => labels[role] ?? role.toUpperCase();
