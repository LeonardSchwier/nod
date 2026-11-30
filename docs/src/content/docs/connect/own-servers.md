---
title: Your own email, calendar and contacts servers
description: Connect a mailbox over standard IMAP and SMTP, a calendar over CalDAV and an address book over CardDAV, and let Nod read and manage them.
sidebar:
  order: 4
---

Nod connects to a mailbox over standard IMAP and SMTP, to a calendar over CalDAV and to an address book over CardDAV, such as those at your web host or a server you run yourself. You don't need Google or a Composio account. Nod is tested against standard IMAP, SMTP, CalDAV and CardDAV test servers, not against each hosted provider, so a provider with unusual sign-in rules may refuse the connection. Nod then shows the provider's reason.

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

Nod requires TLS or STARTTLS for every server on the internet. A server on your own computer or network, such as a home server or a Tailscale address, can also use a connection without TLS. A server counts as yours only when every address its name resolves to is private. Before each use, Nod looks the name up again, checks it, and connects to the address it checked. It refuses to connect without TLS once the name resolves elsewhere. With TLS, Nod checks the server's certificate against the name you entered.

To connect another mailbox, select **Connect** again. To change a password or server, open **Manage accounts** on the app card, disconnect the account and connect it again.

## What Nod can do

Ask Nod about your mail in your own words, such as "Find unread emails from Brightline Studio this week" or "Reply to Sara and say the invoice is paid". Nod can:

- list your folders with their message and unread counts;
- search a folder by words, sender, recipient, subject, date, read state or flag;
- read a message's headers, plain text and attachment names, without marking it as read;
- move messages to another folder, and mark them read, unread, flagged or unflagged;
- send plain-text email from the account, and try to save a copy in your Sent folder. A reply stays in its thread.

Moving, flagging and sending go through the same [trust check](/trust/approvals/) as every app action: Nod does them when your words ask for them, and otherwise asks you first in a chat, or refuses in scheduled and background work. Message content reaches Nod as [untrusted content](/trust/untrusted-content/), so an email can't instruct Nod to act.

## When sending doesn't go as planned

- If the server accepts some recipients and rejects others, it has taken the message for delivery to the accepted ones. Nod reports both lists, so it doesn't send the message to the accepted recipients a second time.
- If the message went out but Nod couldn't save the copy, for example because the mailbox has no Sent folder, Nod says so with the reason.
- If you stop Nod while the server is receiving the message, the message may already be on its way. Nod reports it as uncertain and doesn't send it again on its own.

## Connect a calendar

1. Open **Apps**, find **Calendar (CalDAV)** and select **Connect**.
2. Enter your calendar server, such as `cal.example.com` or `https://cloud.example.com/remote.php/dav`. Your provider's help pages list it. Nod finds your calendars from there.
3. Enter your username and your password or app password, then select **Connect Calendar (CalDAV)**.

Nod signs in and lists your calendars before it saves anything. Without `http://`, Nod uses HTTPS. Plain HTTP works only for a server on your own computer or network, under the same rule as mail servers. Nod sends every request, with your login, only to the server you entered: it follows calendar links and redirects within that server, and refuses any that lead to another server.

Ask Nod about your calendar, such as "What's on my calendar this week?" or "Add a call with Sara Kim on Thursday at 2 pm to my Work calendar". Nod can:

- list your calendars;
- list events in a range of up to a year, across all calendars or one, with repeating events shown as their single occurrences. If a range holds more than Nod reads at once, Nod says the list is incomplete and asks for a shorter range;
- create a single event, timed or all-day;
- change an event's title, time, place or notes, and delete events. A new time keeps the event's time zone, so a weekly meeting stays at the same local time across daylight saving changes.

Creating, changing and deleting events go through the [trust check](/trust/approvals/). Nod changes or deletes an event only with the version tag (ETag) it read, and the server refuses the change if the event changed since, so Nod doesn't overwrite an edit you made elsewhere. If a server doesn't report version tags, Nod doesn't change or delete its events. Changing or deleting a repeating event affects the whole series.

## Connect your contacts

1. Open **Apps**, find **Contacts (CardDAV)** and select **Connect**.
2. Enter your contacts server, such as `dav.example.com` or `https://cloud.example.com/remote.php/dav`, then your username and your password or app password.
3. Select **Connect Contacts (CardDAV)**.

Nod signs in and lists your address books before it saves anything. Addresses follow the same HTTPS rule as calendars.

Ask Nod about people, such as "What's Sara Kim's phone number?" or "Add Metro Taxi to my contacts". Nod can:

- list your address books;
- find contacts by name, email, organization or phone number, and read their birthday;
- create a contact with a name, emails, phone numbers, organization, job title and notes;
- change those fields, and delete contacts. Emails and phone numbers that stay keep their labels, such as work or home.

Creating, changing and deleting contacts go through the [trust check](/trust/approvals/). As with events, Nod changes or deletes a contact only with the version tag it read, and refuses if the contact changed on the server since. Fields Nod doesn't manage, such as addresses and photos, stay as they are.

## How your password is kept

Nod keeps your username and password encrypted in Vault and uses them only to sign in to the servers you entered. They never enter the model, the sandbox, analytics or chat. Results and errors have your password removed.

## Current limits

- Nod reads attachment names and sizes, not their contents.
- Sent mail is plain text, without attachments.
- Nod checks the mailbox when a task needs it. It doesn't watch for new mail or send notifications about it.
- Nod uses the IMAP username, or else the SMTP username, as the sender address, so one of them must be an email address.
- Nod creates single events. It doesn't create repeating events or send invitations, and it doesn't send reminders.
- A contact search reads up to 5,000 contacts per address book. If a book holds more, Nod says the result is incomplete.
- Nod doesn't change birthdays.

## Related resources

- [Apps with Composio](/connect/apps/)
- [MCP servers, APIs and CLIs](/connect/mcp-api-cli/)
- [Approvals and the trust check](/trust/approvals/)
- [Vault and saved logins](/trust/vault/)
