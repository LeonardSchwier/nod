---
title: Your own email server
description: Connect any mailbox that offers IMAP and SMTP, read, search and organize mail, and send replies from it.
sidebar:
  order: 4
---

Nod can use any mailbox that offers IMAP and SMTP, such as a mailbox at your web host, Fastmail, mailbox.org, iCloud Mail or a server you run yourself. You don't need Gmail or a Composio account.

## Connect a mailbox

1. Open **Apps**, find **Email (IMAP/SMTP)** and select **Connect**.
2. Enter your IMAP server and SMTP server, such as `imap.example.com` and `smtp.example.com`. Your provider's help pages list them.
3. Enter your username, usually your full email address, and your password. If your provider offers app passwords, create one for Nod and use it here.
4. If your provider uses a different username or password for sending, open **Use a different login for the SMTP server** and enter them.
5. Select **Connect Email (IMAP/SMTP)**.

Nod signs in to both servers before it saves anything. If a server refuses, Nod shows the server's reason, without your password.

Without a port, Nod uses IMAP over TLS on port 993 and SMTP with STARTTLS on port 587. To use another port or method, enter a full address:

| Address                    | Connection                                |
| -------------------------- | ----------------------------------------- |
| `imaps://mail.example.com` | IMAP over TLS, port 993 unless given      |
| `imap://mail.example.com`  | IMAP with STARTTLS, port 143 unless given |
| `smtps://mail.example.com` | SMTP over TLS, port 465 unless given      |
| `smtp://mail.example.com`  | SMTP with STARTTLS, port 587 unless given |

Nod requires TLS or STARTTLS for every server on the internet. A server on your own computer or network, such as a home server or a Tailscale address, can also use a connection without TLS. A server counts as yours only when every address its name resolves to is private. Nod checks this again before each use and refuses to connect without TLS once the name resolves elsewhere.

To connect another mailbox, select **Connect** again. To change a password or server, open **Manage accounts** on the app card, disconnect the account and connect it again.

## What Nod can do

Ask Nod about your mail in your own words, such as "Find unread emails from Brightline Studio this week" or "Reply to Sara and say the invoice is paid". Nod can:

- list your folders with their message and unread counts;
- search a folder by words, sender, recipient, subject, date, read state or flag;
- read a message's headers, plain text and attachment names, without marking it as read;
- move messages to another folder, and mark them read, unread, flagged or unflagged;
- send plain-text email from the account, and save a copy in your Sent folder. A reply stays in its thread.

Moving, flagging and sending go through the same [trust check](/trust/approvals/) as every app action: Nod does them when your words ask for them, and asks you first otherwise. Message content reaches Nod as [untrusted content](/trust/untrusted-content/), so an email can't instruct Nod to act.

## How your password is kept

Nod keeps your username and password encrypted in Vault and uses them only to sign in to the servers you entered. They never enter the model, the sandbox, analytics or chat. Results and errors have your password removed.

## Current limits

- Nod reads attachment names and sizes, not their contents.
- Sent mail is plain text, without attachments.
- Nod checks the mailbox when a task needs it. It doesn't watch for new mail or send notifications about it.
- Nod uses the IMAP username, or else the SMTP username, as the sender address, so one of them must be an email address.

## Related resources

- [Apps with Composio](/connect/apps/)
- [MCP servers, APIs and CLIs](/connect/mcp-api-cli/)
- [Approvals and the trust check](/trust/approvals/)
- [Vault and saved logins](/trust/vault/)
